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
| Trang phát `blob:` (MSE) | Ghi luồng khi phát | Ghi + tự ghép video/audio |

Muốn 1080p thật trên các trang lớn thì cần ffmpeg để ghép video và audio; trình duyệt không làm việc đó hiệu quả. Phương án ffmpeg.wasm (~30 MB, chậm, giới hạn ~2 GB) đã bị loại vì vẫn không xử lý được YouTube.

## 3. Kiến trúc

```
┌──────────────────────────── Trình duyệt (Chrome / Edge) ────────────────────────────┐
│                                                                                      │
│  Trang web                                                                           │
│   ├─ content/social.js + hook.js (MAIN world, document_start)                        │
│   │    bọc fetch/XHR (tìm playlist giấu, đọc JSON video của mạng xã hội),            │
│   │    MediaSource/SourceBuffer (ghi MSE), setMediaKeys (phát hiện DRM)              │
│   ├─ content/bridge.js (isolated) ── postMessage ──► chuyển tin cho service worker   │
│   │    └─ receiver/receiver.html (iframe ẩn của extension, có token) ─► downloads    │
│   └─ scanner.js / picker.js / capture.js / region.js (tiêm khi cần)                  │
│                                                                                      │
│  background/service-worker.js                                                        │
│   ├─ webRequest (chỉ quan sát) ─► detect.js phân loại ─► store.js (theo tab)         │
│   ├─ hls.js / dash.js: đọc playlist, liệt kê chất lượng, phát hiện DRM/AES/live      │
│   ├─ social.js + lib/meta.js: gom JSON và request CDN thành một mục mỗi video        │
│   ├─ jobs.js: hàng đợi tải, theo dõi chrome.downloads, ghép MSE, hồ sơ yt-dlp        │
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
                               ├─ yt-dlp.exe: info, tải, chọn chất lượng ≤ 1080p
                               └─ ffmpeg.exe: ghép video + audio (MSE, yt-dlp)
```

### Luồng chính

**Phát hiện video.** `webRequest.onHeadersReceived` thấy mọi phản hồi của tab. `detect.js` phân loại theo Content-Type, đuôi file và kích thước: HLS, DASH, video, audio, ảnh lớn. Đoạn nhỏ (`.ts`, `.m4s`, `segment-12.mp4`) bị bỏ qua. Playlist HLS/DASH được tải lại một lần để đọc danh sách chất lượng. Playlist con của một master bị ẩn để danh sách gọn. Master trùng nhau (cùng tập variant) chỉ hiện một lần. Song song, `hook.js` soi nội dung các phản hồi `text/plain` hoặc `octet-stream` để tìm playlist bị giấu sau API.

**Tải file trực tiếp và ảnh.** Thử `chrome.downloads` trước (ghi thẳng xuống đĩa, tiếp tục được). Nếu server trả 401/403 (chống hotlink), job tự tải lại trong offscreen bằng `fetch`. Ở đó quy tắc DNR gắn Referer/Origin của trang có hiệu lực, rồi lưu từ Blob. Lý do: DNR không sửa header của request do `chrome.downloads` tạo; điều này đã kiểm chứng trong e2e.

**HLS trong trình duyệt.** Service worker đọc playlist, chọn variant tốt nhất ≤ `maxHeight`, kiểm tra DRM/AES/live, rồi gắn quy tắc Referer cho các host chứa đoạn. Offscreen tải song song 6 đoạn (có thử lại), ghép thành Blob (`.ts` hoặc `.mp4` nếu fMP4) và giao cho `chrome.downloads`. Audio tách riêng được tải thành file thứ hai.

