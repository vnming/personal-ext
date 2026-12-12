# Hướng dẫn sử dụng PMT

Mở PMT bằng biểu tượng trên thanh công cụ hoặc `Alt+Shift+M`. Popup có bốn tab: **Media**, **Công cụ**, **Tải xuống**, **Cài đặt**. Số trên biểu tượng PMT là số video/luồng tìm được ở tab hiện tại.

Tab **Media** có hai tab con: **Video** (video, audio, luồng HLS/DASH, luồng blob, thẻ yt-dlp) và **Ảnh** (lưới ảnh và bộ lọc). Số bên cạnh mỗi tab con là số mục tìm được. PMT nhớ tab con bạn chọn lần trước. Nút **Quét lại** quét cả video lẫn ảnh.

Nhãn ở góc trên phải cho biết trạng thái helper. **Helper** chấm xanh: đã kết nối yt-dlp + ffmpeg. **Chưa có helper**: chỉ dùng được các tính năng trong trình duyệt. Bấm vào nhãn để kiểm tra lại.

## 1. Tải video

### Quy tắc chung

- **Phát video trước rồi mới mở PMT.** Nhiều trang chỉ tải luồng khi bấm Play. Nếu danh sách trống, phát vài giây rồi bấm **Quét lại**.
- PMT tự chọn chất lượng **tốt nhất ≤ 1080p**. Đổi mức trần trong **Cài đặt → Chất lượng video tối đa**.
- Mặc định file lưu vào `Downloads\PMT\<tên miền>\`, file do helper tải vào `Downloads\PMT\`. Đổi nơi lưu ở tab **Cài đặt → Vị trí lưu mặc định** (xem [mục 6](#6-cài-đặt)). Các đường dẫn `Downloads\PMT\…` trong tài liệu này là của lựa chọn mặc định.
- Theo dõi tiến độ, huỷ, hoặc mở thư mục chứa file ở tab **Tải xuống**.

### Các loại mục trong danh sách

| Nhãn | Ý nghĩa | Bấm "Tải" sẽ |
|---|---|---|
| **MP4 / WEBM / MP3…** | File trực tiếp | Lưu ngay. Nếu server chặn hotlink, PMT tự tải lại kèm Referer của trang |
| **HLS** | Luồng `.m3u8`. Có ô chọn chất lượng nếu là playlist master | Có helper: yt-dlp tải và ghép thành MP4. Không helper: PMT ghép các đoạn ngay trong trình duyệt thành `.ts` (hoặc `.mp4`); audio tách riêng lưu thành file thứ hai |
| **DASH** | Luồng `.mpd` (video và audio tách rời) | Cần helper: yt-dlp tải đúng chất lượng đã chọn và ghép thành MP4 |
| **Thẻ có ảnh nhỏ + nhãn FB / IG / TH / TT / X** | Một video Facebook, Instagram, Threads, TikTok hoặc X | Tải chất lượng đã chọn, xem mục 1.1 |
| **MSE** | Video phát qua `blob:` (trang giấu link thật) | Ghi luồng khi phát, xem mục 1.3 |

Các cảnh báo trên mục:

- **DRM – không hỗ trợ**: nội dung có bảo vệ bản quyền kỹ thuật số. PMT không tải.
- **mã hoá AES**, **LIVE**: cần helper.
- **audio tách riêng**: không có helper thì sẽ ra 2 file (video và audio).

### 1.1. Facebook, Instagram, Threads, TikTok, X (story, reels, bài đăng)

Các trang này không có nút tải, chặn chuột phải, phủ lớp che lên video và phát qua `blob:`. PMT không cần những thứ đó: nó đọc dữ liệu mà chính trang tải về cho trình phát.

- **Dữ liệu JSON của trang** (API GraphQL, script JSON nhúng trong HTML): có đủ các chất lượng, tên người đăng, chú thích, ảnh bìa, thời lượng.
- **Request tới CDN** (`fbcdn.net`, `cdninstagram.com`): những track video/audio mà trình phát thật sự tải. PMT gom chúng theo video, kể cả khi không đọc được JSON.

Cách dùng:

1. Mở story/reel/bài đăng và để video **phát vài giây** (với story: mở đúng story cần tải).
2. Mở PMT. Mỗi video là một thẻ có ảnh bìa, nhãn nền tảng, người đăng, thời lượng. Video vừa phát nằm đầu danh sách, có chữ **Đang phát**. Trang lướt (feed, trang cá nhân, danh sách story) có thể hiện nhiều thẻ: chọn đúng thẻ theo ảnh bìa và tên.
3. Chọn chất lượng trong ô, bấm **Tải**. File lưu vào `Downloads\PMT\<tên miền>\<người đăng> - <chú thích> [1080p].mp4`.

Các lựa chọn chất lượng:

| Lựa chọn | Ý nghĩa |
|---|---|
| **1080p H264 · hình + tiếng (ghép)** | Track hình chất lượng cao và track tiếng tải riêng, PMT ghép thành **một file MP4** ngay trong trình duyệt. Không cần helper |
| **720p · có tiếng, 1 file** | File MP4 có sẵn tiếng do trang cung cấp. Thường thấp hơn bản ghép, nhưng tải nhanh và mở được ở mọi trình phát |
| **Chỉ tiếng (m4a)** | Chỉ lấy âm thanh |
| **Luồng HLS** | (X) tải luồng m3u8 như mục HLS thường |

Mặc định PMT chọn chất lượng cao nhất **≤ giới hạn trong Cài đặt** (1080p). Với video dọc, "1080p" nghĩa là cạnh ngắn 1080 (ví dụ story 1080×1920).

Lưu ý:

- **AV1 / VP9**: Facebook đôi khi chỉ có bản chất lượng cao bằng codec AV1 hoặc VP9. Nhãn hiện tên codec. File mở tốt bằng Chrome, VLC, MPC-HC. Trình phát của Windows cần "AV1 Video Extension" (miễn phí trên Microsoft Store). Muốn chắc chắn mở được ở mọi nơi, chọn mức có **H264** hoặc **có tiếng, 1 file**.
- Link có **hạn dùng** do trang ký sẵn (thường vài giờ đến vài ngày). Nếu tải báo lỗi 403, tải lại trang, phát lại video rồi tải ngay.
- Nếu không ghép được trong trình duyệt (file không phải MP4 phân mảnh, hoặc lớn hơn 1,8 GB): có helper thì ffmpeg ghép thay; không có helper thì PMT lưu **2 file riêng** (`(video).mp4` và `(audio).m4a`) và ghi rõ lý do ở tab Tải xuống.
- TikTok chặn tải từ trang khác (hotlink): PMT tự tải lại kèm Referer của trang. TikTok cho tải bản không có watermark mà trình phát dùng.
- Story/bài đăng riêng tư: chỉ thấy được khi bạn đã đăng nhập và có quyền xem trong chính trình duyệt đó. PMT không vượt quyền xem của tài khoản.
- Thẻ **MSE** vẫn hiện ở cuối danh sách làm phương án dự phòng.

### 1.2. Tải cả trang bằng yt-dlp (cần helper)

Thẻ **Tải cả trang bằng yt-dlp** hiện khi helper đã kết nối. Đây là cách tốt nhất cho YouTube, Facebook, TikTok, X/Twitter, Vimeo, Dailymotion, Bilibili và hơn 1.800 trang khác.

- **Tải ≤1080p**: tải ngay với chất lượng mặc định.
- **Xem các chất lượng**: yt-dlp đọc trang (5–30 giây), rồi liệt kê độ phân giải, codec và dung lượng ước tính. Chọn một mức, hoặc **Chỉ audio**, rồi bấm **Tải**.
- Nội dung cần đăng nhập: giữ bật **Cài đặt → Gửi cookie của trang cho yt-dlp**. PMT ghi cookie của đúng trang đó ra file tạm cho yt-dlp, rồi xoá ngay khi xong.
- Khi cùng độ phân giải, PMT ưu tiên H.264/AAC để file mở được trên mọi máy (tắt trong Cài đặt nếu muốn VP9/AV1).

### 1.3. Ghi luồng blob (MSE)

Dùng khi trang không lộ link video (thẻ **MSE**) và yt-dlp không hỗ trợ trang đó.

1. Chọn chất lượng cao nhất trong trình phát của trang và **tắt tự động đổi chất lượng** nếu có.
2. Trong PMT, bấm **Ghi từ đầu**: PMT tua video về 0:00, phát và bắt đầu ghi. Hoặc bấm **Bắt đầu ghi** rồi tự bấm phát.
3. Có thể tăng tốc bằng ô tốc độ (2x–16x). Một số trình phát giới hạn tốc độ.
4. Để video phát hết, **không tua**. Popup hiện dung lượng đã ghi và thời gian.
5. Bấm **Lưu**. Các track được lưu vào `Downloads\PMT\mse\`. Nếu có helper và bật **Tự ghép video + audio**, ffmpeg ghép thành `Downloads\PMT\<tiêu đề>.mp4` và (mặc định) xoá file track riêng.
6. **Huỷ** xoá dữ liệu đã ghi.

Lưu ý:

- Mỗi phiên ghi tối đa 2 GB.
- Nếu đổi chất lượng giữa chừng, PMT cảnh báo vì file có thể lỗi mốc thời gian.
- Nếu popup báo "Có video dạng blob nhưng chưa bắt được luồng": tải lại trang (F5), phát lại rồi mở PMT. PMT phải chạy trước trình phát để thấy luồng.
- Trang có CSP rất chặt có thể làm PMT dùng chế độ dự phòng (file vào thẳng thư mục Downloads). Nếu Chrome hỏi "tải nhiều tệp", chọn **Cho phép**.
- Nội dung DRM không ghi được (dữ liệu đã mã hoá; PMT phát hiện và từ chối).

## 2. Tải ảnh

Tab con **Ảnh** trong tab Media liệt kê ảnh trong trang (kể cả trong iframe và shadow DOM): thẻ `img`, bản lớn nhất trong `srcset`, thuộc tính lazy-load (`data-src`…), ảnh nền CSS, poster video, link trỏ tới file ảnh, ảnh Open Graph. Ảnh tải qua mạng lớn hơn 40 KB cũng được thêm vào.

- **Tối thiểu … px**: ẩn ảnh có chiều rộng hoặc cao nhỏ hơn giá trị này (mặc định 120, được nhớ lại).
- **Lọc định dạng**: JPG, PNG, WEBP, GIF, SVG, AVIF.
- Bấm vào ảnh để chọn, **Chọn tất cả** để chọn mọi ảnh đang hiện, rồi **Tải (n)**.
- Rê chuột lên ảnh rồi bấm biểu tượng tải để lưu riêng ảnh đó.
- Nhãn **HD**: PMT nhận ra đây là bản thu nhỏ và sẽ thử tải bản gốc lớn hơn (Twitter/X `name=orig`, Pinterest `originals`, WordPress `-300x200`, Google `=s0`, Shopify `_300x`). PMT chỉ dùng bản gốc nếu nó tải được và thật sự lớn hơn. Tắt trong **Cài đặt → Thử tải bản gốc lớn hơn**.
- Ảnh chặn hotlink vẫn tải được nhờ Referer của trang.

**Menu chuột phải:** trên trang không chặn chuột phải, có thêm "PMT: Tải ảnh này (ưu tiên bản gốc)", "PMT: Tải video/audio này", "PMT: Tải file của liên kết", "PMT: Chụp toàn trang". Trang chặn chuột phải thì dùng popup.

## 3. Chụp màn hình (tab Công cụ)

| Nút | Phím tắt | Kết quả |
|---|---|---|
| Chụp vùng nhìn thấy | | PNG phần đang thấy trên màn hình |
| Chụp toàn trang | `Alt+Shift+S` | PNG cả trang. Header cố định chỉ xuất hiện một lần. Trang dài hơn 16.384 px được chia thành nhiều ảnh |
| Chụp vùng chọn | `Alt+Shift+X` | Kéo chuột chọn một vùng; `Esc` để huỷ |

Ảnh lưu vào `Downloads\PMT\screenshots\`, tên gồm tiêu đề trang và thời gian.

Chế độ chụp toàn trang (**Cài đặt → Cách chụp toàn trang**):

- **Cuộn và ghép** (mặc định): không cần quyền thêm. Không chụp được trang có thanh cuộn nằm bên trong một khung (một số web app).
- **DevTools Protocol**: chính xác hơn, xử lý tốt ảnh lazy-load. Cần quyền "debugger" (Chrome hỏi khi bật). Trong lúc chụp, Chrome hiện thanh "PMT đang gỡ lỗi trình duyệt này"; đây là hành vi bình thường.

Không chụp được các trang hệ thống (`chrome://`, Chrome Web Store).

