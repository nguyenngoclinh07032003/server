// ExcelJS: thư viện tạo và đọc file .xlsx (export/import danh mục dịch vụ kèm ảnh nhúng).
import ExcelJS from 'exceljs';
// AppError: ném lỗi 400/415 khi file Excel sai định dạng, thiếu cột hoặc quá giới hạn dòng.
import { AppError } from '../../shared/utils/app-error.js';

// Cột của file Excel dịch vụ; dòng 1 là tên cột (key), import tìm cột theo tên nên đổi thứ tự cột không sao.
//   image      : ảnh đại diện thu nhỏ khi export, import BỎ QUA (tránh nhân đôi ảnh khi export rồi import lại).
//   image_urls : link tất cả ảnh hiện có, chỉ để xem.
//   new_images : dán ảnh vào ô cột này ở dòng của dịch vụ -> import thêm vào gallery.
//   warranty_days : số ngày bảo hành; ô trống = không bảo hành. File không có cột này -> import giữ nguyên bảo hành cũ.
const COLUMNS = [
  { key: 'service_id', width: 12 },
  { key: 'category_id', width: 12 },
  { key: 'category_name', width: 24 },
  { key: 'service_name', width: 32 },
  { key: 'description', width: 40 },
  { key: 'base_price', width: 14 },
  { key: 'warranty_days', width: 14 },
  { key: 'is_active', width: 10 },
  { key: 'image', width: 18 },
  { key: 'image_urls', width: 50 },
  { key: 'new_images', width: 18 },
];
const SHEET_NAME = 'services';
const THUMBNAIL_PX = 90;

const MAX_IMPORT_ROWS = 500;

// Giá trị ô ExcelJS có thể là rich text, hyperlink hoặc công thức: lấy phần chữ/kết quả.
function cellValue(value) {
  if (value == null) return undefined;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join('');
    if ('result' in value) return cellValue(value.result);
    if ('text' in value) return cellValue(value.text);
    return undefined;
  }
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
}

// Nhận true/false, 1/0, có/không (không phân biệt hoa thường); giá trị khác giữ nguyên để Zod báo lỗi.
function toBoolean(value) {
  if (value === undefined || typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['true', '1', 'có', 'co', 'x'].includes(text)) return true;
  if (['false', '0', 'không', 'khong'].includes(text)) return false;
  return value;
}

// Số ngày bảo hành gõ dạng chữ ("60") -> số; giá trị khác giữ nguyên để Zod báo lỗi.
const toNumberIfNumeric = (value) => (typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value);

// ID trong Excel thường là số: đổi sang chuỗi để dùng chung schema ID của API.
const toIdText = (value) => (typeof value === 'number' ? String(value) : value);

// services: [{ ...service, category, images: [{ storage_key, is_primary }] }]
// thumbnail(storageKey, size) -> Buffer JPEG | null; imageUrl(storageKey) -> link đầy đủ của ảnh.
export async function buildServiceWorkbook(services, { thumbnail, imageUrl }) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(SHEET_NAME);
  sheet.columns = COLUMNS.map(({ key, width }) => ({ header: key, key, width }));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  const imageCol = COLUMNS.findIndex((c) => c.key === 'image');

  for (const service of services) {
    const row = sheet.addRow({
      service_id: Number(service.service_id),
      category_id: Number(service.category_id),
      category_name: service.category.category_name,
      service_name: service.service_name,
      description: service.description ?? '',
      base_price: Number(service.base_price),
      warranty_days: service.warranty_days ?? null,
      is_active: service.is_active,
      image_urls: service.images.map((image) => imageUrl(image.storage_key)).join('\n'),
    });
    row.getCell('base_price').numFmt = '#,##0.00';
    row.getCell('image_urls').alignment = { wrapText: true, vertical: 'top' };
    const primary = service.images.find((image) => image.is_primary) ?? service.images[0];
    const buffer = primary ? await thumbnail(primary.storage_key, THUMBNAIL_PX) : null;
    if (buffer) {
      row.height = THUMBNAIL_PX * 0.75 + 6;
      const imageId = workbook.addImage({ buffer, extension: 'jpeg' });
      sheet.addImage(imageId, { tl: { col: imageCol, row: row.number - 1 }, ext: { width: THUMBNAIL_PX, height: THUMBNAIL_PX }, editAs: 'oneCell' });
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

// Đọc file Excel import: trả về các dòng có dữ liệu, mỗi dòng kèm ảnh dán ở cột new_images.
// Chỉ đọc chữ/số/ảnh, không chạy công thức hay macro.
export async function readServiceWorkbook(buffer) {
  // File .xlsx là ZIP: kiểm tra chữ ký trước khi đưa cho thư viện đọc.
  if (!buffer || buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Only Excel .xlsx files are accepted.');
  }
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'The Excel file is corrupted or unreadable.');
  }
  const sheet = workbook.getWorksheet(SHEET_NAME) ?? workbook.worksheets[0];
  if (!sheet) throw new AppError(400, 'VALIDATION_ERROR', 'The Excel file has no sheets.');

  const headers = new Map();
  sheet.getRow(1).eachCell((cell, col) => {
    const key = String(cellValue(cell.value) ?? '').trim().toLowerCase();
    if (key) headers.set(key, col);
  });
  const missing = ['category_id', 'service_name', 'base_price'].filter((key) => !headers.has(key));
  if (missing.length > 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `The Excel file is missing columns: ${missing.join(', ')}.`);
  }

  // Ảnh trong cột new_images, gom theo số dòng Excel (ExcelJS đánh số dòng/cột của ảnh từ 0).
  const imagesByRow = new Map();
  const newImagesCol = headers.get('new_images');
  if (newImagesCol) {
    for (const placed of sheet.getImages()) {
      const { nativeRow, nativeCol } = placed.range.tl;
      if (nativeCol + 1 !== newImagesCol) continue;
      const image = workbook.getImage(Number(placed.imageId));
      if (!image?.buffer) continue;
      const rowNumber = nativeRow + 1;
      imagesByRow.set(rowNumber, [...(imagesByRow.get(rowNumber) ?? []), Buffer.from(image.buffer)]);
    }
  }

  const read = (row, key) => (headers.has(key) ? cellValue(row.getCell(headers.get(key)).value) : undefined);
  const rows = [];
  for (let number = 2; number <= sheet.rowCount; number += 1) {
    const row = sheet.getRow(number);
    const images = imagesByRow.get(number) ?? [];
    const values = {
      service_id: toIdText(read(row, 'service_id')),
      category_id: toIdText(read(row, 'category_id')),
      service_name: read(row, 'service_name'),
      description: read(row, 'description'),
      base_price: read(row, 'base_price'),
      is_active: toBoolean(read(row, 'is_active')),
    };
    const warrantyRaw = read(row, 'warranty_days');
    if (Object.values(values).every((value) => value === undefined) && images.length === 0 && warrantyRaw === undefined) continue;
    // Có cột warranty_days: ô trống = không bảo hành (null); không có cột thì không đụng tới.
    if (headers.has('warranty_days')) values.warranty_days = toNumberIfNumeric(warrantyRaw) ?? null;
    if (rows.length >= MAX_IMPORT_ROWS) {
      throw new AppError(400, 'VALIDATION_ERROR', `Each import can have at most ${MAX_IMPORT_ROWS} rows.`);
    }
    rows.push({ rowNumber: number, values, images });
  }
  if (rows.length === 0) throw new AppError(400, 'VALIDATION_ERROR', 'The Excel file has no data rows.');
  return rows;
}
