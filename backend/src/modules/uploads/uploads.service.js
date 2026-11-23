// Logger chung của backend để ghi nhật ký thao tác và cảnh báo.
import { logger } from '../../shared/utils/logger.js';
// AppError: lỗi có mã HTTP + mã lỗi rõ ràng để error-handler trả về cho app.
import { AppError } from '../../shared/utils/app-error.js';
// sanitizeRichText: làm sạch văn bản tự do (xóa <script>, <iframe>, javascript:...) để chống XSS.
import { sanitizeRichText } from '../../shared/utils/security.js';
// createCloudinaryStorage: làm việc với Cloudinary (tải lên, xóa, tạo link xem có chữ ký).
// toStorageReference / parseStorageReference: ghép / tách chuỗi "cloudinary:v<version>/<public_id>.<format>" lưu trong DB.
import { createCloudinaryStorage, toStorageReference, parseStorageReference } from '../../shared/utils/cloudinary.js';
// env: cấu hình đọc từ .env (khóa Cloudinary, dung lượng ảnh tối đa).
import { env } from '../../config/env.js';
// withTransaction: mở giao dịch DB, thành công thì COMMIT, lỗi thì ROLLBACK.
import { withTransaction } from '../../db/transaction.js';
// Tầng truy vấn bảng attachment và các bảng kiểm tra quyền sở hữu.
import { createUploadsRepository } from './uploads.repository.js';
// Các khuôn kiểm tra dữ liệu và hàm nhận dạng ảnh / làm sạch tên file.
import { uploadFieldsSchema, attachmentIdParamSchema, updateAttachmentSchema, detectImageMime, cleanFileName } from './uploads.validator.js';
// Hàm parse dùng chung: sai khuôn thì ném lỗi 400 VALIDATION_ERROR kèm danh sách trường lỗi.
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// Logger con có nhãn 'Uploads' để dễ lọc log.
const log = logger.child('Uploads');

// Số ảnh tối đa cho một đơn hoặc một lần sửa.
export const MAX_ATTACHMENTS_PER_OWNER = 20;

// safeId: đổi id sang số nếu an toàn trong JS, quá lớn thì giữ chuỗi để không sai số.
const safeId = (v) => (v == null ? null : (Number.isSafeInteger(Number(v)) ? Number(v) : String(v)));
// toIso: đổi ngày giờ sang chuỗi chuẩn ISO; không có thì null.
const toIso = (d) => (d ? new Date(d).toISOString() : null);

// Bọc hàm parse chung; trường lỗi mặc định ghi là 'body'.
const parseOrThrow = (schema, input, message) => sharedParse(schema, input, message, 'body');

