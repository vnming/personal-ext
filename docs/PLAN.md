# Kế hoạch xây dựng PMT

Tài liệu này ghi lại yêu cầu, các quyết định kỹ thuật, kiến trúc, các giai đoạn đã làm và việc tiếp theo.

## 1. Mục tiêu và phạm vi

**Mục tiêu:** một extension cá nhân, chạy cục bộ, gom nhiều công cụ dùng hằng ngày trong trình duyệt. Công cụ chính là quét và tải video/ảnh với độ phân giải cao (đến 1080p), kể cả trên những trang cố tình chặn tải.

**Các quyết định đã chốt với người dùng**

| Câu hỏi | Lựa chọn |
|---|---|
| Trình duyệt | Chrome + Edge (một mã nguồn Manifest V3) |
| Cơ chế tải 1080p | Hybrid: extension tự bắt file/HLS/DASH, cộng helper cục bộ (Node + yt-dlp + ffmpeg qua Native Messaging) |
| Công cụ thêm ở bản đầu | Chụp ảnh toàn trang; lấy màu + đo element |
| Phạm vi lượt đầu | Kế hoạch + tài liệu + mã MVP chạy được |

**Ngoài phạm vi (cố ý)**

- Giải mã DRM (Widevine, PlayReady, FairPlay, SAMPLE-AES). PMT phát hiện DRM và từ chối ghi/tải.
- Vượt chính sách quản trị của trình duyệt (DownloadRestrictions trên máy công ty).
- Đưa lên Chrome Web Store. Extension cài dạng unpacked cho cá nhân.

"Trang chặn tải" trong tài liệu này nghĩa là trang web tắt chuột phải, ẩn link, phát video qua `blob:`, chặn hotlink theo Referer, hoặc phủ lớp che lên ảnh.

## 2. Vì sao chọn hybrid

| Tình huống | Chỉ extension | Có helper |
|---|---|---|
| File MP4/WebM trực tiếp | Được | Được |
| HLS không mã hoá, video+audio chung | Được (ra `.ts` hoặc `.mp4`) | Được (ra `.mp4`) |
| HLS có audio tách riêng | Tải được 2 file riêng | Ghép thành 1 MP4 |
| HLS mã hoá AES-128, luồng live | Không | Được |
| DASH (`.mpd`), video 1080p tách audio | Không | Được |
| YouTube (giao thức SABR/UMP), Facebook, TikTok… | Không | Được (trình trích xuất của yt-dlp) |
| Trang phát `blob:` (MSE), fMP4 | Tải trọn video khi video đang dừng, ghép MP4 trong trình duyệt | Như cột trái |
| Trang phát `blob:` (MSE), WebM | Lưu track riêng | Tự ghép video/audio bằng ffmpeg |

Muốn 1080p thật trên các trang lớn thì cần ffmpeg để ghép video và audio; trình duyệt không làm việc đó hiệu quả. Phương án ffmpeg.wasm (~30 MB, chậm, giới hạn ~2 GB) đã bị loại vì vẫn không xử lý được YouTube.

## 3. Kiến trúc

```
┌──────────────────────────── Trình duyệt (Chrome / Edge) ────────────────────────────┐
│                                                                                      │
│  Trang web                                                                           │
│   ├─ content/social.js + hook.js (MAIN world, document_start)                        │
│   │    bọc fetch/XHR (tìm playlist giấu, đọc JSON video của mạng xã hội),            │
│   │    MediaSource/SourceBuffer (tải video blob), setMediaKeys (phát hiện DRM)       │
│   ├─ content/bridge.js (isolated) ── postMessage ──► chuyển tin cho service worker   │
│   │    └─ receiver/ (iframe ẩn, có token): lib/fmp4.js ghép MP4 ─► downloads         │
│   ├─ content/youtube.js (isolated, chỉ YouTube): nút "Tải xuống" trên trình phát    │
│   └─ scanner.js / picker.js / capture.js / region.js (tiêm khi cần)                  │
│                                                                                      │
│  background/service-worker.js                                                        │
│   ├─ webRequest (chỉ quan sát) ─► detect.js phân loại ─► store.js (theo tab)         │
│   ├─ hls.js / dash.js: đọc playlist, liệt kê chất lượng, phát hiện DRM/AES/live      │
│   ├─ social.js + lib/meta.js: gom JSON và request CDN thành một mục mỗi video        │
│   ├─ jobs.js: hàng đợi tải, theo dõi chrome.downloads, job video blob, yt-dlp        │
│   ├─ youtube.js + lib/youtube.js: danh sách chất lượng YouTube (MP4, MP3, M4A)       │
│   ├─ net.js: quy tắc declarativeNetRequest gắn Referer/Origin cho request của ext    │
│   ├─ screenshot.js: captureVisibleTab / debugger (CDP)                               │
│   └─ native.js ── Native Messaging (stdio, JSON có độ dài) ──┐                       │
│                                                              │                       │
│  offscreen/offscreen.js: Blob URL, tải đoạn HLS, ghép ảnh,   │                       │
│    tải dự phòng có Referer, ghép DASH (lib/mp4mux.js)        │                       │
│  popup/ options/: giao diện                                  │                       │
└──────────────────────────────────────────────────────────────┼───────────────────────┘
                                                               ▼
                              helper/host.js (Node.js, com.pmt.helper)
                               ├─ yt-dlp.exe: info, tải, chọn chất lượng ≤ 1080p, MP3/M4A
                               └─ ffmpeg.exe: ghép video + audio (MSE, yt-dlp)
```

