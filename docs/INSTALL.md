# Cài đặt PMT

PMT gồm hai phần:

1. **Extension** (bắt buộc): thư mục `extension/`, nạp vào Chrome hoặc Edge.
2. **Helper** (tuỳ chọn, khuyên dùng): chương trình Node.js nhỏ, gọi yt-dlp và ffmpeg. Cần cho YouTube/Facebook/TikTok, luồng DASH, HLS mã hoá, và ghép video + audio thành MP4.

## Yêu cầu

| Thành phần | Phiên bản |
|---|---|
| Windows | 10 hoặc 11 (helper hiện chỉ có script cài cho Windows) |
| Chrome hoặc Edge | 116 trở lên |
| Node.js (chỉ cho helper) | 18 trở lên, tải bản LTS ở https://nodejs.org |
| Dung lượng (helper) | khoảng 200 MB cho yt-dlp + ffmpeg |

## 1. Cài extension

### Chrome

1. Mở `chrome://extensions`.
2. Bật **Developer mode** (góc trên bên phải).
3. Bấm **Load unpacked**, chọn thư mục `extension` trong dự án (ví dụ `C:\Users\<bạn>\personal-ext\extension`).
4. Ghim PMT lên thanh công cụ: bấm biểu tượng mảnh ghép, rồi bấm ghim cạnh "PMT – Personal Media Toolkit".

### Edge

1. Mở `edge://extensions`.
2. Bật **Developer mode** (cột bên trái).
3. Bấm **Load unpacked**, chọn thư mục `extension`.

### Kiểm tra

- ID hiển thị trên thẻ extension phải là `gkdagnddcjphinpipcoalbbmldfccflf`. ID cố định nhờ trường `key` trong `manifest.json`, nên giống nhau trên mọi máy và cả hai trình duyệt.
- Mở một trang có video, bấm biểu tượng PMT (hoặc `Alt+Shift+M`). Tab **Media** phải hiện video (tab con **Video**) và ảnh (tab con **Ảnh**).

> Chrome có thể hiện thông báo "Disable developer mode extensions" khi khởi động. Bấm đóng (không chọn Disable). Đây là cách duy nhất để chạy extension cá nhân không qua Web Store.

## 2. Cài helper (yt-dlp + ffmpeg)

1. Cài Node.js nếu chưa có. Mở PowerShell, gõ `node --version`; phải ra `v18` trở lên.
2. Bấm đúp `helper\install.cmd`. Script sẽ:
   - kiểm tra Node.js;
   - tính ID extension từ `extension\manifest.json`;
   - tải `yt-dlp.exe` (GitHub yt-dlp/yt-dlp) và `ffmpeg.exe` (GitHub BtbN/FFmpeg-Builds) vào `helper\bin` nếu máy chưa có trong PATH;
   - tạo `helper\host.bat` và `helper\com.pmt.helper.json`;
   - đăng ký helper cho Chrome và Edge trong registry của người dùng hiện tại (`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.pmt.helper` và `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.pmt.helper`), không cần quyền admin;
   - chạy tự kiểm tra và in phiên bản yt-dlp/ffmpeg.
3. Mở popup PMT: nhãn ở góc trên phải phải là **Helper** có chấm xanh. Nếu chưa, bấm vào nhãn để kiểm tra lại, hoặc vào **Cài đặt → Kiểm tra lại**.

Tuỳ chọn của script (chạy trong PowerShell):

```powershell
# Đã có yt-dlp/ffmpeg trong PATH, không tải gì:
powershell -ExecutionPolicy Bypass -File helper\install.ps1 -SkipDownload

# Dùng ID khác (nếu bạn đổi key trong manifest):
powershell -ExecutionPolicy Bypass -File helper\install.ps1 -ExtensionId <32 chữ a-p>
```

File tải bằng helper được lưu vào `C:\Users\<bạn>\Downloads\PMT`. Đổi nơi lưu trong popup: tab **Cài đặt → Vị trí lưu mặc định** (lựa chọn **Thư mục riêng trên máy** cần helper này).

## 3. Cập nhật

- **Extension:** lấy mã mới về, rồi bấm nút tải lại (mũi tên vòng) trên thẻ PMT ở trang extensions.
- **yt-dlp:** nên cập nhật khi một trang đột nhiên lỗi:
  ```powershell
  helper\bin\yt-dlp.exe -U
  ```
  Nếu yt-dlp nằm trong PATH (cài bằng winget/pip) thì cập nhật theo cách đã cài.
- **ffmpeg:** xoá `helper\bin\ffmpeg.exe` rồi chạy lại `install.cmd`.
- **Di chuyển thư mục dự án:** chạy lại `install.cmd`, vì đường dẫn helper nằm trong registry.
- **Helper:** sau khi lấy mã mới, chạy lại `install.cmd` (không tải lại yt-dlp/ffmpeg nếu đã có). Ví dụ: lựa chọn **Thư mục riêng trên máy** cần helper 0.2.0; trang Cài đặt báo "Helper cũ" nếu bản đang chạy cũ hơn.

## 4. Gỡ cài đặt

1. Trang extensions → PMT → **Remove**.
2. Bấm đúp `helper\uninstall.cmd` để xoá đăng ký registry và file sinh ra. Muốn xoá luôn yt-dlp/ffmpeg trong `helper\bin`:
   ```powershell
   powershell -ExecutionPolicy Bypass -File helper\uninstall.ps1 -All
   ```

## 5. Sự cố khi cài

| Hiện tượng | Nguyên nhân và cách xử lý |
|---|---|
| "Manifest file is missing or unreadable" | Chọn sai thư mục. Phải chọn thư mục `extension`, không phải thư mục gốc dự án |
| Popup báo "Chưa cài helper" | Chưa chạy `install.cmd`, hoặc đã di chuyển thư mục dự án. Chạy lại `install.cmd` |
| "Helper chưa cho phép extension này" | ID extension khác ID trong `helper\com.pmt.helper.json`. Chạy lại `install.cmd` (hoặc truyền `-ExtensionId`) |
| "Helper thoát bất thường" | Node.js bị gỡ hoặc đổi đường dẫn. Chạy lại `install.cmd`; xem `helper\host.log` |
| Script báo không tải được yt-dlp/ffmpeg | Mạng chặn GitHub. Tải tay `yt-dlp.exe` và `ffmpeg.exe` bỏ vào `helper\bin`, rồi chạy `install.ps1 -SkipDownload` |
| PowerShell chặn script | Dùng `install.cmd` (đã kèm `-ExecutionPolicy Bypass`) |
| Kiểm tra helper bằng tay | `npm run helper:test` hoặc `node helper\selftest.mjs` |