**Vị trí lưu.** `chrome.downloads` chỉ ghi được bên trong thư mục Downloads của trình duyệt (đường dẫn tương đối) hoặc qua hộp thoại "Lưu thành". Ba chế độ (`saveMode`): `downloads` ghi vào `<Downloads>/<subdir>/<tên miền>/`; `ask` bật `saveAs` cho file lẻ (không bật cho ảnh hàng loạt, track MSE, file của helper); `folder` tải vào Downloads như thường, khi `chrome.downloads` báo xong thì gọi lệnh `move` của helper để chuyển sang `<saveDir>/<tên miền>/`, giữ tên PMT đặt (bỏ hậu tố " (1)" do trình duyệt thêm vì file cũ trong Downloads). Đầu ra của helper (`outDir`) theo `saveDir`. Đường dẫn gốc của Downloads học từ file tải xong đầu tiên (`downloadsRoot`). Hộp thoại chọn thư mục do helper mở (`pick-folder`: FolderBrowserDialog qua PowerShell; macOS `osascript`, Linux `zenity`) vì extension không có API chọn thư mục. Popup đóng khi hộp thoại lấy focus, nên service worker tự lưu lựa chọn.

**Ghi MSE.** `hook.js` luôn giữ đoạn khởi tạo (init segment) của mỗi SourceBuffer. Khi bấm "Bắt đầu ghi", nó sao chép mọi `appendBuffer`. Khi bấm "Lưu", nó tạo Blob cho từng track và gửi qua `bridge.js` tới frame `receiver` (nguồn chrome-extension, nằm trong shadow root đóng, có token một lần do service worker cấp). Receiver lưu bằng `chrome.downloads` vào `PMT/mse/`. Có helper thì service worker tự gọi ffmpeg ghép video + audio. Nếu trang có CSP chặn frame, bridge tải trực tiếp từ trang (dự phòng). Track có hộp `encv/enca/tenc/pssh` hoặc phần tử gọi `setMediaKeys` bị coi là DRM và không được lưu.

**Mạng xã hội (Facebook, Instagram, Threads, TikTok, X).** Hai nguồn, gộp theo khoá chung:

- `content/social.js` (chạy trước `hook.js` trong MAIN world) duyệt JSON của các phản hồi API và script `application/json` nhúng trong HTML. Nó nhận ra các trường video của từng trang: `browser_native_hd_url`, `progressive_urls`, `dash_manifests[].manifest_xml`, `representations` (Facebook); `video_versions`, `video_dash_manifest` (Instagram/Threads); `variants` (X); `playAddr`, `bitrateInfo` (TikTok). Tên người đăng, chú thích, ảnh bìa, thời lượng lấy từ nút gần nhất có chúng. Kiểm tra từ khoá trước khi `JSON.parse` để không tốn CPU với phản hồi khác.
- Service worker thấy request tới `fbcdn.net` / `cdninstagram.com`. Tham số `efg` (JSON base64) cho biết `xpv_asset_id` (video nào) và `vencode_tag` (track hình, tiếng hay file có sẵn tiếng, độ phân giải). `bytestart/byteend` bị bỏ để lấy cả file. Request có `bytestart > 0` nghĩa là đang phát thật (đánh dấu "Đang phát"); request đầu tiên có thể chỉ là tải trước.
- Khoá gộp: `vid:<nền tảng>:<id>`, `asset:<efg asset id>`, `path:<đường dẫn file>`. Một video thấy qua JSON và qua CDN thành một mục. Mục video/audio thường trùng file với mục mạng xã hội bị ẩn.

**Ghép DASH trong trình duyệt.** Track hình và track tiếng của Facebook/Instagram là MP4 phân mảnh (ftyp, moov+mvex, sidx, moof/mdat). `lib/mp4mux.js` ghép không mã hoá lại: giữ `trak` hình, thêm `trak` tiếng với track ID mới, dựng `mvex` (mehd + 2 trex), bỏ `sidx`, đổi track ID trong `tfhd`, đánh lại số thứ tự `mfhd`, xếp xen kẽ các fragment theo `tfdt`, và cập nhật thời lượng trong `mvhd`/`tkhd`. Track có `encv/enca/tenc/pssh/sinf` bị từ chối (DRM). Không ghép được thì: có helper dùng `ffmpeg -c copy` đọc thẳng hai URL (lệnh `mux`, chỉ cho phép giao thức http/https/tls/tcp); không có helper thì lưu 2 file riêng.

