// Các hàm làm việc với file trên ổ đĩa (tạo thư mục, đọc, xóa, ghi), dạng Promise để dùng với await.
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
// path: ghép đường dẫn file đúng chuẩn hệ điều hành.
import path from 'node:path';
// randomUUID: sinh tên file ngẫu nhiên không trùng, không đoán được.
import { randomUUID } from 'node:crypto';
// sharp: thư viện xử lý ảnh (xoay, thu nhỏ, đổi định dạng).
import sharp from 'sharp';
// Lớp lỗi chuẩn để báo ảnh hỏng (415) cho app.
import { AppError } from './app-error.js';
// isStorageKey: kiểm tra storage_key đúng dạng do server sinh (chống đường dẫn độc hại).
import { isStorageKey } from './media-url.js';

// Lưu ảnh trên ổ đĩa VPS: nén trước khi ghi, không giữ file gốc.
// rootDir: thư mục gốc chứa ảnh (UPLOAD_DIR trong .env); maxDimension: cạnh dài nhất tối đa; quality: chất lượng WebP.
export function createImageStorage({ rootDir, maxDimension = 1600, quality = 80 }) {
  // fileOf: đổi storage_key ("thư-mục/uuid.webp") thành đường dẫn file thật trên đĩa.
  const fileOf = (storageKey) => {
    // Key sai dạng (vd. chứa "../" để thoát khỏi thư mục upload) -> chặn ngay.
    if (!isStorageKey(storageKey)) throw new TypeError('Invalid storage key');
    // Ghép rootDir với từng đoạn của key.
    return path.join(rootDir, ...storageKey.split('/'));
  };

  // Trả về các hàm lưu / tạo ảnh nhỏ / xóa ảnh.
  return {
    // Xoay theo EXIF, thu nhỏ trong khung maxDimension (không phóng to), đổi sang WebP và bỏ metadata (GPS...).
    // square: cắt giữa ảnh thành hình vuông đúng cạnh này (dùng cho avatar).
    async saveImage(buffer, folder, { square } = {}) {
      // resize: cách thu nhỏ — avatar thì cắt vuông, ảnh thường thì thu vào khung, không phóng to ảnh nhỏ.
      const resize = square
        ? { width: square, height: square, fit: 'cover' }
        : { width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true };
      // output: kết quả sau xử lý (dữ liệu ảnh + thông tin kích thước).
      let output;
      // sharp ném lỗi nếu file không phải ảnh đọc được.
      try {
        // limitInputPixels: từ chối ảnh quá 40 triệu điểm ảnh (chống ảnh "bom" làm tràn bộ nhớ).
        output = await sharp(buffer, { limitInputPixels: 40_000_000 })
          // Xoay ảnh đúng chiều theo thông tin EXIF của điện thoại.
          .rotate()
          // Thu nhỏ / cắt theo cấu hình resize ở trên.
          .resize(resize)
          // Đổi sang WebP (nhẹ hơn JPEG/PNG), mặc định bỏ metadata như vị trí GPS.
          .webp({ quality })
          // Lấy kết quả ra bộ nhớ kèm thông tin (size, width, height).
          .toBuffer({ resolveWithObject: true });
      } catch {
        // Ảnh hỏng / không đọc được -> 415.
        throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'The image is corrupted or unreadable.');
      }
      // storageKey: tên lưu trong DB, dạng "<thư mục>/<uuid>.webp".
      const storageKey = `${folder}/${randomUUID()}.webp`;
      // file: đường dẫn thật trên đĩa.
      const file = fileOf(storageKey);
      // Tạo thư mục chứa nếu chưa có (recursive: tạo cả thư mục cha).
      await mkdir(path.dirname(file), { recursive: true });
      // Ghi file; flag 'wx' = báo lỗi nếu file đã tồn tại, không bao giờ ghi đè.
      await writeFile(file, output.data, { flag: 'wx' });
      // Trả thông tin để lưu vào DB.
      return {
        // Khóa lưu trữ (dùng để dựng URL xem ảnh).
        storage_key: storageKey,
        // Kiểu file luôn là WebP.
        mime_type: 'image/webp',
        // Dung lượng file sau nén (byte).
        file_size: output.info.size,
        // Chiều rộng ảnh sau xử lý.
        width: output.info.width,
        // Chiều cao ảnh sau xử lý.
        height: output.info.height,
      };
    },

    // Ảnh nhỏ JPEG để nhúng vào file Excel (Excel không hiển thị WebP); file mất thì trả null.
    async thumbnail(storageKey, size = 120) {
      // Đọc file có thể lỗi (file đã bị xóa).
      try {
        // buffer: nội dung ảnh WebP đọc từ đĩa.
        const buffer = await readFile(fileOf(storageKey));
        // Thu nhỏ trong khung size x size rồi đổi sang JPEG.
        return await sharp(buffer).resize({ width: size, height: size, fit: 'inside' }).jpeg({ quality: 75 }).toBuffer();
      } catch (error) {
        // ENOENT = không tìm thấy file -> trả null, file Excel vẫn xuất được.
        if (error.code === 'ENOENT') return null;
        // Lỗi khác -> ném tiếp cho nơi gọi.
        throw error;
      }
    },

    // File đã mất thì coi như xóa xong.
    async remove(storageKey) {
      // Xóa file có thể lỗi nếu file không còn.
      try {
        // Xóa file khỏi đĩa.
        await unlink(fileOf(storageKey));
      } catch (error) {
        // Chỉ ném lỗi nếu KHÔNG phải lỗi "không tìm thấy file".
        if (error.code !== 'ENOENT') throw error;
      }
    },
  };
}
