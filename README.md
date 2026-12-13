# PMT – Personal Media Toolkit

Extension cá nhân cho **Chrome và Edge** (Manifest V3), chạy hoàn toàn trên máy, kèm một helper cục bộ tuỳ chọn.

| Tính năng | Mô tả ngắn |
|---|---|
| Quét media | Bắt video, audio, luồng HLS (`.m3u8`), DASH (`.mpd`) từ lưu lượng mạng; quét ảnh trong trang (kể cả `srcset`, lazy-load, ảnh nền CSS, shadow DOM, iframe) |
| Tải về | File trực tiếp, ảnh hàng loạt, HLS ghép ngay trong trình duyệt, tự chọn chất lượng tốt nhất **≤ 1080p** (đổi được) |
| YouTube | Nút **Tải xuống** ngay trên trình phát (video, Shorts, video nhúng) và thẻ YouTube trong popup: mọi độ phân giải đến 4K kèm dung lượng, **MP3** hoặc **M4A**, tiến độ hiện trên nút (cần helper) |
| Mạng xã hội | Story, reels, bài đăng Facebook / Instagram / Threads / TikTok / X: đọc dữ liệu trình phát của trang, liệt kê mọi chất lượng, ghép hình + tiếng thành 1 file MP4 ngay trong trình duyệt (không cần helper) |
| Chỉ định phần tử | Chọn một phần tử trên trang như công cụ chọn phần tử của DevTools (↑ phần tử cha, thanh đường dẫn để mở rộng/thu hẹp); popup chỉ hiện cách tải các video và ảnh của phần tử đó, kể cả video bị lớp phủ che và trong iframe |
| Trang chặn tải | Không phụ thuộc chuột phải hay nút tải; tự gửi Referer của trang khi server chống hotlink; tải trọn video `blob:` (MSE) khi trang giấu link, không cần phát hết |
| Helper (tuỳ chọn) | yt-dlp + ffmpeg qua Native Messaging: YouTube, Facebook, TikTok, X, Vimeo…, ghép video+audio thành MP4, HLS mã hoá AES-128, luồng live |
| Vị trí lưu | Mặc định lưu thẳng vào thư mục lưu của PMT (lúc đầu là `Downloads` của bạn, sửa được, như `D:\Video`; không tạo thư mục con, không phụ thuộc thư mục tải về của trình duyệt; helper chuyển file sang). Hoặc thư mục Downloads của trình duyệt, hoặc hỏi nơi lưu mỗi lần |
| Chụp màn hình | Vùng nhìn thấy, toàn trang (cuộn + ghép hoặc DevTools Protocol), vùng chọn |
| Inspector | Lấy màu (EyeDropper), xem kích thước/font/màu/margin/padding, đo khoảng cách giữa hai element, copy CSS |

PMT **không** giải mã DRM (Widevine, PlayReady, FairPlay). Nội dung được bảo vệ sẽ bị đánh dấu "DRM" và không tải. Chỉ tải nội dung bạn có quyền lưu.

## Cài nhanh

1. Mở `chrome://extensions` (hoặc `edge://extensions`), bật **Developer mode**, bấm **Load unpacked**, chọn thư mục `extension/`.
2. (Tuỳ chọn) Bấm đúp `helper\install.cmd` để cài helper (cần Node.js 18+).
3. Mở trang có video, bấm biểu tượng PMT hoặc nhấn `Alt+Shift+M`.

Chi tiết: [docs/INSTALL.md](docs/INSTALL.md) · Hướng dẫn sử dụng: [docs/USAGE.md](docs/USAGE.md) · Kế hoạch và kiến trúc: [docs/PLAN.md](docs/PLAN.md)

## Cấu trúc

```
extension/            Mã extension (load unpacked thư mục này)
  manifest.json       MV3, có "key" để ID cố định: gkdagnddcjphinpipcoalbbmldfccflf
  background/         Service worker: sniffer, jobs, screenshot, native client, DNR rules
  content/            social.js + hook.js (MAIN world), bridge.js, scanner.js, media-pick.js (chọn phần tử trên trang như DevTools), picker.js, capture.js, region.js
  offscreen/          Blob URL, ghép đoạn HLS, ghép ảnh chụp, tải dự phòng có Referer
  receiver/           Frame ẩn nhận dữ liệu video blob (MSE), ghép MP4 (lib/fmp4.js) và lưu bằng chrome.downloads
  popup/ options/     Giao diện (popup/thumbs.js: ảnh xem trước video)
  lib/                Hàm thuần: parser HLS/DASH, phân loại media, URL CDN Meta, ghép MP4, ghép media đã chỉ định (pick.js), tiện ích (có unit test)
helper/               Native Messaging host (Node.js) + script cài/gỡ cho Windows
tests/                Unit test (node:test)
tools/                Sinh key/icon, kiểm tra tĩnh
docs/                 Kế hoạch, cài đặt, sử dụng
```

## Lệnh cho người phát triển

```bash
npm test            # unit test: parser, phân loại, mạng xã hội, ghép MP4, helper protocol
npm run check       # kiểm tra manifest, import, cú pháp mọi file JS
npm run helper:test # chạy helper như Chrome gọi và in phiên bản yt-dlp/ffmpeg
npm run ext-id      # in ID extension tính từ manifest
npm run icons       # vẽ lại icon
```

Không cần build: sửa file rồi bấm **Reload** ở trang extensions.