// Tạo service ảnh đính kèm; các tham số có mặc định, test có thể truyền bản giả (không gọi Cloudinary thật).
export function createUploadsService({
  // Hàm mở transaction DB.
  transaction = withTransaction,
  // Hàm tạo repository.
  repository = createUploadsRepository,
  // storage: kết nối Cloudinary tạo từ khóa trong .env.
  storage = createCloudinaryStorage({
    // Tên cloud, khóa API và khóa bí mật (bí mật chỉ nằm ở server, không gửi xuống app).
    cloudName: env.CLOUDINARY_CLOUD_NAME, apiKey: env.CLOUDINARY_API_KEY, apiSecret: env.CLOUDINARY_API_SECRET,
  }),
  // Dung lượng ảnh tối đa (byte).
  maxBytes = env.UPLOAD_MAX_BYTES,
} = {}) {
  // DTO trả ra app: không lộ storage_reference nội bộ, chỉ URL xem ảnh có chữ ký.
  const toDto = (row) => ({
    // Mã ảnh.
    attachment_id: safeId(row.attachment_id),
    // Đơn mà ảnh gắn vào (ảnh của khách).
    request_id: safeId(row.request_id),
    // Lần sửa mà ảnh gắn vào (ảnh của thợ).
    visit_id: safeId(row.visit_id),
    // Loại ảnh của thợ (trước sửa / sau sửa...); ảnh khách thì null.
    evidence_type: row.evidence_type ?? null,
    // Bước thực hiện mà ảnh được gắn vào (PATCH /technician/jobs/:id/procedure/:stepId); null = chưa gắn.
    procedure_step_id: safeId(row.procedure_step_id),
    // Link xem ảnh có chữ ký do backend tạo (ảnh để chế độ riêng tư nên không có link công khai).
    image_url: storage.deliveryUrl(row.storage_reference),
    // Tên file gốc (đã làm sạch) để hiển thị.
    original_file_name: row.original_file_name,
    // Kiểu ảnh (image/jpeg, image/png, image/webp).
    mime_type: row.mime_type,
    // Dung lượng file (byte).
    file_size: row.file_size == null ? null : Number(row.file_size),
    // Ghi chú của ảnh.
    description: row.description ?? null,
    // Thời điểm tải lên.
    uploaded_at: toIso(row.uploaded_at),
  });

  // Chặn khi đơn / lần sửa đã đủ số ảnh tối đa.
  async function assertBelowLimit(repo, ownerKey) {
    // Đếm số ảnh hiện có; đạt hoặc vượt giới hạn thì báo lỗi.
    if (await repo.countAttachments(ownerKey) >= MAX_ATTACHMENTS_PER_OWNER) {
      // 409: xung đột với trạng thái hiện tại (đã đủ ảnh).
      throw new AppError(409, 'ATTACHMENT_LIMIT', `At most ${MAX_ATTACHMENTS_PER_OWNER} images per request or repair visit.`);
    }
  }

  // Xóa file trên Cloudinary; lỗi chỉ ghi log (không làm hỏng thao tác chính).
  async function destroyStored(publicId) {
    // Không có mã file thì không có gì để xóa.
    if (!publicId) return;
    // Thử xóa file.
    try {
      // Gọi Cloudinary xóa ảnh theo public_id.
      await storage.destroyImage(publicId);
    } catch (error) {
      // Xóa lỗi (mạng, Cloudinary...) thì chỉ ghi cảnh báo để người vận hành dọn sau.
      log.warn('Could not delete image from storage', { publicId, error: error.message });
    }
  }

  // Xác định đơn/lần sửa mà người dùng được phép gắn ảnh vào.
  // Trả về owner (gắn ảnh vào đâu) và folder (thư mục trên Cloudinary).
  async function resolveTarget(repo, account, data) {
    // role: vai trò của người đang gọi (CUSTOMER / TECHNICIAN...).
    const role = account.role?.role_code;
    // Nhánh khách hàng: ảnh gắn vào đơn.
    if (role === 'CUSTOMER') {
      // Khách bắt buộc gửi request_id.
      if (!data.request_id) throw new AppError(400, 'VALIDATION_ERROR', 'Customers attach images to a request using request_id.');
      // Ảnh của khách không có loại trước/sau sửa; gửi evidence_type là sai.
      if (data.evidence_type) {
        // Báo lỗi kèm tên trường sai để app hiển thị.
        throw new AppError(400, 'VALIDATION_ERROR', 'Customer images attached to a request do not use evidence_type.',
          [{ field: 'evidence_type', message: 'Only technician images from a repair visit have a before/after type.' }]);
      }
      // request: đơn phải đúng là của khách này (chống gắn ảnh vào đơn người khác).
      const request = await repo.findCustomerRequest(data.request_id, account.user_id);
      // Không có hoặc của người khác -> 404.
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
      // Đơn đã hủy (trạng thái bắt đầu bằng CANCELLED) thì không cho thêm ảnh.
      if (String(request.request_status).startsWith('CANCELLED')) {
        // 409: đơn đã đóng.
        throw new AppError(409, 'REQUEST_CLOSED', 'The request has been cancelled. Images cannot be added.');
      }
      // Ảnh gắn vào đơn, lưu trong thư mục riêng của đơn trên Cloudinary.
      return { owner: { request_id: request.request_id }, folder: `hrmss/requests/${request.request_id}` };
    }
    // Nhánh thợ: ảnh gắn vào lần sửa của việc.
    if (role === 'TECHNICIAN') {
      // Thợ bắt buộc gửi job_id.
      if (!data.job_id) throw new AppError(400, 'VALIDATION_ERROR', 'Technicians attach images to a job using job_id.');
      // job: việc phải đúng là của thợ này.
      const job = await repo.findTechnicianAssignment(data.job_id, account.user_id);
      // Không có hoặc của thợ khác -> 404.
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.');
      // Việc đã kết thúc / bị hủy thì không cho thêm ảnh.
      if (job.assignment_status !== 'ACTIVE') {
        // 409: việc không còn đang làm.
        throw new AppError(409, 'JOB_NOT_ACTIVE', 'Images can only be added while the job is in progress.');
      }
      // Trả nơi gắn ảnh.
      return {
        // Gắn vào lần sửa của việc; không gửi loại ảnh thì mặc định là ảnh hư hỏng (PROBLEM_PHOTO).
        owner: { visit_id: job.visit_id, evidence_type: data.evidence_type ?? 'PROBLEM_PHOTO' },
        // Thư mục riêng của lần sửa trên Cloudinary.
        folder: `hrmss/visits/${job.visit_id}`,
      };
    }
    // Vai trò khác (nhân viên văn phòng...) không được tải ảnh -> 403.
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to upload images.');
  }

  // Quyền xem: khách sở hữu đơn (trực tiếp hoặc qua lần sửa), hoặc thợ từng được phân công vào lần sửa.
  async function canView(repo, account, row) {
    // role: vai trò của người đang gọi.
    const role = account.role?.role_code;
    // requestId: đơn của ảnh; ảnh gắn vào lần sửa thì tra lần sửa đó thuộc đơn nào.
    const requestId = row.request_id ?? (row.visit_id ? (await repo.findVisitRequestId(row.visit_id))?.request_id : null);
    // Khách: chỉ xem được khi đơn đó là của mình.
    if (role === 'CUSTOMER') return Boolean(requestId && await repo.findCustomerRequest(requestId, account.user_id));
    // Thợ: kiểm tra theo lần sửa hoặc theo đơn.
    if (role === 'TECHNICIAN') {
      // Ảnh của lần sửa: thợ từng được phân công vào lần sửa đó thì xem được.
      if (row.visit_id) return repo.technicianHasVisit(account.user_id, row.visit_id);
      // Ảnh khách gắn vào đơn: cùng luật với GET /uploads?request_id (thợ đang làm / đã làm xong đơn).
      return Boolean(row.request_id && await repo.technicianOnRequest(account.user_id, row.request_id));
    }
    // Vai trò khác: không xem được (văn phòng đi đường asStaff riêng).
    return false;
  }

  // Chỉ người tải ảnh lên được sửa/xóa. Thợ: việc còn ACTIVE. Khách: đơn chưa hủy / chưa xong.
  // Không có quyền trả 404 như khi xem, để không lộ ảnh có tồn tại.
  async function findOwnEditable(repo, account, rawId) {
    // id: mã ảnh trên URL đã kiểm tra là số hợp lệ (sai -> 400).
    const { id } = parseOrThrow(attachmentIdParamSchema, { id: String(rawId ?? '') }, 'Invalid image ID.');
    // row: bản ghi ảnh.
    const row = await repo.findAttachmentById(id);
    // Không có ảnh, hoặc ảnh không phải do chính người này tải lên -> 404.
    if (!row || String(row.uploaded_by) !== String(account.user_id)) {
      // Báo "không tìm thấy" thay vì "cấm" để không lộ ảnh có tồn tại.
      throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Image not found.');
    }
    // role: vai trò của người đang gọi.
    const role = account.role?.role_code;
    // Thợ: chỉ sửa/xóa khi còn đang làm lần sửa đó.
    if (role === 'TECHNICIAN') {
      // Ảnh không gắn lần sửa hoặc việc đã kết thúc -> 409.
      if (!row.visit_id || !await repo.technicianActiveOnVisit(account.user_id, row.visit_id)) {
        // Báo việc không còn đang làm.
        throw new AppError(409, 'JOB_NOT_ACTIVE', 'Images can only be edited while the job is in progress.');
      }
    // Khách: chỉ sửa/xóa khi đơn còn mở.
    } else if (role === 'CUSTOMER') {
      // request: đơn của ảnh, phải đúng của khách này.
      const request = row.request_id ? await repo.findCustomerRequest(row.request_id, account.user_id) : null;
      // Không tìm thấy đơn của khách -> 404.
      if (!request) throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Image not found.');
      // Đơn đã hủy hoặc đã hoàn thành thì khóa ảnh (giữ làm bằng chứng).
      if (String(request.request_status).startsWith('CANCELLED') || request.request_status === 'COMPLETED') {
        // 409: đơn đã đóng.
        throw new AppError(409, 'REQUEST_CLOSED', 'The request is closed; images can no longer be edited.');
      }
    // Vai trò khác không được sửa/xóa ảnh.
    } else {
      // 403: không có quyền.
      throw new AppError(403, 'FORBIDDEN', 'You are not allowed to edit this image.');
    }
    // Trả mã ảnh đã kiểm tra và bản ghi ảnh.
    return { id, row };
  }

  // Trả về các hàm nghiệp vụ để routes gọi.
  return {
    // Sửa ghi chú của ảnh (PATCH /uploads/:id).
    async updateAttachment(account, rawId, input) {
      // data: body đã kiểm tra (chỉ có description).
      const data = parseOrThrow(updateAttachmentSchema, input ?? {}, 'Invalid data.');
      // repo: repository đọc/ghi thường.
      const repo = repository();
      // id, row: ảnh của chính người gọi và được phép sửa.
      const { id, row } = await findOwnEditable(repo, account, rawId);
      // description: ghi chú đã làm sạch; chuỗi rỗng hoặc null thì xóa ghi chú (null).
      const description = data.description ? sanitizeRichText(data.description) : null;
      // Lưu ghi chú mới.
      await repo.updateDescription(id, description);
      // Ghi nhật ký thao tác.
      log.operation('UPDATE', 'attachment', { action: 'description', attachmentId: id });
      // Trả ảnh với ghi chú mới.
      return { attachment: toDto({ ...row, description }) };
    },

    // Xóa bản ghi ảnh rồi xóa file trên Cloudinary (lỗi xóa file chỉ ghi log, bản ghi đã xóa).
    async deleteAttachment(account, rawId) {
      // repo: repository đọc/ghi thường.
      const repo = repository();
      // id, row: ảnh của chính người gọi và được phép xóa.
      const { id, row } = await findOwnEditable(repo, account, rawId);
      // Xóa bản ghi trong DB trước.
      await repo.deleteAttachment(id);
      // Ghi nhật ký thao tác xóa.
      log.operation('DELETE', 'attachment', { attachmentId: id });
      // Tách public_id từ storage_reference rồi xóa file trên Cloudinary.
      await destroyStored(parseStorageReference(row.storage_reference)?.publicId);
      // Báo app đã xóa.
      return { attachment_id: safeId(id), deleted: true };
    },

    // Tải một ảnh lên (POST /uploads); fields = các trường chữ, file = ảnh multer đọc được.
    async upload(account, fields, file) {
      // data: các trường chữ đã kiểm tra (request_id/job_id, evidence_type, description).
      const data = parseOrThrow(uploadFieldsSchema, fields || {}, 'Invalid image upload data.');
      // Không có file hoặc file rỗng -> 400.
      if (!file?.buffer?.length) {
        // Báo lỗi gắn vào trường "file".
        throw new AppError(400, 'VALIDATION_ERROR', 'No image selected.', [{ field: 'file', message: 'Send the image in the "file" field.' }]);
      }
      // Kiểm tra lại dung lượng (phòng khi service được gọi không qua multer) -> 413.
      if (file.buffer.length > maxBytes) throw new AppError(413, 'FILE_TOO_LARGE', `Images must be at most ${Math.round(maxBytes / 1048576)} MB.`);
      // mimeType: kiểu ảnh thật nhận dạng từ byte đầu file (không tin đuôi file app gửi).
      const mimeType = detectImageMime(file.buffer);
      // Không phải JPEG/PNG/WebP -> 415.
      if (!mimeType) {
        // Báo chỉ nhận 3 định dạng ảnh.
        throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Only JPEG, PNG or WebP images are accepted.');
      }

      // owner: gắn ảnh vào đơn hay lần sửa; folder: thư mục trên Cloudinary (đã kiểm tra quyền sở hữu).
      const { owner, folder } = await resolveTarget(repository(), account, data);
      // ownerKey: khóa dùng để đếm và khóa (theo đơn hoặc theo lần sửa).
      const ownerKey = { requestId: owner.request_id, visitId: owner.visit_id };
      // Đếm trước để báo lỗi sớm, không đẩy file lên Cloudinary khi đã đủ ảnh.
      await assertBelowLimit(repository(), ownerKey);

      // Tải lên Cloudinary NGOÀI transaction (không giữ khóa DB khi chờ mạng); khóa theo đơn / lượt sửa rồi đếm lại và ghi DB.
      // stored: kết quả Cloudinary trả về (public_id, version, format...).
      const stored = await storage.uploadImage({ buffer: file.buffer, mimeType, folder });
      // row: bản ghi ảnh sẽ được tạo trong DB.
      let row;
      // Bọc try để nếu ghi DB lỗi thì dọn file vừa tải lên.
      try {
        // Ghi DB trong một transaction.
        row = await transaction(async (client) => {
          // repo: repository chạy trong transaction này.
          const repo = repository(client);
          // Khóa theo đơn / lần sửa để hai lần tải song song phải xếp hàng.
          await repo.lockOwner(ownerKey);
          // Đếm lại sau khi khóa (lần đếm đầu có thể đã cũ).
          await assertBelowLimit(repo, ownerKey);
          // Tạo bản ghi ảnh.
          return repo.insertAttachment({
            // Đơn (ảnh khách) hoặc null.
            request_id: owner.request_id ?? null,
            // Lần sửa (ảnh thợ) hoặc null.
            visit_id: owner.visit_id ?? null,
            // Loại ảnh của thợ hoặc null.
            evidence_type: owner.evidence_type ?? null,
            // Người tải lên = tài khoản đang đăng nhập (dùng để kiểm tra quyền sửa/xóa sau này).
            uploaded_by: account.user_id,
            // Tên file gốc đã làm sạch.
            original_file_name: cleanFileName(file.originalname),
            // Chuỗi tham chiếu tới file trên Cloudinary (nội bộ, không trả cho app).
            storage_reference: toStorageReference(stored),
            // Kiểu ảnh thật đã nhận dạng.
            mime_type: mimeType,
            // Dung lượng thật của file.
            file_size: file.buffer.length,
            // Ghi chú đã làm sạch (nếu có).
            description: data.description ? sanitizeRichText(data.description) : null,
          });
        });
      } catch (error) {
        // File đã lên Cloudinary nhưng không có bản ghi DB tham chiếu -> xóa để không bỏ rác.
        await destroyStored(stored.public_id);
        // Ném lại lỗi gốc để app nhận đúng lý do.
        throw error;
      }
      // Ghi nhật ký tạo ảnh (mã ảnh, đơn, lần sửa, kiểu, dung lượng).
      log.operation('CREATE', 'attachment', { attachmentId: row.attachment_id, serviceRequestId: owner.request_id, visitId: owner.visit_id, mimeType, bytes: file.buffer.length });
      // Trả ảnh vừa tạo (có link xem).
      return { attachment: toDto(row) };
    },

    // asStaff: văn phòng (request.manage) xem mọi ảnh để đối soát.
    async getAttachment(account, rawId, { asStaff = false } = {}) {
      // id: mã ảnh trên URL đã kiểm tra.
      const { id } = parseOrThrow(attachmentIdParamSchema, { id: String(rawId ?? '') }, 'Invalid image ID.');
      // repo: repository đọc thường.
      const repo = repository();
      // row: bản ghi ảnh.
      const row = await repo.findAttachmentById(id);
      // Không có quyền cũng trả 404 để không lộ việc ảnh có tồn tại.
      if (!row || !(asStaff || await canView(repo, account, row))) throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Image not found.');
      // Trả ảnh (có link xem có chữ ký).
      return { attachment: toDto(row) };
    },

    // Danh sách ảnh theo đơn (khách) hoặc theo việc (thợ), cùng quy tắc quyền như khi tải lên.
    async listAttachments(account, query) {
      // data: query đã kiểm tra bằng cùng khuôn với lúc tải lên (phải có đúng một trong request_id / job_id).
      const data = parseOrThrow(uploadFieldsSchema, {
        // Chỉ lấy request_id nếu có (đổi về chuỗi vì khuôn nhận chuỗi).
        ...(query?.request_id ? { request_id: String(query.request_id) } : {}),
        // Chỉ lấy job_id nếu có.
        ...(query?.job_id ? { job_id: String(query.job_id) } : {}),
      }, 'Invalid parameters.');
      // repo: repository đọc thường.
      const repo = repository();
      // role: vai trò của người đang gọi.
      const role = account.role?.role_code;
      // where: điều kiện lấy ảnh, gán ở một trong các nhánh bên dưới.
      let where;
      // Khách xem ảnh của đơn mình.
      if (role === 'CUSTOMER' && data.request_id) {
        // Đơn không phải của khách -> 404.
        if (!await repo.findCustomerRequest(data.request_id, account.user_id)) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
        // Lấy mọi ảnh của đơn (ảnh khách + ảnh thợ các lần sửa).
        where = { requestId: data.request_id };
      // Thợ xem ảnh của việc mình.
      } else if (role === 'TECHNICIAN' && data.job_id) {
        // job: việc phải đúng của thợ này.
        const job = await repo.findTechnicianAssignment(data.job_id, account.user_id);
        // Không có -> 404.
        if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.');
        // Lấy ảnh của lần sửa thuộc việc.
        where = { visitId: job.visit_id };
      // Thợ xem ảnh khách gửi lúc đặt đơn.
      } else if (role === 'TECHNICIAN' && data.request_id) {
        // App thợ: ảnh khách gửi lúc đặt đơn (hiện trạng / triệu chứng ban đầu) để chẩn đoán.
        // Chỉ thợ đang làm / đã làm xong đơn này; chỉ trả ảnh của khách (ảnh của thợ lấy bằng job_id).
        if (!await repo.technicianOnRequest(account.user_id, data.request_id)) {
          // Thợ không liên quan tới đơn -> 404.
          throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
        }
        // Chỉ ảnh khách gắn thẳng vào đơn.
        where = { requestId: data.request_id, customerOnly: true };
      // Kết hợp vai trò / tham số không hợp lệ.
      } else {
        // 400: hướng dẫn khách dùng request_id, thợ dùng job_id (hoặc request_id cho ảnh khách).
        throw new AppError(400, 'VALIDATION_ERROR', 'Customers use request_id; technicians use job_id (or request_id for the customer photos of their job).');
      }
      // rows: ảnh lấy theo điều kiện where.
      const rows = await repo.listAttachments(where);
      // Trả danh sách ảnh dạng app (mỗi ảnh có link xem có chữ ký).
      return { items: rows.map(toDto) };
    },
  };
}