### Luồng chính

**Phát hiện video.** `webRequest.onHeadersReceived` thấy mọi phản hồi của tab. `detect.js` phân loại theo Content-Type, đuôi file và kích thước: HLS, DASH, video, audio, ảnh lớn. Đoạn nhỏ (`.ts`, `.m4s`, `segment-12.mp4`) bị bỏ qua. Playlist HLS/DASH được tải lại một lần để đọc danh sách chất lượng. Playlist con của một master bị ẩn để danh sách gọn. Master trùng nhau (cùng tập variant) chỉ hiện một lần. Song song, `hook.js` soi nội dung các phản hồi `text/plain` hoặc `octet-stream` để tìm playlist bị giấu sau API.

**Ảnh xem trước video.** `scanner.js` vẽ khung hình hiện tại của mỗi `<video>` lên canvas 192 px (bỏ khung đen; canvas "nhiễm" với video khác nguồn không có CORS thì bỏ qua) và trả kèm `poster`. Hook báo URL `blob:` của từng MediaSource để popup ghép đúng khung cho mục Blob; luồng HLS/DASH dùng khung của video `blob:` lớn nhất. Còn thiếu thì popup (`popup/thumbs.js`) tự lấy: file trực tiếp nạp vào `<video crossorigin>` của trang extension (quyền `<all_urls>` cho phép đọc media khác nguồn; quy tắc DNR của popup gắn Referer của trang), tua tới khoảng 10% độ dài; HLS fMP4 thì tải init + một đoạn của mức thấp nhất (tối đa 12 MB) rồi phát thành MP4 ngắn. HLS MPEG-TS không có ảnh vì trình duyệt không giải mã TS.

**Trạng thái helper.** Khởi động helper để kiểm tra mất khoảng 2–3 giây (Node + phiên bản yt-dlp/ffmpeg). Popup không chờ: `popup:get` trả trạng thái lần trước (lưu trong `chrome.storage.local`, còn sau khi khởi động lại trình duyệt), kiểm tra lại ở nền khi quá 30 giây và gửi `helper-updated` cho popup nếu kết quả khác. Lần đầu tiên chưa có kết quả thì nhãn hiện "Đang kiểm tra…". Lệnh tải qua helper vẫn kiểm tra thật trước khi chạy.

**Chỉ định phần tử.** Popup tiêm `content/media-pick.js` vào mọi frame của tab rồi tự đóng. Script làm như công cụ "Select an element" của DevTools: phần tử trên cùng dưới con trỏ (`elementsFromPoint`, đi vào shadow root mở; bỏ qua iframe vì picker trong iframe tự lo) được tô theo box model (margin, border, padding, content) trong một shadow root đóng, kèm nhãn `thẻ#id.class`, kích thước và số media. ↑/↓ đi lên/xuống đường dẫn từ `<html>` (tối đa 40 mức, qua ranh giới shadow root). Sự kiện chuột bị chặn ở pha capture của `window`, nên trang không nhận cú bấm. Media của phần tử: `<video>`, `<audio>`, `<img>` từ 24 px, `<image>` SVG, ảnh nền CSS (kể cả `::before`/`::after`) của phần tử từ 40 px, duyệt bằng TreeWalker cả shadow root (khi di chuột: tối đa 2 500 nút, 250 lần đọc ảnh nền, có cache; khi chọn: 8 000 nút, 1 500 lần); cộng media nằm dưới phần tử tại điểm bấm (`elementsFromPoint`, thêm `<video>` có khung chứa điểm đó phòng khi trình phát đặt `pointer-events: none`): video luôn lấy, ảnh chỉ lấy khi phần tử không chứa media. Danh sách media dưới điểm bấm được giữ từ lúc bấm, nên đổi vùng chọn sau khi cuộn trang vẫn đúng. Video xếp trước ảnh, tối đa 60 media, 6 khung hình 192 px. Mỗi media gửi như trước: URL (hoặc `blob:`), `<source>`, poster, khung hình, kích thước, độ dài, trạng thái phát, link tới một video (link bao quanh, link trong "bài đăng" quanh video: cha lớn dần khi chưa chứa video khác và chưa quá 4 lần diện tích, URL trang nếu đây là video lớn nhất); ảnh `srcset` không gửi kích thước vì trình duyệt báo kích thước đã quy đổi theo mật độ điểm ảnh. Service worker làm sạch dữ liệu (`lib/pick.js`: giới hạn trường, ≤ 60 media, ≤ 6 khung hình, ảnh `data:` tổng ≤ 2 MB vì lưu trong `storage.session`), lưu vào trạng thái tab cùng `frameId` (mất khi tải lại trang), dừng picker ở mọi frame và gọi `chrome.action.openPopup()` (Chrome 127+; trình duyệt cũ thì hiện thông báo). Sau khi chọn, script để lại một listener nhỏ giữ đường dẫn phần tử: popup gửi `pick:depth` (service worker chuyển `pick:collect` tới đúng frame) để đọc lại media của phần tử cha/con, và `pick:highlight` để tô phần tử khi di chuột lên thanh đường dẫn (tự tắt sau 4 s). Phần tử đã bị xoá khỏi trang thì báo chọn lại. Popup ghép từng video như trước: file trực tiếp theo URL; video `blob:` với phiên MSE cùng URL `blob:` và luồng HLS/DASH cùng `frameId` (bỏ luồng có độ dài khác); mục mạng xã hội theo điểm (mã video trong link +100, cùng đường dẫn file +100, độ dài lệch < 0,6 s +40, lệch > 3 s −30, video vừa phát +20; cần ≥ 20 và không hoà); yt-dlp theo link bao quanh, rồi URL trang, rồi link trong bài đăng. Mã ngắn Instagram (`/p/<code>`) được đổi ra mã số để so với dữ liệu trình phát. Một ảnh thì liệt kê mọi bản; nhiều ảnh thì hiện lưới, tải bằng `dl:images` như tab Ảnh.