## 4. Lấy màu và đo element

Bấm **Lấy màu & đo element** hoặc `Alt+Shift+C`. Bấm lại phím tắt để tắt.

- **Rê chuột** lên trang: khung màu cam/xanh lá/xanh dương thể hiện margin/padding/nội dung. Nhãn nổi hiện selector, kích thước, font, màu chữ.
- **Click** một element để khoá nó. Bảng bên phải hiện selector, kích thước, font, cỡ chữ/chiều cao dòng, độ đậm, màu chữ, màu nền, margin, padding, border, bo góc. Bấm vào giá trị bất kỳ để copy. **Copy CSS** copy cả khối CSS.
- Khi đã khoá một element, **rê sang element khác** để thấy khoảng cách (px) giữa hai element bằng các đường đỏ.
- **Lấy màu**: mở EyeDropper của trình duyệt, lấy màu ở bất kỳ điểm nào trên màn hình. Mã HEX được copy ngay; bảng hiện thêm RGB và HSL. Màu được lưu vào lịch sử ở tab Công cụ (bấm ô màu để copy lại).
- **Tạm dừng**: tắt chế độ soi tạm thời để thao tác với trang.
- `Esc`: bỏ khoá; nhấn lần nữa để thoát.

Trong lúc Inspector bật, click trên trang không kích hoạt link hay nút của trang.

