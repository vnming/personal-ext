# Hướng dẫn sử dụng PMT

Mở PMT bằng biểu tượng trên thanh công cụ hoặc `Alt+Shift+M`. Popup có bốn tab: **Media**, **Công cụ**, **Tải xuống**, **Cài đặt**. Số trên biểu tượng PMT là số video/luồng tìm được ở tab hiện tại.

Tab **Media** có ba tab con: **Video** (video, audio, luồng HLS/DASH, luồng blob, thẻ YouTube, thẻ yt-dlp), **Ảnh** (lưới ảnh và bộ lọc) và **Chỉ định** (chọn một phần tử trên trang và chỉ tải media của nó, xem [mục 1.5](#15-chỉ-định-phần-tử-trên-trang)). Số bên cạnh mỗi tab con là số mục tìm được. PMT nhớ tab con bạn chọn lần trước. Nút **Quét lại** quét cả video lẫn ảnh.

Nhãn ở góc trên phải cho biết trạng thái helper. **Helper** chấm xanh: đã kết nối yt-dlp + ffmpeg. **Chưa có helper**: chỉ dùng được các tính năng trong trình duyệt. **Đang kiểm tra…**: lần đầu PMT kết nối helper (vài giây). PMT nhớ kết quả lần kiểm tra trước nên popup mở ngay; việc kiểm tra lại chạy nền và nhãn tự đổi nếu kết quả khác. Bấm vào nhãn để kiểm tra lại ngay.

## 1. Tải video

### Quy tắc chung

- **Phát video trước rồi mới mở PMT.** Nhiều trang chỉ tải luồng khi bấm Play. Nếu danh sách trống, phát vài giây rồi bấm **Quét lại**.
- PMT tự chọn chất lượng **tốt nhất ≤ 1080p**. Đổi mức trần trong **Cài đặt → Chất lượng video tối đa**.
- Mặc định mọi file lưu thẳng vào thư mục lưu của PMT, không có thư mục con. Thư mục này lúc đầu là thư mục `Downloads` của bạn (`C:\Users\<tên>\Downloads`), sửa được, và không phụ thuộc thư mục tải về đặt trong Chrome/Edge. Đổi ở tab **Cài đặt → Vị trí lưu mặc định** (xem [mục 6](#6-cài-đặt)).
- Theo dõi tiến độ, huỷ, hoặc mở thư mục chứa file ở tab **Tải xuống**.

### Các loại mục trong danh sách

Mỗi mục video có ảnh xem trước bên trái, nhãn loại (MP4, HLS, Blob…) nằm trên ảnh. Ảnh lấy theo thứ tự:

1. Khung hình video đang hiện trên trang lúc quét (bấm **Quét lại** để lấy khung mới). Luồng HLS/DASH và mục Blob dùng khung hình của trình phát trên trang.
2. Ảnh bìa (`poster`) của thẻ video, nếu trang chưa nạp hình.
3. PMT tự lấy một khung ở khoảng 10% độ dài video: với file video trực tiếp (cả file ở trang khác, có chống hotlink) và luồng HLS dạng fMP4 không có trình phát nào trên trang (PMT tải một đoạn nhỏ của mức chất lượng thấp nhất).

Ô xám có dấu ▶ nghĩa là chưa có ảnh: video chưa nạp hình, luồng HLS dạng `.ts` (trình duyệt không giải mã được), luồng DASH không có trình phát trên trang, hoặc video có DRM. Audio không có ảnh xem trước.

| Nhãn | Ý nghĩa | Bấm "Tải" sẽ |
|---|---|---|
| **MP4 / WEBM / MP3…** | File trực tiếp | Lưu ngay. Nếu server chặn hotlink, PMT tự tải lại kèm Referer của trang |
| **HLS** | Luồng `.m3u8`. Có ô chọn chất lượng nếu là playlist master | Có helper: yt-dlp tải và ghép thành MP4. Không helper: PMT ghép các đoạn ngay trong trình duyệt thành `.ts` (hoặc `.mp4`); audio tách riêng lưu thành file thứ hai |
| **DASH** | Luồng `.mpd` (video và audio tách rời) | Cần helper: yt-dlp tải đúng chất lượng đã chọn và ghép thành MP4 |
| **Thẻ YouTube** (ảnh bìa, tiêu đề, danh sách chất lượng) | Video YouTube của tab đang mở | Tải đúng dòng đã bấm: MP4 theo độ phân giải, MP3 hoặc M4A. Cần helper, xem mục 1.2 |
| **Thẻ có ảnh nhỏ + nhãn FB / IG / TH / TT / X** | Một video Facebook, Instagram, Threads, TikTok hoặc X | Tải chất lượng đã chọn, xem mục 1.1 |
| **Blob** | Video phát qua `blob:` (trang giấu link thật) | Tải toàn bộ video thành một file MP4, kể cả khi video đang dừng. Xem mục 1.4 |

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
3. Chọn chất lượng trong ô, bấm **Tải**. File lưu vào thư mục lưu của PMT, tên dạng `<người đăng> - <chú thích> [1080p].mp4`.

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
- Thẻ **Blob** vẫn hiện ở cuối danh sách làm phương án dự phòng.

### 1.2. YouTube (cần helper)

YouTube không để lộ link video, và trình phát của YouTube không tải lại phần đã phát. Vì vậy PMT tải YouTube bằng yt-dlp qua helper. Có hai chỗ để tải.

**Nút "Tải xuống" trên trình phát.** Rê chuột vào video: nút hiện ở góc trên bên trái, cùng lúc với thanh điều khiển của YouTube. Bấm nút để mở danh sách:

- **Video**: mọi độ phân giải YouTube có (2160p, 1440p, 1080p60, 720p…), kèm codec và dung lượng ước tính. File là MP4 có cả hình và tiếng.
- **Chỉ âm thanh**: **MP3** (chuyển đổi, khoảng 245 kbps) hoặc **M4A** (âm thanh gốc của YouTube, không chuyển đổi nên nhanh hơn).

Bấm một dòng là tải. Nút hiện tiến độ, ví dụ `1080p · 42%`, xong thì đổi thành `Đã tải 1080p ✓`. Mở lại danh sách để bấm **Mở thư mục**. Nút có trên trang xem video, Shorts (nút nằm dưới nút tạm dừng và âm lượng) và video YouTube nhúng trong trang khác (nút nằm dưới tiêu đề video). Bấm nút không làm dừng video. Bấm Esc hoặc bấm ra ngoài để đóng danh sách.

**Popup PMT.** Trên trang video YouTube, tab **Media → Video** có thẻ YouTube với cùng danh sách, kèm ảnh bìa, tiêu đề, kênh và độ dài. Bấm **Tải** ở dòng cần tải. Tiến độ hiện trên nút **Tải**, trên nút ở trang và ở tab **Tải xuống**.

Lưu ý:

- Lần đầu mở danh sách, yt-dlp cần khoảng 5–10 giây để đọc video. PMT nhớ danh sách 20 phút, mở lại là hiện ngay.
- Dung lượng là số ước tính do YouTube báo (MP3 tính theo độ dài video). File thật có thể chênh vài phần trăm.
- Mức 1440p và 2160p thường là VP9 hoặc AV1 vì YouTube không có H.264 ở các mức này. Chrome và VLC mở được ngay. Trình phát của Windows cần "VP9 Video Extensions" hoặc "AV1 Video Extension" (miễn phí trên Microsoft Store). Từ 1080p trở xuống, PMT chọn H.264 + AAC khi bật **Ưu tiên H.264/AAC**.
- Cookie: PMT tải YouTube mà **không gửi cookie**. Chỉ khi yt-dlp báo video cần đăng nhập (giới hạn độ tuổi, video riêng tư, video cho hội viên), PMT mới gửi cookie YouTube của trình duyệt, và chỉ khi bật **Gửi cookie cho yt-dlp**.
- Chưa có helper: danh sách báo cần helper và có nút **Mở Cài đặt PMT**.
- Không muốn thấy nút trên trình phát: tắt **Cài đặt → Hiện nút "Tải xuống" trên trình phát YouTube**. Thẻ trong popup vẫn dùng được.
- Trên YouTube, PMT không hiện mục **Blob** và thẻ **Tải cả trang bằng yt-dlp**: thẻ YouTube làm thay cả hai.
- Video có DRM (phim mua hoặc thuê, một số video nhạc trả phí) không tải được.

### 1.3. Tải cả trang bằng yt-dlp (cần helper)

Thẻ **Tải cả trang bằng yt-dlp** hiện khi helper đã kết nối (trên trang video YouTube, thẻ YouTube ở mục 1.2 thay cho thẻ này). Đây là cách tốt nhất cho Facebook, TikTok, X/Twitter, Vimeo, Dailymotion, Bilibili và hơn 1.800 trang khác.

- **Tải ≤1080p**: tải ngay với chất lượng mặc định.
- **Xem các chất lượng**: yt-dlp đọc trang (5–30 giây), rồi liệt kê độ phân giải, codec và dung lượng ước tính. Chọn một mức, hoặc **Chỉ audio**, rồi bấm **Tải**.
- Nội dung cần đăng nhập: giữ bật **Cài đặt → Gửi cookie của trang cho yt-dlp**. PMT ghi cookie của đúng trang đó ra file tạm cho yt-dlp, rồi xoá ngay khi xong.
- Khi cùng độ phân giải, PMT ưu tiên H.264/AAC để file mở được trên mọi máy (tắt trong Cài đặt nếu muốn VP9/AV1).

### 1.4. Video dạng blob

Dùng khi trang không lộ link video (thẻ **Blob**) và yt-dlp không hỗ trợ trang đó. Thẻ hiện độ phân giải, độ dài và các track, ví dụ `1280×720 · 10:00 · video + audio`.

1. Mở trang và để trình phát nạp video. Không cần bấm phát.
2. Mở PMT, bấm **Tải** trên thẻ **Blob**.
3. Thanh tiến trình hiện ngay trên thẻ và trong tab **Tải xuống**: phần trăm, thời lượng đã tải trên tổng thời lượng, dung lượng.
4. Khi xong, file `<tiêu đề trang>.mp4` nằm trong thư mục lưu của PMT, hoặc theo **Vị trí lưu** bạn chọn (kể cả chế độ "Hỏi nơi lưu").

Cách hoạt động: PMT xoá bộ đệm của trình phát mà trình phát không biết, đưa vị trí phát về 0:00, rồi dời dần tới cuối phần đã nạp. Video vẫn dừng suốt quá trình. Trình phát vì thế tải lần lượt mọi đoạn với tốc độ mạng. PMT chép từng đoạn, sắp theo thời gian, bỏ đoạn trùng và ghép video với audio thành một file MP4 ngay trong trình duyệt. Không cần helper.

Trong lúc tải:

- Video trên trang tạm dừng. Đừng bấm phát hay tua cho đến khi xong. Sau khi tải, PMT trả video về đúng vị trí cũ.
- Có thể đóng popup. Đừng đóng hoặc tải lại trang, nếu không mục tải sẽ báo lỗi.
- Muốn dừng, bấm nút huỷ ở tab **Tải xuống**. Trình phát chạy lại bình thường.

Thời gian đo trên máy (video 3 phút 720p, máy chủ cục bộ): hls.js khoảng 5 giây, video.js khoảng 6 giây, dash.js khoảng 8 giây, Shaka khoảng 30 giây (Shaka chỉ nạp trước 10 giây mỗi lần). Video 10 phút với hls.js: khoảng 46 giây. Trên mạng thật, thời gian phụ thuộc tốc độ tải.

Giới hạn:

- Chất lượng là mức trình phát đang dùng. Muốn bản cao nhất, chọn chất lượng cao nhất trong trình phát (tắt "Tự động") trước khi bấm **Tải**. Nếu trình phát đổi chất lượng giữa chừng, PMT giữ mức có nhiều đoạn nhất và ghi "Thiếu N đoạn" ở tab **Tải xuống**.
- Luồng trực tiếp (live) không tải được vì không có điểm kết thúc. Dùng yt-dlp nếu trang được hỗ trợ.
- Nội dung DRM không tải được. PMT phát hiện và từ chối.
- Tối đa 4 GB mỗi video.
- Nếu trình phát ngừng nạp 45 giây, PMT lưu phần đã có (khi có ít nhất 10 giây) và ghi chú "file có thể thiếu đoạn cuối".
- Luồng WebM (VP9/Opus) không ghép được trong trình duyệt. PMT lưu các track riêng vào `Downloads\PMT\mse\`. Có helper và bật **Tự ghép video + audio** thì ffmpeg ghép thành một file.
- Nếu trang chặn khung lưu của PMT, PMT dùng chế độ dự phòng: lưu track thô thẳng vào thư mục Downloads (tên `pmt-mse-…`). Nếu Chrome hỏi "tải nhiều tệp", chọn **Cho phép**.
- Nếu popup báo "Có video dạng blob nhưng chưa bắt được luồng": tải lại trang (F5) rồi mở PMT. PMT phải chạy trước trình phát mới thấy luồng.
- Trình phát chạy MediaSource trong Web Worker thì PMT không thấy luồng. Dùng yt-dlp nếu trang được hỗ trợ.

### 1.5. Chỉ định phần tử trên trang

Trang có nhiều video hoặc ảnh thì danh sách dài. Tab con **Chỉ định** chỉ hiện cách tải media của đúng phần tử bạn chọn trên trang. Cách chọn giống công cụ **Chọn phần tử** của DevTools (`Ctrl+Shift+C`).

1. Mở PMT, chọn **Media → Chỉ định**, bấm **Chọn phần tử trên trang**. Popup đóng lại.
2. Di chuột lên trang. Phần tử dưới con trỏ được tô màu như DevTools: cam là lề (margin), vàng là viền, xanh lá là padding, xanh dương là nội dung. Nhãn trên phần tử ghi tên (`thẻ#id.class`), kích thước và số media sẽ lấy, ví dụ "1 video · 3 ảnh". Media sẽ lấy có khung nét đứt: xanh ngọc là media nằm trong phần tử, tím là media nằm dưới phần tử. Phần tử trong iframe cũng chọn được.
3. Bấm **↑** để chọn phần tử cha (mở rộng vùng chọn, ví dụ cả bài đăng hoặc cả bộ ảnh). Bấm **↓** để quay lại phần tử con.
4. Bấm chuột (hoặc nhấn Enter) để chọn. Cú bấm không đến được trang, nên video không phát và link không mở. Bấm vào đúng phần tử đang tô thì PMT giữ mức đã chọn bằng ↑/↓. PMT mở lại popup ở tab **Chỉ định**. Nếu trình duyệt không cho tự mở popup, PMT hiện thông báo trên trang: nhấn `Alt+Shift+M`.
5. Nhấn **Esc** hoặc nút **Huỷ** trên thanh hướng dẫn để thoát mà không chọn.

Media của một phần tử gồm:

- Video, audio, ảnh (từ 24 px), ảnh nền CSS (phần tử từ 40 px) nằm bên trong phần tử, kể cả trong shadow DOM mở.
- Video nằm dưới phần tử tại điểm bạn bấm. Vì vậy bấm vào lớp phủ trong suốt của trình phát vẫn lấy được video bên dưới.
- Ảnh nằm dưới phần tử tại điểm bấm, chỉ khi phần tử không chứa media nào.

Popup hiện:

- Thẻ tóm tắt: tên phần tử, kích thước trên trang, số video và ảnh, tên miền của iframe nếu phần tử nằm trong iframe.
- Thanh đường dẫn từ `html` đến phần tử đã chọn, như thanh dưới cùng của DevTools. Bấm một mục để mở rộng hoặc thu hẹp vùng chọn: PMT đọc lại media của phần tử đó trên trang, không cần chọn lại. Nút ↑/↓ bên trái làm việc tương tự. Di chuột lên một mục thì phần tử đó được tô trên trang.
- Mỗi video một nhóm: tên, kích thước, độ dài, đang phát hay tạm dừng, ghi chú nếu video nằm dưới phần tử; rồi các mục tải của video đó (bảng dưới).
- Ảnh: một ảnh thì hiện mọi bản tải được (bảng dưới). Nhiều ảnh thì hiện lưới như tab **Ảnh**, chọn sẵn tất cả, mỗi ô lấy bản lớn nhất trong `srcset` nếu có. Bấm ô để bỏ chọn, bấm **Tải (n)** để tải các ảnh đã chọn.

Phần tử không chứa media thì popup báo và gợi ý bấm ↑ hoặc một phần tử cha. Trang đã thay đổi (phần tử bị xoá) thì không đổi vùng chọn được: chọn lại.

| Media đã chọn | Tab hiện |
|---|---|
| Video hoặc audio có file trực tiếp | Mục của file đó, cùng các `<source>` khác của thẻ (thường là các chất lượng khác) |
| Video `blob:` | Mục **Blob** của chính video đó (tải toàn bộ, xem mục 1.4) và các luồng HLS/DASH mà khung chứa video đã tải. Nếu khung có nhiều trình phát, PMT báo luồng có thể thuộc video khác |
| Video mạng xã hội | Thẻ video Facebook / Instagram / TikTok / X tương ứng. PMT nhận ra video qua mã trong link của bài đăng, cùng file, cùng độ dài, hoặc video vừa phát. Không chắc chắn thì PMT không đoán |
| Video có link bài đăng hoặc trang xem (cần helper) | Thẻ **Tải bằng yt-dlp từ liên kết của video**: tải đúng bài đó thay vì cả trang. Hữu ích trên bảng tin |
| Ảnh | Ảnh đang hiển thị, bản lớn nhất trong `srcset`, bản gốc khai báo trong thuộc tính `data-*`, ảnh gốc từ link bao quanh; hoặc ảnh nền CSS, ảnh trong SVG. Kích thước ghi là của chính file ảnh. Ảnh nằm trong link tới một video (và có helper) thì có thêm thẻ yt-dlp |

PMT giữ lựa chọn đến khi bạn bấm **Bỏ chọn**, chọn phần tử khác, hoặc tải lại hay chuyển trang. Bấm **Chọn phần tử khác** để chọn lại.

Không tải được: video phát từ camera hoặc cuộc gọi (WebRTC), ảnh vẽ bằng script hoặc ảnh dạng `blob:`. Video `blob:` mà popup báo "Chưa bắt được dữ liệu": tải lại trang (F5), phát vài giây rồi chọn lại.

## 2. Tải ảnh

Tab con **Ảnh** trong tab Media liệt kê ảnh trong trang (kể cả trong iframe và shadow DOM): thẻ `img`, bản lớn nhất trong `srcset`, thuộc tính lazy-load (`data-src`…), ảnh nền CSS, poster video, link trỏ tới file ảnh, ảnh Open Graph. Ảnh tải qua mạng lớn hơn 40 KB cũng được thêm vào.

- **Tối thiểu … px**: ẩn ảnh có chiều rộng hoặc cao nhỏ hơn giá trị này (mặc định 120, được nhớ lại).
- **Lọc định dạng**: JPG, PNG, WEBP, GIF, SVG, AVIF.
- Bấm vào ảnh để chọn, **Chọn tất cả** để chọn mọi ảnh đang hiện, rồi **Tải (n)**.
- Rê chuột lên ảnh rồi bấm biểu tượng tải để lưu riêng ảnh đó.
- Muốn tải đúng một ảnh đang thấy trên trang mà không tìm trong lưới: dùng tab con **Chỉ định** ([mục 1.5](#15-chỉ-định-phần-tử-trên-trang)).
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

Chọn một trong ba cách. Cả ba đều lưu thẳng vào thư mục, không tạo thư mục con (không còn `PMT\<tên trang web>\`).

**1. Thư mục lưu của PMT** (mặc định, cần helper)
- Ô **Thư mục lưu** hiện thư mục đang dùng. Lúc đầu là thư mục `Downloads` của bạn (thư mục Downloads của Windows, kể cả khi bạn đã dời nó sang ổ khác). Dòng "Đang dùng thư mục mặc định" cho biết bạn chưa đặt thư mục riêng.
- Thư mục này tách khỏi thư mục tải về đặt trong Chrome/Edge: đổi một bên không ảnh hưởng bên kia.
- Đổi thư mục: bấm **Chọn thư mục…**, hoặc dán đường dẫn đầy đủ (ví dụ `D:\Video`, ổ USB, thư mục mạng, OneDrive) vào ô rồi bấm **Dùng đường dẫn này** (hoặc Enter). PMT tạo thư mục nếu chưa có và thử ghi một file để chắc chắn ghi được.
- **Chọn thư mục…** mở hộp thoại chọn thư mục của Windows. Popup tự đóng khi hộp thoại hiện (giới hạn của trình duyệt), lựa chọn vẫn được lưu; trang đang mở hiện thông báo "PMT: file sẽ lưu vào …".
- Bấm **Về mặc định** (hoặc xoá trống ô rồi bấm **Dùng thư mục mặc định**) để quay lại thư mục `Downloads` của bạn.
- Cách hoạt động: trình duyệt chỉ cho extension ghi vào thư mục tải về của trình duyệt. Vì vậy file tải về đó trước, xong thì helper chuyển sang thư mục lưu của PMT, giữ tên PMT đặt (bỏ hậu tố " (1)" do trình duyệt thêm). Hai thư mục trùng nhau thì file nằm yên. File do helper tải (yt-dlp, ghép ffmpeg) ghi thẳng vào thư mục lưu.
- Danh sách tải của trình duyệt (`Ctrl+J`) ghi "Đã xoá" hoặc "Đã di chuyển" cho file đã chuyển. Đây là bình thường. Dùng tab **Tải xuống** của PMT, nút thư mục mở đúng chỗ mới.
- Chưa có helper: file nằm trong thư mục tải về của trình duyệt. Đã đặt thư mục riêng mà helper không chạy hoặc thư mục không ghi được (ổ USB đã rút…): file cũng nằm lại đó và mục tải hiện lý do.
- Ô và nút **Chọn thư mục…** bị mờ: chưa cài helper, hoặc helper cũ. Chạy lại `helper\install.cmd`.

**2. Thư mục Downloads của Chrome/Edge**
- File vào thẳng thư mục tải về đặt trong trình duyệt. Không cần helper.
- Dòng **Đang lưu vào** hiện đường dẫn đầy đủ. PMT biết đường dẫn này sau lần tải đầu tiên.
- Muốn đổi thư mục này (ví dụ sang ổ D:), bấm **Đổi thư mục Downloads của Chrome…**. Trang `chrome://settings/downloads` (Edge: `edge://settings/downloads`) mở ra; đổi mục **Vị trí**. Thay đổi này áp dụng cho mọi file tải bằng trình duyệt, không chỉ PMT.

**3. Hỏi nơi lưu mỗi lần tải**
- Trình duyệt mở hộp thoại **Lưu thành** cho từng file: video, ảnh lẻ, ảnh chụp màn hình.
- Không hỏi với: tải nhiều ảnh một lúc (tránh mở hàng chục hộp thoại), track riêng của video blob (WebM hoặc chế độ dự phòng), file do helper tải (yt-dlp/ffmpeg). Các file này vào thư mục tải về của trình duyệt như cách 2.
- Bấm **Huỷ** trong hộp thoại thì mục tải chuyển sang **Đã huỷ**.

Cài đặt từ bản cũ: nếu bạn đang dùng mặc định cũ (`Downloads\PMT\<tên trang web>\`), PMT tự chuyển sang cách 1. Thư mục riêng hoặc "Hỏi nơi lưu" đã chọn thì giữ nguyên, chỉ bỏ thư mục con.

### 6.2. Các mục khác (trang cài đặt đầy đủ)

| Mục | Mặc định | Ghi chú |
|---|---|---|
| Chất lượng video tối đa | 1080p | 480p–2160p |
| Dùng helper cho HLS/DASH | Bật | Tắt để luôn ghép HLS trong trình duyệt |
| Ưu tiên H.264/AAC | Bật | |
| Gửi cookie cho yt-dlp | Bật | Chỉ cookie của trang đang tải, file tạm xoá ngay. Với YouTube: chỉ gửi khi video cần đăng nhập |
| Nút "Tải xuống" trên trình phát YouTube | Bật | Tắt thì chỉ tải YouTube từ popup |
| Video blob: tự ghép / xoá track riêng | Bật / Bật | Chỉ dùng khi video blob phải lưu thành track riêng (WebM, chế độ dự phòng) |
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
YouTube không để lộ link video, nên PMT tải YouTube bằng yt-dlp. Cài helper (`helper\install.cmd`), rồi dùng nút **Tải xuống** trên trình phát hoặc thẻ YouTube trong popup (mục 1.2).

**YouTube báo "không phải bot" hoặc lỗi HTTP 403.**
Mở youtube.com trong trình duyệt (đăng nhập nếu được) rồi bấm **Thử lại**. Nếu vẫn lỗi, cập nhật yt-dlp: `helper\bin\yt-dlp.exe -U`.

**File `.ts` không mở được.**
Mở bằng VLC hoặc MPC-HC. Hoặc cài helper: luồng HLS sẽ ra MP4.

**Tải báo "Tải thất bại (SERVER_FORBIDDEN)" dù đã thử lại.**
Link đã hết hạn (nhiều CDN gắn token theo thời gian). Tải lại trang, phát video, rồi tải ngay.

**yt-dlp báo lỗi "Sign in to confirm…" hoặc "This video is private".**
Đăng nhập trang đó trong trình duyệt, giữ bật "Gửi cookie cho yt-dlp", rồi thử lại. Nếu vẫn lỗi, cập nhật yt-dlp: `helper\bin\yt-dlp.exe -U`.

**yt-dlp lỗi trên trang trước đây vẫn chạy.**
Trang đã thay đổi. Cập nhật yt-dlp (lệnh ở trên).

**Video blob báo "Thiếu N đoạn" hoặc "Chỉ có X / Y".**
Trình phát đã đổi chất lượng giữa chừng hoặc không nạp được một số đoạn. Chọn cố định một chất lượng trong trình phát rồi bấm **Tải** lại.

**Video blob báo "Trình phát không tải thêm dữ liệu".**
Một số trình phát chỉ nạp tiếp khi video đã từng phát. Bấm phát vài giây, dừng, rồi bấm **Tải** lại.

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
- Trang web không ra lệnh được cho PMT. Dữ liệu video blob chỉ được lưu sau khi chính bạn bấm **Tải** trong PMT.
- Chỉ tải nội dung bạn có quyền lưu, theo điều khoản của trang và luật bản quyền nơi bạn sống.