**Tải file trực tiếp và ảnh.** Thử `chrome.downloads` trước (ghi thẳng xuống đĩa, tiếp tục được). Nếu server trả 401/403 (chống hotlink), job tự tải lại trong offscreen bằng `fetch`. Ở đó quy tắc DNR gắn Referer/Origin của trang có hiệu lực, rồi lưu từ Blob. Lý do: DNR không sửa header của request do `chrome.downloads` tạo; điều này đã kiểm chứng trong e2e.

**HLS trong trình duyệt.** Service worker đọc playlist, chọn variant tốt nhất ≤ `maxHeight`, kiểm tra DRM/AES/live, rồi gắn quy tắc Referer cho các host chứa đoạn. Offscreen tải song song 6 đoạn (có thử lại), ghép thành Blob (`.ts` hoặc `.mp4` nếu fMP4) và giao cho `chrome.downloads`. Audio tách riêng được tải thành file thứ hai.

**Vị trí lưu.** `chrome.downloads` chỉ ghi được bên trong thư mục tải về của trình duyệt (đường dẫn tương đối) hoặc qua hộp thoại "Lưu thành". Mọi file lưu thẳng vào thư mục, không có thư mục con (`buildPath` chỉ trả `<tên>.<đuôi>`). Ba chế độ (`saveMode`): `folder` (mặc định) tải vào thư mục của trình duyệt như thường, khi `chrome.downloads` báo xong thì gọi lệnh `move` của helper để chuyển sang thư mục lưu của PMT, giữ tên PMT đặt (bỏ hậu tố " (1)" do trình duyệt thêm vì file cũ ở đó); thư mục lưu là `saveDir`, để trống thì là thư mục Downloads của người dùng do helper báo (`defaultOutDir` trong `ping`: known folder Downloads của Windows đọc từ registry `User Shell Folders`, không có thì `~/Downloads`), nên độc lập với cài đặt của trình duyệt; chưa có helper thì file nằm lại trong thư mục của trình duyệt (có ghi chú nếu đã đặt `saveDir`). `downloads` ghi thẳng vào thư mục tải về của trình duyệt. `ask` bật `saveAs` cho file lẻ (không bật cho ảnh hàng loạt, track MSE, file của helper). Đầu ra của helper (`outDir`) theo thư mục lưu; chế độ khác thì theo thư mục của trình duyệt. Đường dẫn gốc của thư mục trình duyệt học từ file tải xong đầu tiên (`downloadsRoot`). Cài đặt lưu trước bản 2 (`saveVersion`) chứa mọi giá trị mặc định lúc đó, nên `downloads` cũ được coi là mặc định cũ và đổi sang `folder`; `subdir` bị bỏ. Hộp thoại chọn thư mục do helper mở (`pick-folder`: FolderBrowserDialog qua PowerShell; macOS `osascript`, Linux `zenity`) vì extension không có API chọn thư mục. Popup đóng khi hộp thoại lấy focus, nên service worker tự lưu lựa chọn.

**Video blob (MSE).** Bấm "Tải" tạo job `grab` (service worker) và gửi lệnh tới `hook.js` qua `bridge.js`. Hook không chờ người xem phát hết video:

1. Xoá bộ đệm của từng SourceBuffer bằng `remove(0, Infinity)` mà trình phát không thấy. Listener của PMT được gắn trước listener của trình phát (ngay trong `addSourceBuffer`), chặn `updatestart/update/updateend/error/abort` bằng `stopImmediatePropagation`. Getter `updating` trả `false` trong lúc đó; `appendBuffer/remove/abort/changeType/endOfStream` của trình phát được hoãn đến khi xong. Sự kiện `sourceopen` do MediaSource đã `ended` mở lại cũng bị ẩn.
2. Dừng video, tua về 0, rồi lặp: khi bộ đệm ngừng tăng 400 ms mà còn hơn 1,5 giây phía trước, dời vị trí phát tới `cuối bộ đệm − 1 giây`. Trình phát (đã đạt mục tiêu bộ đệm) tải tiếp. Nếu dời mà trình phát vẫn không nạp (video.js trước lần phát đầu), phát tắt tiếng khoảng 300 ms một lần. Nếu đứng yên 1,5 giây thì tua lại hoặc tua tới lỗ hổng đầu tiên (Shaka). Xong khi `video.buffered` đã phủ đủ độ dài.
3. Mỗi `appendBuffer` không ném lỗi được chép vào các Blob 8 MB (lỗi `QuotaExceededError` thì không chép, tránh đoạn trùng). Đoạn khởi tạo giống nhau dùng chung một "thế hệ"; đổi chất lượng tạo thế hệ mới.
4. Dữ liệu đi qua `bridge.js` tới frame `receiver` (nguồn chrome-extension, trong shadow root đóng, token do service worker cấp, lưu trong `storage.session`). Receiver gọi `lib/fmp4.js`: đọc moof/mdat bằng lát Blob nhỏ, sắp theo `tfdt`, bỏ đoạn trùng, chọn thế hệ phủ nhiều giây nhất, ghép video + audio thành một MP4 (Blob gồm các lát, không sao chép dữ liệu lớn), rồi hỏi service worker tên file (`grab:file`) và lưu bằng `chrome.downloads`.