## 5. Tab Tải xuống

- Mỗi mục hiện trạng thái (đang tải, xong, lỗi, đã huỷ), thanh tiến độ, tốc độ, thời gian còn lại.
- Nút **✕**: huỷ. Nút **thư mục**: mở thư mục chứa file (file do trình duyệt tải mở bằng trình duyệt; file do helper tải hoặc đã chuyển sang thư mục riêng mở bằng Explorer).
- **Xoá mục đã xong**: dọn danh sách (không xoá file).
- Danh sách giữ đến khi đóng trình duyệt.

## 6. Cài đặt

Bấm biểu tượng bánh răng (hoặc tab **Cài đặt**) trong popup. Tab này có **Vị trí lưu mặc định** và **Chất lượng video tối đa**. Bấm **Tất cả cài đặt…** (hoặc chuột phải biểu tượng PMT → Options) để mở trang cài đặt đầy đủ. Cài đặt được lưu ngay khi đổi.

### 6.1. Vị trí lưu mặc định

Chọn một trong ba cách:

**1. Thư mục Downloads của Chrome/Edge** (mặc định)
- File vào `<thư mục Downloads>\<thư mục con>\<tên trang web>\`. Thư mục con mặc định là `PMT`; sửa trong ô **Thư mục con**.
- Dòng **Đang lưu vào** hiện đường dẫn đầy đủ. PMT biết đường dẫn này sau lần tải đầu tiên.
- Muốn đổi chính thư mục Downloads (ví dụ sang ổ D:), bấm **Đổi thư mục Downloads của Chrome…**. Trang `chrome://settings/downloads` (Edge: `edge://settings/downloads`) mở ra; đổi mục **Vị trí**. Cách này không cần helper, nhưng áp dụng cho mọi file tải bằng trình duyệt, không chỉ PMT.

