// zod: thư viện kiểm tra dữ liệu đầu vào theo khuôn mẫu khai báo sẵn.
import { z } from 'zod';

// positiveId: khuôn cho mã (id) gửi dạng chuỗi: bỏ khoảng trắng, phải là số dương tối đa 19 chữ số, không bắt đầu bằng 0.
const positiveId = z.string().trim().regex(/^[1-9]\d{0,18}$/, 'ID must be a positive integer.');

// Trường text đi kèm file trong multipart (luôn là chuỗi).
// Khách: gắn ảnh vào đơn của mình (request_id). Thợ: gắn ảnh vào việc của mình (job_id = assignment_id).
export const uploadFieldsSchema = z.object({
  // request_id: mã đơn (khách dùng); không bắt buộc ở mức khuôn, luật "chọn đúng một" kiểm tra ở refine bên dưới.
  request_id: positiveId.optional(),
  // job_id: mã việc của thợ (assignment_id).
  job_id: positiveId.optional(),
  // Chỉ dùng cho ảnh của thợ (gắn vào lần sửa): chk_attachment_evidence_owner trong DB.
  // Loại ảnh: trước sửa, sau sửa, ảnh hư hỏng, giấy tờ; giá trị khác bị từ chối.
  evidence_type: z.enum(['BEFORE_REPAIR', 'AFTER_REPAIR', 'PROBLEM_PHOTO', 'DOCUMENT'], {
    message: 'evidence_type must be BEFORE_REPAIR, AFTER_REPAIR, PROBLEM_PHOTO or DOCUMENT.',
  }).optional(),
  // description: ghi chú của ảnh, bỏ khoảng trắng thừa, tối đa 500 ký tự.
  description: z.string().trim().max(500, 'Description must be at most 500 characters.').optional(),
// .strict(): trường lạ bị từ chối; .refine(...): phải gửi ĐÚNG MỘT trong hai (request_id hoặc job_id), không được cả hai hay thiếu cả hai.
}).strict().refine((d) => Boolean(d.request_id) !== Boolean(d.job_id), {
  // Thông báo lỗi và gắn lỗi vào trường request_id.
  message: 'Send exactly one of request_id (customer) or job_id (technician).', path: ['request_id'],
});

// Khuôn mã ảnh trên URL (/uploads/:id).
export const attachmentIdParamSchema = z.object({ id: positiveId });

// Sửa ghi chú của ảnh (app: updateEvidenceNote). Chuỗi rỗng = xóa ghi chú.
export const updateAttachmentSchema = z.object({
  // description: chuỗi tối đa 500 ký tự hoặc null (null cũng là xóa ghi chú).
  description: z.string().trim().max(500, 'Description must be at most 500 characters.').nullable(),
}).strict();

// Nhận dạng ảnh theo byte đầu file (không tin đuôi file hay Content-Type do client gửi).
// Mỗi định dạng ảnh có "chữ ký" cố định ở đầu file; đổi tên virus.exe thành .jpg cũng không qua được.
export function detectImageMime(buffer) {
  // Không có dữ liệu hoặc ngắn hơn 12 byte thì không đủ để nhận dạng -> null (không phải ảnh hợp lệ).
  if (!buffer || buffer.length < 12) return null;
  // JPEG luôn bắt đầu bằng 3 byte FF D8 FF.
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  // PNG luôn bắt đầu bằng 8 byte cố định 89 50 4E 47 0D 0A 1A 0A.
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  // WebP: 4 byte đầu là chữ "RIFF" và byte thứ 8–11 là chữ "WEBP".
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  // Không khớp định dạng nào được phép -> null (service sẽ từ chối).
  return null;
}

// Tên file gốc chỉ để hiển thị: bỏ đường dẫn, ký tự điều khiển, ký tự HTML; tối đa 255 ký tự.
export function cleanFileName(name) {
  // base: chỉ giữ phần tên sau dấu / hoặc \ cuối cùng, rồi xóa ký tự điều khiển và ký tự < > " ' ` (chống chèn mã khi hiển thị).
  const base = String(name || '').split(/[\\/]/).pop()
    .replace(/[\u0000-\u001f\u007f-\u009f<>"'`]/g, '').trim();
  // Tên rỗng sau khi làm sạch thì dùng "image"; cắt tối đa 255 ký tự cho vừa cột DB.
  return (base || 'image').slice(0, 255);
}