Track WebM được lưu riêng (`pmt-mse-<mã>-video0.webm`…) vào thư mục tải về của trình duyệt; có helper thì ffmpeg ghép vào thư mục lưu. Nếu trang chặn frame receiver, bridge lưu track thô từ trang (dự phòng). Track có hộp `encv/enca/tenc/pssh` hoặc phần tử gọi `setMediaKeys` bị coi là DRM và không được lưu. Luồng live và video không rõ độ dài bị từ chối kèm lý do.

**Mạng xã hội (Facebook, Instagram, Threads, TikTok, X).** Hai nguồn, gộp theo khoá chung:

- `content/social.js` (chạy trước `hook.js` trong MAIN world) duyệt JSON của các phản hồi API và script `application/json` nhúng trong HTML. Nó nhận ra các trường video của từng trang: `browser_native_hd_url`, `progressive_urls`, `dash_manifests[].manifest_xml`, `representations` (Facebook); `video_versions`, `video_dash_manifest` (Instagram/Threads); `variants` (X); `playAddr`, `bitrateInfo` (TikTok). Tên người đăng, chú thích, ảnh bìa, thời lượng lấy từ nút gần nhất có chúng. Kiểm tra từ khoá trước khi `JSON.parse` để không tốn CPU với phản hồi khác.
- Service worker thấy request tới `fbcdn.net` / `cdninstagram.com`. Tham số `efg` (JSON base64) cho biết `xpv_asset_id` (video nào) và `vencode_tag` (track hình, tiếng hay file có sẵn tiếng, độ phân giải). `bytestart/byteend` bị bỏ để lấy cả file. Request có `bytestart > 0` nghĩa là đang phát thật (đánh dấu "Đang phát"); request đầu tiên có thể chỉ là tải trước.
- Khoá gộp: `vid:<nền tảng>:<id>`, `asset:<efg asset id>`, `path:<đường dẫn file>`. Một video thấy qua JSON và qua CDN thành một mục. Mục video/audio thường trùng file với mục mạng xã hội bị ẩn.

**Ghép DASH trong trình duyệt.** Track hình và track tiếng của Facebook/Instagram là MP4 phân mảnh (ftyp, moov+mvex, sidx, moof/mdat). `lib/mp4mux.js` ghép không mã hoá lại: giữ `trak` hình, thêm `trak` tiếng với track ID mới, dựng `mvex` (mehd + 2 trex), bỏ `sidx`, đổi track ID trong `tfhd`, đánh lại số thứ tự `mfhd`, xếp xen kẽ các fragment theo `tfdt`, và cập nhật thời lượng trong `mvhd`/`tkhd`. Track có `encv/enca/tenc/pssh/sinf` bị từ chối (DRM). Không ghép được thì: có helper dùng `ffmpeg -c copy` đọc thẳng hai URL (lệnh `mux`, chỉ cho phép giao thức http/https/tls/tcp); không có helper thì lưu 2 file riêng.

**Helper.** Popup gửi URL trang (hoặc URL m3u8/mpd) cho yt-dlp với `-f "bv*[height<=H]+ba/b[height<=H]"` và `-S res:H,vcodec:h264,acodec:m4a`. Cookie của trang được ghi tạm ra file Netscape cho yt-dlp (xoá ngay sau khi chạy). Tiến độ đọc từ `--progress-template`, đường dẫn file cuối từ `--print after_move:filepath`.

