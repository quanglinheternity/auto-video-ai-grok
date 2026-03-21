# 🎬 Grok Fashion Auto Video — Chrome Extension

Tự động tạo và upscale video thời trang từ nhiều ảnh trên Grok Imagine.

---

## 📦 Cài đặt (Load Unpacked)

1. Mở Chrome → vào `chrome://extensions/`
2. Bật **Developer mode** (góc trên phải)
3. Bấm **"Load unpacked"**
4. Chọn thư mục `grok-fashion-ext` này
5. Extension sẽ hiện trên thanh công cụ Chrome

---

## 🚀 Cách dùng

1. Mở tab `https://grok.com/imagine` (phải đăng nhập)
2. Bấm icon extension để mở popup
3. Chỉnh **số video mỗi ảnh** (mặc định 3)
4. Chỉnh **Prompt** nếu muốn
5. Bấm **▶ Bắt đầu**
6. Một hộp chọn file sẽ hiện ra → chọn nhiều ảnh
7. Extension tự động:
   - Upload từng ảnh
   - Tạo N video với prompt đã nhập
   - Upscale lên HD nếu cần
   - Download về thư mục `GrokFashion/` trong Downloads

---

## 📂 File được download về đâu?

`Downloads/GrokFashion/tên_ảnh_v1.mp4`, `_v2.mp4`, `_v3.mp4`, ...

---

## ⚠️ Lưu ý

- Cần đăng nhập Grok trước
- Chạy xong từng ảnh sẽ tự back về trang chính
- Bấm **⏹ Dừng** để ngắt giữa chừng
- Mỗi video mất ~1-3 phút để render + upscale
