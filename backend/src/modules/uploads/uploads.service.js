import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { createCloudinaryStorage, toStorageReference, parseStorageReference } from '../../shared/utils/cloudinary.js';
import { env } from '../../config/env.js';
import { withTransaction } from '../../db/transaction.js';
import { createUploadsRepository } from './uploads.repository.js';
import { uploadFieldsSchema, attachmentIdParamSchema, updateAttachmentSchema, detectImageMime, cleanFileName } from './uploads.validator.js';
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';
import { isoOrNull, toId } from '../../shared/utils/format.js';

// Logger con có nhãn 'Uploads' để dễ lọc log.
const log = logger.child('Uploads');

// Số ảnh tối đa cho một đơn hoặc một lần sửa.
export const MAX_ATTACHMENTS_PER_OWNER = 20;


// Parse Zod, lỗi trả 400 với vị trí 'body'.
const parseOrThrow = (schema, input, message) => sharedParse(schema, input, message, 'body');

// Tạo service ảnh đính kèm; các tham số có mặc định, test có thể truyền bản giả (không gọi Cloudinary thật).
export function createUploadsService({
  transaction = withTransaction,
  repository = createUploadsRepository,
  storage = createCloudinaryStorage({
    cloudName: env.CLOUDINARY_CLOUD_NAME, apiKey: env.CLOUDINARY_API_KEY, apiSecret: env.CLOUDINARY_API_SECRET,
  }),
  maxBytes = env.UPLOAD_MAX_BYTES,
} = {}) {
  // DTO trả ra app: không lộ storage_reference nội bộ, chỉ URL xem ảnh có chữ ký.
  const toDto = (row) => ({
    attachment_id: toId(row.attachment_id),
    request_id: toId(row.request_id),
    visit_id: toId(row.visit_id),
    evidence_type: row.evidence_type ?? null,
    // Bước thực hiện mà ảnh được gắn vào (PATCH /technician/jobs/:id/procedure/:stepId); null = chưa gắn.
    procedure_step_id: toId(row.procedure_step_id),
    image_url: storage.deliveryUrl(row.storage_reference),
    original_file_name: row.original_file_name,
    mime_type: row.mime_type,
    file_size: row.file_size == null ? null : Number(row.file_size),
    description: row.description ?? null,
    uploaded_at: isoOrNull(row.uploaded_at),
  });

  // Báo 409 nếu đơn / lần sửa đã đủ MAX_ATTACHMENTS_PER_OWNER ảnh.
  async function assertBelowLimit(repo, ownerKey) {
    if (await repo.countAttachments(ownerKey) >= MAX_ATTACHMENTS_PER_OWNER) {
      throw new AppError(409, 'ATTACHMENT_LIMIT', `Mỗi đơn hoặc lượt sửa chỉ được tối đa ${MAX_ATTACHMENTS_PER_OWNER} ảnh.`);
    }
  }

  // Xóa file trên Cloudinary; lỗi chỉ ghi log (không làm hỏng thao tác chính).
  async function destroyStored(publicId) {
    if (!publicId) return;
    try {
      await storage.destroyImage(publicId);
    } catch (error) {
      log.warn('Could not delete image from storage', { publicId, error: error.message });
    }
  }

  // Xác định đơn/lần sửa mà người dùng được phép gắn ảnh vào.
  async function resolveTarget(repo, account, data) {
    const role = account.role?.role_code;
    if (role === 'CUSTOMER') {
      if (!data.request_id) throw new AppError(400, 'VALIDATION_ERROR', 'Khách hàng đính kèm ảnh vào đơn bằng request_id.');
      if (data.evidence_type) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Ảnh khách hàng đính kèm vào đơn không dùng evidence_type.',
          [{ field: 'evidence_type', message: 'Chỉ ảnh của thợ trong lượt sửa mới có loại trước/sau sửa.' }]);
      }
      const request = await repo.findCustomerRequest(data.request_id, account.user_id);
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn.');
      if (String(request.request_status).startsWith('CANCELLED')) {
        throw new AppError(409, 'REQUEST_CLOSED', 'Đơn đã bị hủy, không thể thêm ảnh.');
      }
      return { owner: { request_id: request.request_id }, folder: `hrmss/requests/${request.request_id}` };
    }
    if (role === 'TECHNICIAN') {
      if (!data.job_id) throw new AppError(400, 'VALIDATION_ERROR', 'Thợ đính kèm ảnh vào việc bằng job_id.');
      const job = await repo.findTechnicianAssignment(data.job_id, account.user_id);
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy việc.');
      if (job.assignment_status !== 'ACTIVE') {
        throw new AppError(409, 'JOB_NOT_ACTIVE', 'Chỉ có thể thêm ảnh khi việc đang thực hiện.');
      }
      return {
        owner: { visit_id: job.visit_id, evidence_type: data.evidence_type ?? 'PROBLEM_PHOTO' },
        folder: `hrmss/visits/${job.visit_id}`,
      };
    }
    throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền tải ảnh lên.');
  }

  // Quyền xem: khách sở hữu đơn (trực tiếp hoặc qua lần sửa), hoặc thợ từng được phân công vào lần sửa.
  async function canView(repo, account, row) {
    const role = account.role?.role_code;
    const requestId = row.request_id ?? (row.visit_id ? (await repo.findVisitRequestId(row.visit_id))?.request_id : null);
    if (role === 'CUSTOMER') return Boolean(requestId && await repo.findCustomerRequest(requestId, account.user_id));
    if (role === 'TECHNICIAN') {
      if (row.visit_id) return repo.technicianHasVisit(account.user_id, row.visit_id);
      // Ảnh khách gắn vào đơn: cùng luật với GET /uploads?request_id (thợ đang làm / đã làm xong đơn).
      return Boolean(row.request_id && await repo.technicianOnRequest(account.user_id, row.request_id));
    }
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
        throw new AppError(409, 'JOB_NOT_ACTIVE', 'Chỉ có thể sửa ảnh khi việc đang thực hiện.');
      }
    } else if (role === 'CUSTOMER') {
      const request = row.request_id ? await repo.findCustomerRequest(row.request_id, account.user_id) : null;
      if (!request) throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Không tìm thấy ảnh.');
      if (String(request.request_status).startsWith('CANCELLED') || request.request_status === 'COMPLETED') {
        throw new AppError(409, 'REQUEST_CLOSED', 'Đơn đã đóng, không thể sửa ảnh nữa.');
      }
    } else {
      throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền sửa ảnh này.');
    }
    return { id, row };
  }

  return {
    // Sửa ghi chú ảnh (chỉ người tải lên); ghi chú rỗng thành null.
    async updateAttachment(account, rawId, input) {
      const data = parseOrThrow(updateAttachmentSchema, input ?? {}, 'Dữ liệu không hợp lệ.');
      const repo = repository();
      const { id, row } = await findOwnEditable(repo, account, rawId);
      const description = data.description ? sanitizeRichText(data.description) : null;
      await repo.updateDescription(id, description);
      log.operation('UPDATE', 'attachment', { action: 'description', attachmentId: id });
      return { attachment: toDto({ ...row, description }) };
    },

    // Xóa bản ghi ảnh rồi xóa file trên Cloudinary (lỗi xóa file chỉ ghi log, bản ghi đã xóa).
    async deleteAttachment(account, rawId) {
      const repo = repository();
      const { id, row } = await findOwnEditable(repo, account, rawId);
      await repo.deleteAttachment(id);
      log.operation('DELETE', 'attachment', { attachmentId: id });
      await destroyStored(parseStorageReference(row.storage_reference)?.publicId);
      return { attachment_id: toId(id), deleted: true };
    },

    // Tải 1 ảnh: kiểm tra file + quyền gắn, đẩy lên Cloudinary rồi ghi bản ghi attachment.
    // Lưu ý: ghi DB lỗi thì xóa file vừa tải để không để rác trên Cloudinary.
    async upload(account, fields, file) {
      const data = parseOrThrow(uploadFieldsSchema, fields || {}, 'Dữ liệu tải ảnh không hợp lệ.');
      if (!file?.buffer?.length) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Chưa chọn ảnh.', [{ field: 'file', message: 'Vui lòng gửi ảnh trong trường "file".' }]);
      }
      if (file.buffer.length > maxBytes) throw new AppError(413, 'FILE_TOO_LARGE', `Ảnh tối đa ${Math.round(maxBytes / 1048576)} MB.`);
      const mimeType = detectImageMime(file.buffer);
      if (!mimeType) {
        throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Chỉ chấp nhận ảnh JPEG, PNG hoặc WebP.');
      }

      const { owner, folder } = await resolveTarget(repository(), account, data);
      const ownerKey = { requestId: owner.request_id, visitId: owner.visit_id };
      // Đếm trước để báo lỗi sớm, không đẩy file lên Cloudinary khi đã đủ ảnh.
      await assertBelowLimit(repository(), ownerKey);

      // Tải lên Cloudinary NGOÀI transaction (không giữ khóa DB khi chờ mạng); khóa theo đơn / lượt sửa rồi đếm lại và ghi DB.
      const stored = await storage.uploadImage({ buffer: file.buffer, mimeType, folder });
      let row;
      try {
        row = await transaction(async (client) => {
          const repo = repository(client);
          await repo.lockOwner(ownerKey);
          await assertBelowLimit(repo, ownerKey);
          return repo.insertAttachment({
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
        });
      } catch (error) {
        // File đã lên Cloudinary nhưng không có bản ghi DB tham chiếu -> xóa để không bỏ rác.
        await destroyStored(stored.public_id);
        throw error;
      }
      log.operation('CREATE', 'attachment', { attachmentId: row.attachment_id, serviceRequestId: owner.request_id, visitId: owner.visit_id, mimeType, bytes: file.buffer.length });
      return { attachment: toDto(row) };
    },

    // asStaff: văn phòng (request.manage) xem mọi ảnh để đối soát.
    async getAttachment(account, rawId, { asStaff = false } = {}) {
      const { id } = parseOrThrow(attachmentIdParamSchema, { id: String(rawId ?? '') }, 'Mã ảnh không hợp lệ.');
      const repo = repository();
      const row = await repo.findAttachmentById(id);
      // Không có quyền cũng trả 404 để không lộ việc ảnh có tồn tại.
      if (!row || !(asStaff || await canView(repo, account, row))) throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Không tìm thấy ảnh.');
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
        if (!await repo.findCustomerRequest(data.request_id, account.user_id)) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn.');
        where = { requestId: data.request_id };
      } else if (role === 'TECHNICIAN' && data.job_id) {
        const job = await repo.findTechnicianAssignment(data.job_id, account.user_id);
        if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy việc.');
        where = { visitId: job.visit_id };
      } else if (role === 'TECHNICIAN' && data.request_id) {
        // App thợ: ảnh khách gửi lúc đặt đơn (hiện trạng / triệu chứng ban đầu) để chẩn đoán.
        // Chỉ thợ đang làm / đã làm xong đơn này; chỉ trả ảnh của khách (ảnh của thợ lấy bằng job_id).
        if (!await repo.technicianOnRequest(account.user_id, data.request_id)) {
          throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn.');
        }
        where = { requestId: data.request_id, customerOnly: true };
      } else {
        throw new AppError(400, 'VALIDATION_ERROR', 'Khách hàng dùng request_id; thợ dùng job_id (hoặc request_id để xem ảnh khách hàng gửi cho việc của mình).');
      }
      const rows = await repo.listAttachments(where);
      return { items: rows.map(toDto) };
    },
  };
}