**YouTube.** YouTube không lộ link video (giao thức SABR/UMP) và trình phát của YouTube không nạp lại dữ liệu sau khi PMT xoá bộ đệm, nên cách tải video blob không dùng được; mọi lần tải YouTube đi qua yt-dlp. `content/youtube.js` (isolated world, YouTube và `youtube-nocookie.com`, mọi frame) gắn một nút trong shadow root đóng vào trình phát (`#movie_player`, trình phát Shorts đang hiện, trình phát nhúng; bỏ trình phát xem trước ở trang chủ; trình phát phải lớn hơn 200×120). Nút hiện cùng thanh điều khiển của YouTube (`ytp-autohide`, `paused-mode`, `ended-mode`, chuột trên trình phát) và luôn hiện khi menu mở hoặc đang tải. Sự kiện chuột và phím dừng ở phần tử chủ, nên trình phát không dừng/phát và phím tắt của YouTube không chạy khi bấm vào PMT. Giao diện nhúng mới của YouTube (`/embed/`, trình phát có `ytp-hide-controls`) vẽ điều khiển ở một lớp ngoài trình phát, che cả trình phát nên nút bên trong không nhận chuột: khi tâm trình phát bị phần tử khác che (`elementFromPoint`), nút được gắn vào `body` (hoặc phần tử toàn màn hình) với `position: fixed`, đặt theo khung trình phát (cập nhật khi cuộn, đổi kích thước, mỗi giây), và việc rê chuột được theo dõi bằng `mousemove` ở cấp document. Chỉ áp dụng cho trang nhúng: trên trang xem video, header dính có thể che trình phát khi cuộn. YouTube không tải lại trang khi chuyển video: script theo `yt-navigate-finish` và kiểm tra lại mỗi giây. Lần đầu rê chuột vào nút, script gửi `yt:info`; `background/youtube.js` hỏi helper lệnh `info` **không kèm cookie**, chỉ khi lỗi cần đăng nhập (`NEEDS_LOGIN`: giới hạn tuổi, riêng tư, hội viên) và bật "Gửi cookie" thì thử lại với cookie `youtube.com`. Kết quả nhớ 20 phút theo mã video, các yêu cầu trùng nhau dùng chung một lần gọi. `lib/youtube.js` (`ytChoices`) dựng danh sách: mỗi độ phân giải một dòng (nhãn theo cạnh ngắn, như 1080p cho video dọc; thêm số khung hình khi > 30), codec mà yt-dlp sẽ chọn (H.264 trước khi bật ưu tiên H.264, nếu không thì AV1 > VP9 > H.264), dung lượng = track hình + track tiếng đi kèm (M4A hoặc Opus); bỏ storyboard và tiếng DRC. Thêm MP3 (dung lượng theo độ dài × 245 kbps của `--audio-quality 0`) và M4A (track M4A tốt nhất). `yt:download` gọi `downloadViaHelper` với `maxHeight` của dòng, hoặc `audioFormat`: `mp3` (`-f ba/b -x --audio-format mp3 --audio-quality 0`) hay `m4a` (`-f ba[ext=m4a]/ba/b -x --audio-format m4a`). Job mang mã video, khoá của dòng và tab; `jobs.js` gửi `yt:job` cho tab đó (tối đa 2,5 lần/giây khi đang chạy, luôn gửi khi đổi trạng thái), nên nút trên trang hiện tiến độ cả khi bắt đầu tải từ popup. Lỗi của yt-dlp được dịch ra lời dễ hiểu (`ytError`). Popup: trên trang video YouTube, thẻ YouTube (cùng danh sách) đứng đầu tab Video; mục Blob, thẻ "Tải cả trang bằng yt-dlp" và thông báo cần helper chung bị ẩn. Helper với YouTube: thêm `--js-runtimes node:<node của helper>` (yt-dlp cần chạy JavaScript của YouTube để lấy đủ định dạng; dùng chính Node đang chạy helper, bản ≥ 20) và không gửi User-Agent của trình duyệt (yt-dlp tự chọn client phù hợp).

**Chụp toàn trang.** Ẩn thanh cuộn, cuộn từng màn hình, chụp bằng `captureVisibleTab` (tối đa 2 lần/giây), ẩn phần tử `fixed/sticky` từ ảnh thứ hai để header không lặp lại. Offscreen ghép trên `OffscreenCanvas`. Trang quá dài được chia thành nhiều ảnh (mỗi ảnh tối đa 16.384 px). Chế độ CDP dùng `Page.captureScreenshot` với `captureBeyondViewport`.

## 4. Quyết định kỹ thuật

| Chủ đề | Quyết định | Lý do |
|---|---|---|
| Build | Không build, ES modules thuần | Sửa xong bấm Reload; dễ tự chỉnh |
| ID extension | Ghi `key` vào manifest | ID cố định `gkdagnddcjphinpipcoalbbmldfccflf` trên mọi máy, cả Chrome lẫn Edge, nên helper biết trước `allowed_origins` |
| Quyền | `<all_urls>`, webRequest (quan sát), DNR with host access, downloads, offscreen, nativeMessaging, cookies, scripting, contextMenus, storage; `debugger` là quyền tuỳ chọn | Tối thiểu cho chức năng; `debugger` chỉ xin khi bật chế độ CDP |
| Trạng thái | Bộ nhớ + `chrome.storage.session` | Service worker MV3 có thể bị dừng bất cứ lúc nào |
| Hook trang | Proxy quanh hàm gốc, chạy trước script trang | Hàm bị bọc vẫn trông như hàm gốc; trang không gỡ được |
| Bảo mật helper | Chỉ URL http/https, đối số truyền sau `--`, không dùng shell, merge chỉ nhận file `pmt-mse-*`, `allowed_origins` chỉ có ID của PMT | Trang web không thể lợi dụng helper để đọc file cục bộ hay chạy lệnh |
| Thư mục lưu riêng | Tải vào thư mục của trình duyệt rồi helper chuyển (`move`), thay vì để helper tải mọi file | Giữ được tải tiếp/huỷ của `chrome.downloads`, dự phòng Referer qua Blob; `move` chỉ nhận file tuyệt đối có thật, thư mục con được làm sạch (`..` bị bỏ) |
| Bảo mật receiver | Token + kiểm tra nguồn; bridge chỉ chuyển dữ liệu của lượt tải do service worker yêu cầu (mã `gid` của job); `grab:file`/`grab:download` chỉ nhận từ frame receiver | Trang không thể ép PMT tải file tuỳ ý |

## 5. Các giai đoạn