**2. Hỏi nơi lưu mỗi lần tải**
- Trình duyệt mở hộp thoại **Lưu thành** cho từng file: video, ảnh lẻ, ảnh chụp màn hình.
- Không hỏi với: tải nhiều ảnh một lúc (tránh mở hàng chục hộp thoại), bản ghi luồng blob (MSE), file do helper tải (yt-dlp/ffmpeg). Các file này vào thư mục Downloads như cách 1.
- Bấm **Huỷ** trong hộp thoại thì mục tải chuyển sang **Đã huỷ**.

**3. Thư mục riêng trên máy** (cần helper 0.2.0 trở lên)
- Lưu vào ổ hoặc thư mục bất kỳ: `D:\Video`, ổ USB, thư mục mạng, OneDrive…
- Bấm **Chọn thư mục…**. Hộp thoại chọn thư mục của Windows mở ra. Popup sẽ tự đóng khi hộp thoại hiện (giới hạn của trình duyệt), lựa chọn vẫn được lưu; trang đang mở hiện thông báo "PMT: file sẽ lưu vào …". Mở lại PMT, tab Cài đặt hiện thư mục đã chọn.
- Cũng có thể dán đường dẫn đầy đủ vào ô rồi bấm **Dùng đường dẫn này** (hoặc Enter). PMT tạo thư mục nếu chưa có và thử ghi một file để chắc chắn ghi được.
- File vào `<thư mục đã chọn>\<tên trang web>\`. Ảnh chụp màn hình vào `<thư mục>\screenshots\`, bản ghi MSE chưa ghép vào `<thư mục>\mse\`.
- Cách hoạt động: trình duyệt chỉ cho extension ghi vào thư mục Downloads. Vì vậy file tải về Downloads trước, xong thì helper chuyển sang thư mục đã chọn. File do helper tải (yt-dlp, ghép ffmpeg) thì ghi thẳng vào thư mục đã chọn.
- Danh sách tải của trình duyệt (`Ctrl+J`) sẽ ghi "Đã xoá" hoặc "Đã di chuyển" cho các file đã chuyển. Đây là bình thường. Dùng tab **Tải xuống** của PMT, nút thư mục mở đúng chỗ mới.
- Nếu helper không chạy hoặc thư mục không ghi được (ổ USB đã rút…), file nằm lại trong `Downloads\PMT\…` và mục tải hiện lý do.
- Nếu nút **Chọn thư mục…** bị mờ: chưa cài helper, hoặc helper cũ. Chạy lại `helper\install.cmd`.

### 6.2. Các mục khác (trang cài đặt đầy đủ)

| Mục | Mặc định | Ghi chú |
|---|---|---|
| Chất lượng video tối đa | 1080p | 480p–2160p |
| Dùng helper cho HLS/DASH | Bật | Tắt để luôn ghép HLS trong trình duyệt |
| Ưu tiên H.264/AAC | Bật | |
| Gửi cookie cho yt-dlp | Bật | Chỉ cookie của trang đang tải, file tạm xoá ngay |
| Tự ghép MSE / xoá track riêng | Bật / Bật | |
| Kích thước ảnh tối thiểu | 120 px | |
| Thử tải bản gốc lớn hơn | Bật | |
| Cách chụp toàn trang | Cuộn và ghép | |

Đổi phím tắt: **Cài đặt → Đổi phím tắt** (mở `chrome://extensions/shortcuts`).

