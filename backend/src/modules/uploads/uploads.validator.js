import { z } from 'zod';
import { ID_PATTERN } from '../../shared/utils/validation.js';

// positiveId: khuôn cho mã (id) gửi dạng chuỗi: bỏ khoảng trắng, phải là số dương tối đa 19 chữ số, không bắt đầu bằng 0.
const positiveId = z.string().trim().regex(ID_PATTERN, 'ID must be a positive integer.');

// Trường text đi kèm file trong multipart (luôn là chuỗi).
// Khách: gắn ảnh vào đơn của mình (request_id). Thợ: gắn ảnh vào việc của mình (job_id = assignment_id).
export const uploadFieldsSchema = z.object({
  request_id: positiveId.optional(),
  job_id: positiveId.optional(),
  // Chỉ dùng cho ảnh của thợ (gắn vào lần sửa): chk_attachment_evidence_owner trong DB.
  evidence_type: z.enum(['BEFORE_REPAIR', 'AFTER_REPAIR', 'PROBLEM_PHOTO', 'DOCUMENT'], {
    message: 'evidence_type must be BEFORE_REPAIR, AFTER_REPAIR, PROBLEM_PHOTO or DOCUMENT.',
  }).optional(),
  description: z.string().trim().max(500, 'Description must be at most 500 characters.').optional(),
// .strict(): trường lạ bị từ chối; .refine(...): phải gửi ĐÚNG MỘT trong hai (request_id hoặc job_id), không được cả hai hay thiếu cả hai.
}).strict().refine((d) => Boolean(d.request_id) !== Boolean(d.job_id), {
  message: 'Send exactly one of request_id (customer) or job_id (technician).', path: ['request_id'],
});

// Khuôn mã ảnh trên URL (/uploads/:id).
export const attachmentIdParamSchema = z.object({ id: positiveId });

// Sửa ghi chú của ảnh (app: updateEvidenceNote). Chuỗi rỗng = xóa ghi chú.
export const updateAttachmentSchema = z.object({
  description: z.string().trim().max(500, 'Description must be at most 500 characters.').nullable(),
}).strict();

// Nhận dạng ảnh theo byte đầu file (không tin đuôi file hay Content-Type do client gửi).
// Mỗi định dạng ảnh có "chữ ký" cố định ở đầu file; đổi tên virus.exe thành .jpg cũng không qua được.
export function detectImageMime(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// Tên file gốc chỉ để hiển thị: bỏ đường dẫn, ký tự điều khiển, ký tự HTML; tối đa 255 ký tự.
export function cleanFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop()
    .replace(/[\u0000-\u001f\u007f-\u009f<>"'`]/g, '').trim();
  return (base || 'image').slice(0, 255);
}