| # | Giai đoạn | Nội dung | Trạng thái |
|---|---|---|---|
| 0 | Nền tảng | Manifest, key, icon, công cụ kiểm tra, unit test | Xong |
| 1 | Quét media | webRequest sniffer, page hook, quét DOM, phát hiện DRM, ảnh xem trước video, chỉ định phần tử trên trang (như DevTools) | Xong, có e2e |
| 2 | Tải trong trình duyệt | File trực tiếp, ảnh hàng loạt, HLS, dự phòng Referer, tải trọn video blob (MSE) | Xong, có e2e |
| 3 | Helper | Native Messaging host, yt-dlp, ffmpeg, cookie, script cài/gỡ | Xong; giao thức có unit test, chạy qua Chromium trong e2e vị trí lưu |
| 4 | Công cụ | Chụp màn hình 3 chế độ, Inspector | Xong; e2e chụp vùng nhìn thấy, toàn trang, mở/tắt Inspector |
| 5 | Mạng xã hội | Đọc JSON của Facebook/Instagram/Threads/TikTok/X, gom track CDN theo video, ghép DASH trong trình duyệt, lệnh `mux` của helper | Xong; unit test, e2e trên trang giả HTTPS, kiểm tra trên trang thật công khai |
| 6 | Vị trí lưu | Tab Cài đặt trong popup, 3 chế độ lưu (mặc định: thư mục lưu của PMT, không thư mục con), lệnh `pick-folder`/`check-dir`/`move` của helper (0.2.0), thư mục Downloads của người dùng trong `ping` (0.3.0) | Xong; unit test, e2e qua Chromium với helper thật |
| 7 | YouTube | Nút "Tải xuống" trên trình phát YouTube (video, Shorts, nhúng), thẻ YouTube trong popup, danh sách chất lượng có dung lượng, MP3/M4A, cookie chỉ khi cần đăng nhập, `--js-runtimes` cho yt-dlp | Xong; unit test, e2e trên YouTube thật |
| 8 | Mở rộng (đề xuất) | Xem mục 7 | Chưa làm |

### Kiểm thử đã có

- `npm test`: 53 unit test (parser HLS/DASH, phân loại, heuristic ảnh gốc, tên file, giao thức helper và chặn URL không hợp lệ, bộ trích xuất JSON mạng xã hội, giải mã `efg`, gộp mục, ghép MP4, dựng MP4 từ đoạn MSE (`fmp4.js`: sắp thứ tự, bỏ trùng, đoạn cụt, chọn thế hệ, từ chối DRM), lệnh `check-dir`/`move` của helper, thư mục Downloads của người dùng, học đường dẫn Downloads, vị trí lưu mặc định và chuyển cài đặt cũ, làm sạch và ghép media đã chỉ định (`pick.js`: URL không hợp lệ, phần tử, đường dẫn và giới hạn của vùng chọn, mã ngắn Instagram, chấm điểm mục mạng xã hội, chọn link yt-dlp, lọc luồng theo frame và độ dài), YouTube (`youtube.js`: mã video từ URL, thứ tự, nhãn và dung lượng các dòng chất lượng, bỏ DRC và storyboard, lời báo lỗi, lỗi cần đăng nhập)). Ba test dùng ffmpeg thật (ghép bằng `mp4mux`, dựng MP4 từ đoạn DASH bị xáo trộn và lặp, lệnh `mux` của helper có kiểm tra Referer) chạy khi tìm thấy ffmpeg (`helper\bin`, PATH hoặc biến `PMT_FFMPEG_DIR`), nếu không thì bỏ qua.
- `npm run check`: mọi file manifest tham chiếu, import tương đối, file tiêm, cú pháp.
- E2E (Chromium headless, trang thử local có chống hotlink): 32 kiểm tra. Gồm: phát hiện HLS/MP4/MSE, ẩn playlist con và master trùng, playlist giấu sau API `text/plain`, badge, popup hiển thị và chọn mặc định 1080p, tab con Video/Ảnh/Chỉ định (đếm số, bấm đổi, nhớ lựa chọn, phím mũi tên, quay vòng), tải MP4 qua dự phòng Referer, HLS master → 1080p + audio riêng, ảnh hàng loạt có ảnh chống hotlink, chụp vùng nhìn thấy và toàn trang, video blob không rõ độ dài báo lỗi rõ ràng, Inspector, báo thiếu helper.
- E2E ảnh xem trước (11 kiểm tra): `<video>` cùng nguồn (khung từ trang), `<video>` khác nguồn không có CORS và chống hotlink (canvas của trang bị "nhiễm", popup tự lấy khung, request mang Referer của trang), link video khác nguồn (popup lấy khung), HLS do hls.js phát và mục Blob (khung của trình phát), HLS fMP4 không ai phát (dựng khung từ một đoạn), HLS MPEG-TS (ô trống), không lỗi trong popup.
- E2E chỉ định phần tử (35 kiểm tra): nút trong tab tiêm picker vào trang và iframe khác nguồn, Esc huỷ ở mọi frame; bấm lớp phủ trong suốt có trình xử lý click: chọn `div#ov`, đường dẫn `html › body › div.row › div#wa › div#ov`, lấy video bên dưới kèm khung hình (trang không nhận cú bấm, video vẫn dừng); popup tự mở đúng tab; thanh đường dẫn, nhóm video ghi "nằm dưới phần tử", tải được file; di chuột lên mục đường dẫn tô phần tử trên trang; bấm `div.row` đọc lại 2 video + 1 ảnh; bấm `body` ra 2 video + lưới 3 ảnh, bật/tắt ô, "Tải (3)" lưu ảnh bìa, bản `srcset` lớn và ảnh nền; nút ↓ thu hẹp lại; ↑ trong picker rồi bấm giữ mức `div#wa`; Enter chọn; phần tử chỉ có chữ báo không có media; ảnh bìa trên video hls.js: ảnh + video bên dưới (mục Blob + luồng HLS); ảnh `srcset` (ảnh đang hiển thị + bản lớn nhất, đúng kích thước file); ảnh nền CSS; phần tử bị xoá thì báo chọn lại; video trong iframe khác nguồn (frameId, đường dẫn trong iframe, đổi vùng chọn trong iframe); Bỏ chọn; lựa chọn kiểu cũ (một media) vẫn hiện; tải lại trang xoá lựa chọn; không lỗi.
- E2E video blob (65 kiểm tra): extension thật trên hls.js 1.7, Shaka 5.3, dash.js 5.3, video.js 8 (video 3 phút, 2 mức chất lượng, DASH tách audio) và hls.js với video 10 phút (vượt hạn mức ~150 MB của SourceBuffer). Mỗi trình phát: popup có nút "Tải" (không còn nút ghi), bấm lần hai trả về cùng job, tiến trình tăng dần và hiện trên thẻ, video đứng yên suốt lúc tải (video.js phát tắt tiếng một lần khoảng 300 ms), vị trí phát được trả lại, file `<tiêu đề>.mp4` có hình + tiếng, bắt đầu từ 0, đủ độ dài, đủ số khung (5400/5400, 18000/18000), DTS không lùi, giải mã không lỗi. Thêm: trang xoá frame receiver (chế độ dự phòng lưu track thô), huỷ giữa chừng (trình phát vẫn phát được), đóng tab khi đang tải (job báo lỗi kèm lý do).