**Helper.** Popup gửi URL trang (hoặc URL m3u8/mpd) cho yt-dlp với `-f "bv*[height<=H]+ba/b[height<=H]"` và `-S res:H,vcodec:h264,acodec:m4a`. Cookie của trang được ghi tạm ra file Netscape cho yt-dlp (xoá ngay sau khi chạy). Tiến độ đọc từ `--progress-template`, đường dẫn file cuối từ `--print after_move:filepath`.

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
| Thư mục lưu riêng | Tải vào Downloads rồi helper chuyển (`move`), thay vì để helper tải mọi file | Giữ được tải tiếp/huỷ của `chrome.downloads`, dự phòng Referer qua Blob; `move` chỉ nhận file tuyệt đối có thật, thư mục con được làm sạch (`..` bị bỏ) |
| Bảo mật receiver | Token một lần + kiểm tra nguồn + chỉ nhận Blob sau lệnh "Lưu" của chính người dùng | Trang không thể ép PMT tải file tuỳ ý |

## 5. Các giai đoạn

| # | Giai đoạn | Nội dung | Trạng thái |
|---|---|---|---|
| 0 | Nền tảng | Manifest, key, icon, công cụ kiểm tra, unit test | Xong |
| 1 | Quét media | webRequest sniffer, page hook, quét DOM, phát hiện DRM | Xong, có e2e |
| 2 | Tải trong trình duyệt | File trực tiếp, ảnh hàng loạt, HLS, dự phòng Referer, ghi MSE | Xong, có e2e |
| 3 | Helper | Native Messaging host, yt-dlp, ffmpeg, cookie, script cài/gỡ | Xong; giao thức có unit test, chạy qua Chromium trong e2e vị trí lưu |
| 4 | Công cụ | Chụp màn hình 3 chế độ, Inspector | Xong; e2e chụp vùng nhìn thấy, toàn trang, mở/tắt Inspector |
| 5 | Mạng xã hội | Đọc JSON của Facebook/Instagram/Threads/TikTok/X, gom track CDN theo video, ghép DASH trong trình duyệt, lệnh `mux` của helper | Xong; unit test, e2e trên trang giả HTTPS, kiểm tra trên trang thật công khai |
| 6 | Vị trí lưu | Tab Cài đặt trong popup, 3 chế độ lưu, lệnh `pick-folder`/`check-dir`/`move` của helper (0.2.0) | Xong; unit test, e2e qua Chromium có đăng ký helper tạm |
| 7 | Mở rộng (đề xuất) | Xem mục 7 | Chưa làm |

### Kiểm thử đã có

- `npm test`: 33 unit test (parser HLS/DASH, phân loại, heuristic ảnh gốc, tên file, giao thức helper và chặn URL không hợp lệ, bộ trích xuất JSON mạng xã hội, giải mã `efg`, gộp mục, ghép MP4, lệnh `check-dir`/`move` của helper, học đường dẫn Downloads). Hai test dùng ffmpeg thật (ghép bằng `mp4mux`, lệnh `mux` của helper có kiểm tra Referer) chạy khi tìm thấy ffmpeg (`helper\bin`, PATH hoặc biến `PMT_FFMPEG_DIR`), nếu không thì bỏ qua.
- `npm run check`: mọi file manifest tham chiếu, import tương đối, file tiêm, cú pháp.
- E2E (Chromium headless, trang thử local có chống hotlink): 33 kiểm tra. Gồm: phát hiện HLS/MP4/MSE, ẩn playlist con và master trùng, playlist giấu sau API `text/plain`, badge, popup hiển thị và chọn mặc định 1080p, tab con Video/Ảnh (đếm số, bấm đổi, nhớ lựa chọn, phím mũi tên), tải MP4 qua dự phòng Referer, HLS master → 1080p + audio riêng, ảnh hàng loạt có ảnh chống hotlink, chụp vùng nhìn thấy và toàn trang, ghi + lưu MSE qua receiver, Inspector, báo thiếu helper.

