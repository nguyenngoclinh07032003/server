import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { AppError } from './app-error.js';
import { isStorageKey } from './media-url.js';

// Lưu ảnh trên ổ đĩa VPS: nén trước khi ghi, không giữ file gốc.
// rootDir: thư mục gốc chứa ảnh (UPLOAD_DIR trong .env); maxDimension: cạnh dài nhất tối đa; quality: chất lượng WebP.
export function createImageStorage({ rootDir, maxDimension = 1600, quality = 80 }) {
  // storage_key -> đường dẫn file trong rootDir; key sai định dạng thì ném TypeError (chặn thoát thư mục).
  const fileOf = (storageKey) => {
    if (!isStorageKey(storageKey)) throw new TypeError('Invalid storage key');
    return path.join(rootDir, ...storageKey.split('/'));
  };

  return {
    // Xoay theo EXIF, thu nhỏ trong khung maxDimension (không phóng to), đổi sang WebP và bỏ metadata (GPS...).
    // square: cắt giữa ảnh thành hình vuông đúng cạnh này (dùng cho avatar).
    async saveImage(buffer, folder, { square } = {}) {
      const resize = square
        ? { width: square, height: square, fit: 'cover' }
        : { width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true };
      let output;
      try {
        output = await sharp(buffer, { limitInputPixels: 40_000_000 })
          .rotate()
          .resize(resize)
          .webp({ quality })
          .toBuffer({ resolveWithObject: true });
      } catch {
        throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'The image is corrupted or unreadable.');
      }
      const storageKey = `${folder}/${randomUUID()}.webp`;
      const file = fileOf(storageKey);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, output.data, { flag: 'wx' });
      return {
        storage_key: storageKey,
        mime_type: 'image/webp',
        file_size: output.info.size,
        width: output.info.width,
        height: output.info.height,
      };
    },

    // Ảnh nhỏ JPEG để nhúng vào file Excel (Excel không hiển thị WebP); file mất thì trả null.
    async thumbnail(storageKey, size = 120) {
      try {
        const buffer = await readFile(fileOf(storageKey));
        return await sharp(buffer).resize({ width: size, height: size, fit: 'inside' }).jpeg({ quality: 75 }).toBuffer();
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },

    // File đã mất thì coi như xóa xong.
    async remove(storageKey) {
      try {
        await unlink(fileOf(storageKey));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    },
  };
}
