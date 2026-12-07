import { Op } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createBaseRepository } from '../../db/base.repository.js';

// Các cột của bảng attachment được đọc ra / trả về.
const ATTACHMENT_FIELDS = [
  'attachment_id', 'request_id', 'visit_id', 'uploaded_by', 'evidence_type', 'original_file_name',
  'storage_reference', 'mime_type', 'file_size', 'description', 'uploaded_at', 'procedure_step_id',
];
const CLOUDINARY_REFERENCE = { [Op.like]: 'cloudinary:%' };

// Truy vấn bảng attachment và các bảng dùng để kiểm tra quyền sở hữu (đơn của khách, việc của thợ).
// context: transaction (khi ghi ảnh) hoặc để trống khi chỉ đọc.
export function createUploadsRepository(context) {
  const { models, options } = ormContext(context);
  const {
    attachment: Attachment,
    service_request: ServiceRequest,
    customer: Customer,
    repair_visit: RepairVisit,
    technician_assignment: Assignment,
  } = models;
  // Cột ghi được = đúng các cột uploads.service truyền khi tải ảnh (+ description khi sửa ghi chú).
  const attachments = createBaseRepository(context, {
    model: 'attachment', idColumn: 'attachment_id', attributes: ATTACHMENT_FIELDS,
    writable: ['request_id', 'visit_id', 'evidence_type', 'uploaded_by', 'original_file_name', 'storage_reference',
      'mime_type', 'file_size', 'description'],
  });

  return {
    // Đơn thuộc khách có user_id này; null nếu không có hoặc của người khác.
    findCustomerRequest(requestId, userId) {
      return ServiceRequest.findOne({
        ...options,
        attributes: ['request_id', 'request_status'],
        where: { request_id: requestId },
        include: [{ model: Customer, as: 'customer', attributes: [], where: { user_id: userId }, required: true }],
        raw: true,
      });
    },

    // Việc (assignment) của đúng thợ này, kèm visit_id.
    findTechnicianAssignment(assignmentId, technicianId) {
      return Assignment.findOne({
        ...options,
        attributes: ['assignment_id', 'visit_id', 'assignment_status'],
        where: { assignment_id: assignmentId, technician_id: technicianId },
        raw: true,
      });
    },

    // Lấy request_id của một lần sửa (visit); null nếu không có.
    findVisitRequestId(visitId) {
      return RepairVisit.findOne({ ...options, attributes: ['visit_id', 'request_id'], where: { visit_id: visitId }, raw: true });
    },

    // Thợ từng được phân công vào lần sửa này (kể cả đã kết thúc) thì được xem ảnh.
    async technicianHasVisit(technicianId, visitId) {
      const row = await Assignment.findOne({
        ...options, attributes: ['assignment_id'], where: { technician_id: technicianId, visit_id: visitId }, raw: true,
      });
      return Boolean(row);
    },

    // Thợ đang làm (ACTIVE) hoặc đã làm xong (ENDED) một lượt đến của đơn; phân công đã hủy / trả việc không tính.
    async technicianOnRequest(technicianId, requestId) {
      const row = await Assignment.findOne({
        ...options,
        attributes: ['assignment_id'],
        where: { technician_id: technicianId, assignment_status: { [Op.in]: ['ACTIVE', 'ENDED'] } },
        include: [{ model: RepairVisit, as: 'visit', attributes: [], required: true, where: { request_id: requestId } }],
        raw: true,
      });
      return Boolean(row);
    },

    // Thợ còn đang làm (ACTIVE) lần sửa này thì mới được sửa/xóa ảnh của mình.
    async technicianActiveOnVisit(technicianId, visitId) {
      const row = await Assignment.findOne({
        ...options, attributes: ['assignment_id'],
        where: { technician_id: technicianId, visit_id: visitId, assignment_status: 'ACTIVE' }, raw: true,
      });
      return Boolean(row);
    },

    // Cập nhật ghi chú của ảnh.
    async updateDescription(attachmentId, description) {
      await attachments.update(attachmentId, { description }, { reread: false });
    },

    // Xóa bản ghi ảnh trong DB. Service dọn file lưu trữ sau.
    async deleteAttachment(attachmentId) {
      await attachments.deleteById(attachmentId);
    },

    // Khóa theo đơn / lượt sửa (advisory lock, nhả khi transaction kết thúc): tải ảnh song song vẫn đếm đúng giới hạn.
    async lockOwner({ requestId, visitId }) {
      if (!options.transaction) throw new TypeError('Transaction required for advisory lock');
      await Attachment.sequelize.query('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))', {
        ...options, replacements: { key: requestId ? `hrmss:attachments:request:${requestId}` : `hrmss:attachments:visit:${visitId}` },
      });
    },

    // Đếm số ảnh gắn thẳng vào đơn (requestId) hoặc vào lần sửa (visitId).
    countAttachments({ requestId, visitId }) {
      return attachments.count(requestId ? { request_id: requestId } : { visit_id: visitId });
    },

    // Thêm bản ghi ảnh, trả về object thuần chỉ gồm các cột ATTACHMENT_FIELDS (thiếu thì null).
    async insertAttachment(fields) {
      const row = await attachments.insert(fields);
      return Object.fromEntries(ATTACHMENT_FIELDS.map((k) => [k, row[k] ?? null]));
    },

    // Lấy 1 ảnh theo ID; null nếu không có.
    findAttachmentById(attachmentId) {
      return attachments.findById(attachmentId);
    },

    listCloudinaryAttachments(afterId, limit) {
      return Attachment.findAll({
        ...options,
        attributes: ['attachment_id', 'storage_reference'],
        where: { attachment_id: { [Op.gt]: afterId }, storage_reference: CLOUDINARY_REFERENCE },
        order: [['attachment_id', 'ASC']],
        limit,
        raw: true,
      });
    },

    countCloudinaryAttachments() {
      return Attachment.count({ ...options, where: { storage_reference: CLOUDINARY_REFERENCE } });
    },

    async replaceAttachmentStorage(row, stored) {
      const [updated] = await Attachment.update({
        storage_reference: stored.storage_key, mime_type: stored.mime_type, file_size: stored.file_size,
      }, {
        ...options,
        where: { attachment_id: row.attachment_id, storage_reference: row.storage_reference },
      });
      return updated === 1;
    },

    // Theo đơn: ảnh khách gửi kèm đơn + ảnh thợ chụp ở mọi lần sửa của đơn đó. Theo lần sửa: chỉ ảnh lần sửa.
    // customerOnly: chỉ ảnh khách gắn thẳng vào đơn (request_id), không lấy ảnh các lượt đến (dùng cho thợ).
    async listAttachments({ requestId, visitId, customerOnly = false }) {
      let where;
      if (requestId && customerOnly) {
        where = { request_id: requestId };
      } else if (requestId) {
        const visits = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
        const visitIds = visits.map((v) => v.visit_id);
        where = visitIds.length
          ? { [Op.or]: [{ request_id: requestId }, { visit_id: { [Op.in]: visitIds } }] }
          : { request_id: requestId };
      } else {
        where = { visit_id: visitId };
      }
      return Attachment.findAll({ ...options, attributes: ATTACHMENT_FIELDS, where, order: [['attachment_id', 'ASC']], raw: true });
    },
  };
}