- E2E mạng xã hội (29 kiểm tra): trang giả Facebook/Instagram/TikTok/X qua HTTPS, trỏ tên miền thật về máy bằng `--host-resolver-rules`, trang chặn chuột phải, có lớp phủ, phát qua `blob:`. Gồm: story Facebook từ GraphQL trả nhiều dòng JSON, video Facebook chỉ thấy qua CDN (gom hình + tiếng), bản ghi `representations` qua XHR, story Instagram từ script JSON nhúng, TikTok từ `__UNIVERSAL_DATA_FOR_REHYDRATION__`, X từ XHR `responseType: json`; popup chọn mặc định 1080p, đánh dấu "Đang phát", ảnh bìa bị CORP chặn vẫn hiện; tải 1080p ghép trong trình duyệt (ffprobe: 1 file có hình + tiếng, đúng kích thước), file 720p có sẵn tiếng, track không phân mảnh lưu thành 2 file kèm lý do, TikTok qua dự phòng Referer khi CDN trả 403.
- E2E vị trí lưu (25 kiểm tra): đăng ký helper tạm cho Chromium của Playwright (`HKCU\Software\Chromium\…`, xoá sau khi chạy). Gồm: học đường dẫn Downloads, từ chối đường dẫn tương đối, chế độ thư mục riêng chuyển đúng video (cả file lưu từ Blob qua dự phòng Referer), ảnh hàng loạt, ảnh chụp màn hình, không để lại file trong Downloads, bỏ hậu tố " (1)", thư mục riêng trùng Downloads thì không nhân đôi; popup: bánh răng mở tab Cài đặt, đổi chế độ bằng radio, làm sạch tên thư mục con; chế độ "hỏi" không mở hộp thoại với ảnh hàng loạt; trang Options dùng chung khối; mất helper thì file nằm lại trong Downloads kèm lý do.
- Trang thật, không đăng nhập (tháng 12/2026): Instagram Reels (7 video, DASH 720p + tiếng, ghép trong trình duyệt ra file 720×1280 giải mã trọn vẹn), Facebook trang NASA (17 video, DASH AV1 đến 2560×1440, ghép ra 1 file AV1 + AAC), TikTok trang @tiktok (57–75 video, tải bản 1080×1920 có tiếng qua dự phòng Referer + cookie).

### Chưa kiểm thử tự động

- Helper qua Chrome/Edge cài bằng `install.cmd`: e2e chỉ chạy helper qua Chromium của Playwright (đăng ký tạm). Kiểm tra bằng tay theo [INSTALL.md](INSTALL.md).
- Các trang thật cần đăng nhập (story Facebook/Instagram) và Threads, X thật: chưa chạy tự động. Mở story sẽ đánh dấu "đã xem" trên tài khoản, nên chỉ kiểm tra bằng tay.
- YouTube qua yt-dlp phụ thuộc helper và thay đổi theo thời gian.
- Hộp thoại chọn thư mục (`pick-folder`) và hộp thoại "Lưu thành" cho file lẻ: cần thao tác trên màn hình thật. Script PowerShell đã kiểm tra cú pháp.
- Chụp vùng chọn (cần kéo chuột), EyeDropper (cần thao tác người dùng), chế độ CDP, Microsoft Edge.

## 6. Rủi ro và giới hạn

| Rủi ro | Ảnh hưởng | Cách xử lý |
|---|---|---|
| Trang đổi cách phát (YouTube, Facebook) | yt-dlp lỗi | Cập nhật yt-dlp: chạy `helper\bin\yt-dlp.exe -U` |
| Ghi MSE khi người xem tua hoặc đổi chất lượng | File lỗi mốc thời gian | Khoá chất lượng trong trình phát, dùng "Ghi từ đầu", không tua |
| MSE chạy trong Web Worker | Hook không thấy | Dùng yt-dlp nếu trang được hỗ trợ |
| File lớn tải qua Blob (dự phòng Referer, HLS) | Tốn RAM/đĩa tạm | Ưu tiên helper cho video dài |
| Trang dùng thanh cuộn bên trong (SPA) | Chụp toàn trang chỉ được một màn hình | Dùng chế độ CDP hoặc chụp vùng |
| CSP nghiêm ngặt chặn frame receiver | MSE lưu bằng chế độ dự phòng (có thể bị hỏi "tải nhiều tệp") | Chọn Cho phép |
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