## 7. Câu hỏi thường gặp và sự cố

**Popup không thấy video nào.**
Phát video rồi bấm **Quét lại**. Nếu vẫn không có: tải lại trang (F5) rồi phát lại. Nếu trang được yt-dlp hỗ trợ, dùng thẻ yt-dlp (cần helper).

**Mở story Facebook/Instagram nhưng PMT không có thẻ nào.**
Tải lại trang (F5) khi đang mở PMT đã cài, rồi phát story vài giây. PMT phải chạy trước trình phát để đọc dữ liệu. Nếu vẫn không có, mở tab **service worker** (xem "Xem log" bên dưới) và gõ `PMT.store.getTab(<id tab>)` để xem PMT bắt được gì.

**Thẻ mạng xã hội không có ảnh bìa hay tên người đăng.**
Video chỉ được nhận qua request tới CDN (trang chưa gửi JSON mô tả). Vẫn tải được bình thường; tên file lấy theo tiêu đề tab.

**File tải từ Facebook không mở được trong "Films & TV".**
File dùng codec AV1/VP9. Mở bằng Chrome/VLC, cài "AV1 Video Extension", hoặc tải lại với lựa chọn có **H264**.

**YouTube chỉ hiện thông báo "cần helper".**
YouTube dùng giao thức stream riêng, nên không bắt được từ lưu lượng mạng. Cài helper rồi dùng **Tải cả trang bằng yt-dlp**.

