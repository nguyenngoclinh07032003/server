import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { createCloudinaryStorage, toStorageReference } from '../../shared/utils/cloudinary.js';
import { env } from '../../config/env.js';
import { createUploadsRepository } from './uploads.repository.js';
import { uploadFieldsSchema, attachmentIdParamSchema, updateAttachmentSchema, detectImageMime, cleanFileName } from './uploads.validator.js';

const log = logger.child('Uploads');

// Số ảnh tối đa cho một đơn hoặc một lần sửa.
export const MAX_ATTACHMENTS_PER_OWNER = 20;

const safeId = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
const toIso = (d) => (d ? new Date(d).toISOString() : null);

function parseOrThrow(schema, input, message) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', message,
      parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message })));
  }
  return parsed.data;
}

export function createUploadsService({
  repository = createUploadsRepository,
  storage = createCloudinaryStorage({
    cloudName: env.CLOUDINARY_CLOUD_NAME, apiKey: env.CLOUDINARY_API_KEY, apiSecret: env.CLOUDINARY_API_SECRET,
  }),
  maxBytes = env.UPLOAD_MAX_BYTES,
} = {}) {
  // DTO trả ra app: không lộ storage_reference nội bộ, chỉ URL xem ảnh có chữ ký.
  const toDto = (row) => ({
    attachment_id: safeId(row.attachment_id),
    request_id: safeId(row.request_id),
    visit_id: safeId(row.visit_id),
    evidence_type: row.evidence_type ?? null,
    image_url: storage.deliveryUrl(row.storage_reference),
    original_file_name: row.original_file_name,
    mime_type: row.mime_type,
    file_size: row.file_size == null ? null : Number(row.file_size),
    description: row.description ?? null,
    uploaded_at: toIso(row.uploaded_at),
  });

  // Xác định đơn/lần sửa mà người dùng được phép gắn ảnh vào.
  async function resolveTarget(repo, account, data) {
    const role = account.role?.role_code;
    if (role === 'CUSTOMER') {
      if (!data.request_id) throw new AppError(400, 'VALIDATION_ERROR', 'Khách hàng gắn ảnh vào đơn bằng request_id.');
      if (data.evidence_type) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Ảnh khách gửi kèm đơn không dùng evidence_type.',
          [{ field: 'evidence_type', message: 'Chỉ ảnh của thợ tại lần sửa mới có loại trước/sau.' }]);
      }
      const request = await repo.findCustomerRequest(data.request_id, account.user_id);
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn hàng.');
      if (String(request.request_status).startsWith('CANCELLED')) {
        throw new AppError(409, 'REQUEST_CLOSED', 'Đơn đã hủy, không thể thêm ảnh.');
      }
      return { owner: { request_id: request.request_id }, folder: `hrmss/requests/${request.request_id}` };
    }
    if (role === 'TECHNICIAN') {
      if (!data.job_id) throw new AppError(400, 'VALIDATION_ERROR', 'Thợ gắn ảnh vào công việc bằng job_id.');
      const job = await repo.findTechnicianAssignment(data.job_id, account.user_id);
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy công việc.');
      if (job.assignment_status !== 'ACTIVE') {
        throw new AppError(409, 'JOB_NOT_ACTIVE', 'Chỉ thêm ảnh khi công việc đang được thực hiện.');
      }
      return {
        owner: { visit_id: job.visit_id, evidence_type: data.evidence_type ?? 'PROBLEM_PHOTO' },
        folder: `hrmss/visits/${job.visit_id}`,
      };
    }
    throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền tải ảnh.');
  }

  // Quyền xem: khách sở hữu đơn (trực tiếp hoặc qua lần sửa), hoặc thợ từng được phân công vào lần sửa.
  async function canView(repo, account, row) {
    const role = account.role?.role_code;
    const requestId = row.request_id ?? (row.visit_id ? (await repo.findVisitRequestId(row.visit_id))?.request_id : null);
    if (role === 'CUSTOMER') return Boolean(requestId && await repo.findCustomerRequest(requestId, account.user_id));
    if (role === 'TECHNICIAN') return Boolean(row.visit_id && await repo.technicianHasVisit(account.user_id, row.visit_id));
    return false;
  }

  // Chỉ người tải ảnh lên được sửa/xóa. Thợ: việc còn ACTIVE. Khách: đơn chưa hủy / chưa xong.
  // Không có quyền trả 404 như khi xem, để không lộ ảnh có tồn tại.
  async function findOwnEditable(repo, account, rawId) {
    const { id } = parseOrThrow(attachmentIdParamSchema, { id: String(rawId ?? '') }, 'Mã ảnh không hợp lệ.');
    const row = await repo.findAttachmentById(id);
    if (!row || String(row.uploaded_by) !== String(account.user_id)) {
      throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Không tìm thấy ảnh.');
    }
    const role = account.role?.role_code;
    if (role === 'TECHNICIAN') {
      if (!row.visit_id || !await repo.technicianActiveOnVisit(account.user_id, row.visit_id)) {
        throw new AppError(409, 'JOB_NOT_ACTIVE', 'Chỉ sửa ảnh khi công việc đang được thực hiện.');
      }
    } else if (role === 'CUSTOMER') {
      const request = row.request_id ? await repo.findCustomerRequest(row.request_id, account.user_id) : null;
      if (!request) throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Không tìm thấy ảnh.');
      if (String(request.request_status).startsWith('CANCELLED') || request.request_status === 'COMPLETED') {
        throw new AppError(409, 'REQUEST_CLOSED', 'Đơn đã đóng, không thể sửa ảnh.');
      }
    } else {
      throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền sửa ảnh.');
    }
    return { id, row };
  }

  return {
    async updateAttachment(account, rawId, input) {
      const data = parseOrThrow(updateAttachmentSchema, input ?? {}, 'Dữ liệu không hợp lệ.');
      const repo = repository();
      const { id, row } = await findOwnEditable(repo, account, rawId);
      const description = data.description ? sanitizeRichText(data.description) : null;
      await repo.updateDescription(id, description);
      log.operation('UPDATE', 'attachment', { action: 'description', attachmentId: id });
      return { attachment: toDto({ ...row, description }) };
    },

    // Xóa bản ghi ảnh. File trên Cloudinary (chế độ riêng tư) chưa xóa: cần thêm hàm destroy ở storage nếu muốn dọn.
    async deleteAttachment(account, rawId) {
      const repo = repository();
      const { id } = await findOwnEditable(repo, account, rawId);
      await repo.deleteAttachment(id);
      log.operation('DELETE', 'attachment', { attachmentId: id });
      return { attachment_id: safeId(id), deleted: true };
    },

    async upload(account, fields, file) {
      const data = parseOrThrow(uploadFieldsSchema, fields || {}, 'Dữ liệu tải ảnh không hợp lệ.');
      if (!file?.buffer?.length) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Chưa chọn ảnh.', [{ field: 'file', message: 'Gửi ảnh trong trường "file".' }]);
      }
      if (file.buffer.length > maxBytes) throw new AppError(413, 'FILE_TOO_LARGE', `Ảnh tối đa ${Math.round(maxBytes / 1048576)} MB.`);
      const mimeType = detectImageMime(file.buffer);
      if (!mimeType) {
        throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Chỉ nhận ảnh JPEG, PNG hoặc WebP.');
      }

      const repo = repository();
      const { owner, folder } = await resolveTarget(repo, account, data);
      const count = await repo.countAttachments({ requestId: owner.request_id, visitId: owner.visit_id });
      if (count >= MAX_ATTACHMENTS_PER_OWNER) {
        throw new AppError(409, 'ATTACHMENT_LIMIT', `Tối đa ${MAX_ATTACHMENTS_PER_OWNER} ảnh cho mỗi đơn hoặc lần sửa.`);
      }

      const stored = await storage.uploadImage({ buffer: file.buffer, mimeType, folder });
      const row = await repo.insertAttachment({
        request_id: owner.request_id ?? null,
        visit_id: owner.visit_id ?? null,
        evidence_type: owner.evidence_type ?? null,
        uploaded_by: account.user_id,
        original_file_name: cleanFileName(file.originalname),
        storage_reference: toStorageReference(stored),
        mime_type: mimeType,
        file_size: file.buffer.length,
        description: data.description ? sanitizeRichText(data.description) : null,
      });
      log.operation('CREATE', 'attachment', { attachmentId: row.attachment_id, serviceRequestId: owner.request_id, visitId: owner.visit_id, mimeType, bytes: file.buffer.length });
      return { attachment: toDto(row) };
    },

    async getAttachment(account, rawId) {
      const { id } = parseOrThrow(attachmentIdParamSchema, { id: String(rawId ?? '') }, 'Mã ảnh không hợp lệ.');
      const repo = repository();
      const row = await repo.findAttachmentById(id);
      // Không có quyền cũng trả 404 để không lộ việc ảnh có tồn tại.
      if (!row || !(await canView(repo, account, row))) throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Không tìm thấy ảnh.');
      return { attachment: toDto(row) };
    },

    // Danh sách ảnh theo đơn (khách) hoặc theo việc (thợ), cùng quy tắc quyền như khi tải lên.
    async listAttachments(account, query) {
      const data = parseOrThrow(uploadFieldsSchema, {
        ...(query?.request_id ? { request_id: String(query.request_id) } : {}),
        ...(query?.job_id ? { job_id: String(query.job_id) } : {}),
      }, 'Tham số không hợp lệ.');
      const repo = repository();
      const role = account.role?.role_code;
      let where;
      if (role === 'CUSTOMER' && data.request_id) {
        if (!await repo.findCustomerRequest(data.request_id, account.user_id)) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn hàng.');
        where = { requestId: data.request_id };
      } else if (role === 'TECHNICIAN' && data.job_id) {
        const job = await repo.findTechnicianAssignment(data.job_id, account.user_id);
        if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy công việc.');
        where = { visitId: job.visit_id };
      } else {
        throw new AppError(400, 'VALIDATION_ERROR', 'Khách dùng request_id, thợ dùng job_id.');
      }
      const rows = await repo.listAttachments(where);
      return { items: rows.map(toDto) };
    },
  };
}