- E2E mạng xã hội (29 kiểm tra): trang giả Facebook/Instagram/TikTok/X qua HTTPS, trỏ tên miền thật về máy bằng `--host-resolver-rules`, trang chặn chuột phải, có lớp phủ, phát qua `blob:`. Gồm: story Facebook từ GraphQL trả nhiều dòng JSON, video Facebook chỉ thấy qua CDN (gom hình + tiếng), bản ghi `representations` qua XHR, story Instagram từ script JSON nhúng, TikTok từ `__UNIVERSAL_DATA_FOR_REHYDRATION__`, X từ XHR `responseType: json`; popup chọn mặc định 1080p, đánh dấu "Đang phát", ảnh bìa bị CORP chặn vẫn hiện; tải 1080p ghép trong trình duyệt (ffprobe: 1 file có hình + tiếng, đúng kích thước), file 720p có sẵn tiếng, track không phân mảnh lưu thành 2 file kèm lý do, TikTok qua dự phòng Referer khi CDN trả 403.
- E2E vị trí lưu (31 kiểm tra): dùng helper đã đăng ký sẵn trên máy (chỉ đọc registry), không file nào ghi vào thư mục Downloads thật (mọi lần tải chạy khi thư mục lưu đã trỏ vào thư mục của lần chạy). Gồm: helper 0.3.0 báo đúng known folder Downloads; mặc định là thư mục lưu của PMT, khác thư mục tải về của trình duyệt, dùng cho cả `move` và đầu ra helper; chuyển cài đặt cũ (`downloads` cũ thành `folder`, giữ thư mục riêng); chế độ thư mục trình duyệt lưu thẳng, học đường dẫn; từ chối đường dẫn tương đối; thư mục riêng: video (cả file lưu từ Blob qua dự phòng Referer), ảnh hàng loạt, ảnh chụp màn hình đều vào thẳng thư mục, bỏ hậu tố " (1)", không để lại file, không tạo thư mục con; thư mục trùng thư mục trình duyệt thì không nhân đôi; ô trống thì về mặc định; popup: bánh răng mở tab Cài đặt, thư mục của PMT đứng đầu, "Về mặc định", đổi chế độ bằng radio, chế độ "hỏi" không mở hộp thoại với ảnh hàng loạt; trang Options dùng chung khối; thư mục không ghi được thì file nằm lại kèm lý do.
- E2E YouTube (29 kiểm tra, YouTube thật, không đăng nhập, helper đã đăng ký sẵn, file vào thư mục của lần chạy): nút nằm trong trình phát, trong shadow root đóng; hiện khi rê chuột, ẩn theo thanh điều khiển; bấm nút không dừng/phát video; menu hiện ngay dòng "Đang lấy…", rồi danh sách (8–10 giây) có tiêu đề, kênh · độ dài, các dòng Video có dung lượng, MP3, M4A; Esc và bấm ra ngoài đóng menu, mở lại dùng danh sách đã nhớ; tải MP3 (nút hiện tiến độ rồi "Đã tải MP3 ✓", ffprobe: 1 file chỉ có tiếng MP3), tải mức thấp nhất (1 file MP4 có hình + tiếng đúng chiều cao), menu báo xong và có "Mở thư mục"; popup: thẻ YouTube có các dòng, không có mục Blob và thẻ yt-dlp chung; tải M4A từ popup thì nút trên trang cũng hiện; tắt `ytButton` gỡ nút, bật lại hiện lại; YouTube chuyển sang video khác (SPA) thì menu theo video mới; không lỗi trong service worker, popup, trang; thư mục Downloads thật không đổi. Đã chạy với video 19 giây (240p) và video 4K (2160p…144p, MP3 7,0 MB so với ước tính 6,5 MB). Thêm kiểm tra Shorts (5): nút nằm dưới nút tạm dừng/âm lượng, danh sách ghi 1080p cho video 1080×1920. Video nhúng (8): trang local nhúng iframe `youtube.com/embed`, nút nằm trên lớp giao diện nhúng, dưới tiêu đề, hiện khi rê chuột, bấm không phát video, menu có danh sách, tải MP3 từ iframe và nút báo xong.
- Trang thật, không đăng nhập (tháng 12/2026): Instagram Reels (7 video, DASH 720p + tiếng, ghép trong trình duyệt ra file 720×1280 giải mã trọn vẹn), Facebook trang NASA (17 video, DASH AV1 đến 2560×1440, ghép ra 1 file AV1 + AAC), TikTok trang @tiktok (57–75 video, tải bản 1080×1920 có tiếng qua dự phòng Referer + cookie).