**File `.ts` không mở được.**
Mở bằng VLC hoặc MPC-HC. Hoặc cài helper: luồng HLS sẽ ra MP4.

**Tải báo "Tải thất bại (SERVER_FORBIDDEN)" dù đã thử lại.**
Link đã hết hạn (nhiều CDN gắn token theo thời gian). Tải lại trang, phát video, rồi tải ngay.

**yt-dlp báo lỗi "Sign in to confirm…" hoặc "This video is private".**
Đăng nhập trang đó trong trình duyệt, giữ bật "Gửi cookie cho yt-dlp", rồi thử lại. Nếu vẫn lỗi, cập nhật yt-dlp: `helper\bin\yt-dlp.exe -U`.

**yt-dlp lỗi trên trang trước đây vẫn chạy.**
Trang đã thay đổi. Cập nhật yt-dlp (lệnh ở trên).

**Ghép MSE lỗi "Ghép thất bại".**
Thường do đổi chất lượng hoặc tua khi ghi. Ghi lại với chất lượng cố định và "Ghi từ đầu". Các file track riêng vẫn còn trong `Downloads\PMT\mse\`.

**Chụp toàn trang chỉ ra một màn hình.**
Trang dùng thanh cuộn bên trong một khung. Đổi sang chế độ DevTools Protocol, hoặc dùng chụp vùng.

**Chọn "Thư mục riêng" nhưng file vẫn nằm trong Downloads.**
Mở tab **Tải xuống**, dòng dưới mục tải ghi lý do. Thường gặp: helper chưa chạy (nhãn **Chưa có helper**), helper cũ (chạy lại `helper\install.cmd`), hoặc thư mục không còn (ổ đã rút). Chọn lại thư mục trong tab **Cài đặt**.

**Bấm "Chọn thư mục…" nhưng không thấy hộp thoại.**
Hộp thoại có thể nằm sau cửa sổ trình duyệt; tìm trên thanh taskbar. Hoặc dán đường dẫn vào ô rồi bấm **Dùng đường dẫn này**.

**Xem log.**
- Extension: `chrome://extensions` → PMT → **service worker** → tab Console. Gõ `PMT` để truy cập store, jobs, native.
- Helper: `helper\host.log`.
- Mở popup trong một tab lớn để dễ debug: `chrome-extension://gkdagnddcjphinpipcoalbbmldfccflf/popup/popup.html?tabId=<id tab>`.

## 8. Quyền riêng tư và bảo mật

- PMT không gửi dữ liệu ra ngoài. Mọi xử lý diễn ra trên máy; mạng chỉ dùng để tải chính file bạn chọn.
- Cookie chỉ chuyển cho helper cục bộ (qua stdin, không qua mạng), ghi ra file tạm quyền hạn chế và xoá ngay sau khi yt-dlp chạy xong.
- Helper chỉ nhận lệnh từ đúng extension PMT (`allowed_origins` trong `helper\com.pmt.helper.json`), chỉ nhận URL http/https, và chỉ ghép file do PMT ghi ra.
- Trang web không ra lệnh được cho PMT. Dữ liệu ghi MSE chỉ được lưu sau khi chính bạn bấm **Lưu**.
- Chỉ tải nội dung bạn có quyền lưu, theo điều khoản của trang và luật bản quyền nơi bạn sống.