### Chưa kiểm thử tự động

- Helper qua Chrome/Edge cài bằng `install.cmd`: e2e chỉ chạy helper qua Chromium của Playwright (đăng ký tạm). Kiểm tra bằng tay theo [INSTALL.md](INSTALL.md).
- Các trang thật cần đăng nhập (story Facebook/Instagram) và Threads, X thật: chưa chạy tự động. Mở story sẽ đánh dấu "đã xem" trên tài khoản, nên chỉ kiểm tra bằng tay.
- YouTube khi đã đăng nhập (video giới hạn tuổi, hội viên), `m.youtube.com`, chế độ toàn màn hình: chưa chạy tự động. YouTube và yt-dlp thay đổi theo thời gian, nên e2e YouTube có thể hỏng dù PMT không đổi.
- Hộp thoại chọn thư mục (`pick-folder`) và hộp thoại "Lưu thành" cho file lẻ: cần thao tác trên màn hình thật. Script PowerShell đã kiểm tra cú pháp.
- Chụp vùng chọn (cần kéo chuột), EyeDropper (cần thao tác người dùng), chế độ CDP, Microsoft Edge.
- Chỉ định phần tử trên trang mạng xã hội thật (ghép với mục Facebook/Instagram/TikTok/X) và thẻ yt-dlp theo link bài đăng: có unit test cho cách chấm điểm và chọn link, chưa chạy e2e.

## 6. Rủi ro và giới hạn

| Rủi ro | Ảnh hưởng | Cách xử lý |
|---|---|---|
| Trang đổi cách phát (YouTube, Facebook) | yt-dlp lỗi | Cập nhật yt-dlp: chạy `helper\bin\yt-dlp.exe -U` |
| YouTube đổi giao diện trình phát | Nút "Tải xuống" không hiện hoặc nằm sai chỗ | Thẻ YouTube trong popup vẫn tải được; sửa bộ chọn trong `content/youtube.js` |
| YouTube đòi xác minh "không phải bot" | yt-dlp báo lỗi | Mở youtube.com, đăng nhập, thử lại (PMT gửi cookie khi lỗi cần đăng nhập) |
| Trình phát đổi chất lượng khi đang tải video blob | File thiếu đoạn (PMT ghi chú "Thiếu N đoạn") | Chọn cố định chất lượng trong trình phát trước khi bấm Tải |
| Trình phát nạp chậm (Shaka nạp trước 10 giây mỗi lần) | Tải video blob chậm hơn | Không cần làm gì; tiến trình vẫn chạy |
| MSE chạy trong Web Worker | Hook không thấy | Dùng yt-dlp nếu trang được hỗ trợ |
| File lớn tải qua Blob (dự phòng Referer, HLS) | Tốn RAM/đĩa tạm | Ưu tiên helper cho video dài |
| Trang dùng thanh cuộn bên trong (SPA) | Chụp toàn trang chỉ được một màn hình | Dùng chế độ CDP hoặc chụp vùng |
| Trang chặn frame receiver | Video blob lưu track thô bằng chế độ dự phòng (có thể bị hỏi "tải nhiều tệp") | Chọn Cho phép |
| `.ts` khó mở trên một số trình phát | Phải dùng VLC/MPC | Cài helper để ra MP4 |
| Mạng xã hội đổi tên trường JSON | Thẻ thiếu chất lượng cao hoặc thiếu tên/ảnh bìa | Nguồn thứ hai (request CDN + `efg`) vẫn gom được track đang phát; sửa danh sách trường trong `content/social.js` |
| Link CDN có chữ ký hết hạn | Lỗi 403 khi tải muộn | Tải lại trang, phát lại rồi tải |
| Facebook chỉ có AV1/VP9 ở chất lượng cao | Trình phát cũ không mở được | Nhãn hiện codec; chọn mức H264 hoặc file có sẵn tiếng |
| Ghép trong trình duyệt giữ cả 2 track trong RAM | Video rất dài tốn bộ nhớ (giới hạn 1,8 GB) | Lớn hơn thì dùng helper (ffmpeg) |

## 7. Việc tiếp theo (đề xuất)

1. Mở khoá chuột phải/copy/bôi đen và gỡ lớp phủ che ảnh (một nút trong tab Công cụ).
2. Ghi chú theo trang/tên miền.
3. Remux TS → MP4 ngay trong trình duyệt (mux.js) để khỏi cần helper với HLS thường.
4. Tải DASH dạng chia đoạn (SegmentTemplate) không cần helper; hiện chỉ track một file (SegmentBase, kiểu Facebook/Instagram) ghép được trong trình duyệt.
5. Nút "Cập nhật yt-dlp" trong trang Cài đặt (`yt-dlp -U` qua helper).
6. Giới hạn số job chạy đồng thời và hàng đợi.
7. Bản Firefox (MV3, `browser.*`, background script thay cho service worker).
