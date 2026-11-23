// Op: toán tử lọc của Sequelize (Op.in, Op.or...) để viết điều kiện mà không nối chuỗi SQL.
import { Op } from 'sequelize';
// ormContext: trả về các model (bảng) và options có gắn transaction nếu service truyền vào.
import { ormContext } from '../../db/orm-context.js';

// Các cột của bảng attachment được đọc ra / trả về.
const ATTACHMENT_FIELDS = [
  // Mã ảnh, đơn, lần sửa, người tải, loại ảnh, tên file gốc.
  'attachment_id', 'request_id', 'visit_id', 'uploaded_by', 'evidence_type', 'original_file_name',
  // Chỗ lưu file trên Cloudinary (nội bộ), kiểu ảnh, dung lượng, ghi chú, thời điểm tải, bước quy trình được gắn.
  'storage_reference', 'mime_type', 'file_size', 'description', 'uploaded_at', 'procedure_step_id',
];

// Truy vấn bảng attachment và các bảng dùng để kiểm tra quyền sở hữu (đơn của khách, việc của thợ).
// context: transaction (khi ghi ảnh) hoặc để trống khi chỉ đọc.
export function createUploadsRepository(context) {
  // models: các bảng; options: chứa transaction.
  const { models, options } = ormContext(context);
  // Lấy ra các model cần dùng và đặt tên ngắn.
  const {
    // Bảng attachment: ảnh / file đính kèm.
    attachment: Attachment,
    // Bảng service_request: đơn sửa chữa.
    service_request: ServiceRequest,
    // Bảng customer: hồ sơ khách (có user_id = tài khoản đăng nhập).
    customer: Customer,
    // Bảng repair_visit: các lần thợ đến nhà của một đơn.
    repair_visit: RepairVisit,
    // Bảng technician_assignment: phân công thợ cho từng lần đến (mỗi dòng là một "việc" của thợ).
    technician_assignment: Assignment,
  } = models;

  // Trả về các hàm truy vấn.
  return {
    // Đơn thuộc khách có user_id này; null nếu không có hoặc của người khác.
    findCustomerRequest(requestId, userId) {
      // Tìm đơn theo mã, đồng thời bắt buộc khách của đơn phải là tài khoản đang gọi (chống xem đơn người khác).
      return ServiceRequest.findOne({
        // Gắn transaction (nếu có).
        ...options,
        // Lấy mã đơn và trạng thái đơn (để chặn thêm ảnh vào đơn đã hủy).
        attributes: ['request_id', 'request_status'],
        // Đúng đơn cần tìm.
        where: { request_id: requestId },
        // Nối bảng customer, không lấy cột nào (attributes: []), chỉ dùng điều kiện user_id; required: true = bắt buộc khớp.
        include: [{ model: Customer, as: 'customer', attributes: [], where: { user_id: userId }, required: true }],
        // Trả object thường.
        raw: true,
      });
    },

    // Việc (assignment) của đúng thợ này, kèm visit_id.
    findTechnicianAssignment(assignmentId, technicianId) {
      // Tìm việc theo mã VÀ đúng thợ đang gọi (thợ khác đoán mã cũng không lấy được).
      return Assignment.findOne({
        // Gắn transaction (nếu có).
        ...options,
        // Mã việc, lần sửa của việc, trạng thái việc (ACTIVE / ENDED...).
        attributes: ['assignment_id', 'visit_id', 'assignment_status'],
        // Điều kiện: đúng mã việc và đúng thợ.
        where: { assignment_id: assignmentId, technician_id: technicianId },
        // Trả object thường.
        raw: true,
      });
    },

    // Tìm đơn của một lần sửa (để biết ảnh của lần sửa thuộc đơn nào).
    findVisitRequestId(visitId) {
      // Lấy mã lần sửa và mã đơn của nó.
      return RepairVisit.findOne({ ...options, attributes: ['visit_id', 'request_id'], where: { visit_id: visitId }, raw: true });
    },

    // Thợ từng được phân công vào lần sửa này (kể cả đã kết thúc) thì được xem ảnh.
    async technicianHasVisit(technicianId, visitId) {
      // row: một phân công bất kỳ của thợ ở lần sửa này (không lọc trạng thái).
      const row = await Assignment.findOne({
        // Chỉ cần biết có hay không nên chỉ lấy mã phân công.
        ...options, attributes: ['assignment_id'], where: { technician_id: technicianId, visit_id: visitId }, raw: true,
      });
      // Có dòng -> true, không có -> false.
      return Boolean(row);
    },

    // Thợ đang làm (ACTIVE) hoặc đã làm xong (ENDED) một lượt đến của đơn; phân công đã hủy / trả việc không tính.
    async technicianOnRequest(technicianId, requestId) {
      // row: một phân công hợp lệ của thợ thuộc đơn này.
      const row = await Assignment.findOne({
        // Gắn transaction (nếu có).
        ...options,
        // Chỉ cần mã phân công.
        attributes: ['assignment_id'],
        // Đúng thợ và trạng thái phân công là ACTIVE hoặc ENDED.
        where: { technician_id: technicianId, assignment_status: { [Op.in]: ['ACTIVE', 'ENDED'] } },
        // Nối sang lần sửa (visit) và bắt buộc lần sửa đó thuộc đơn requestId.
        include: [{ model: RepairVisit, as: 'visit', attributes: [], required: true, where: { request_id: requestId } }],
        // Trả object thường.
        raw: true,
      });
      // Có dòng -> thợ được xem ảnh của đơn.
      return Boolean(row);
    },

    // Thợ còn đang làm (ACTIVE) lần sửa này thì mới được sửa/xóa ảnh của mình.
    async technicianActiveOnVisit(technicianId, visitId) {
      // row: phân công ACTIVE của thợ ở lần sửa này.
      const row = await Assignment.findOne({
        // Gắn transaction, chỉ lấy mã phân công.
        ...options, attributes: ['assignment_id'],
        // Đúng thợ, đúng lần sửa, còn ACTIVE.
        where: { technician_id: technicianId, visit_id: visitId, assignment_status: 'ACTIVE' }, raw: true,
      });
      // Có dòng -> còn đang làm.
      return Boolean(row);
    },

    // Cập nhật ghi chú của một ảnh.
    async updateDescription(attachmentId, description) {
      // Chỉ đổi cột description của đúng ảnh này (không nhận cả req.body để tránh sửa lén cột khác).
      await Attachment.update({ description }, { ...options, where: { attachment_id: attachmentId } });
    },

    // Xóa bản ghi ảnh khỏi DB.
    async deleteAttachment(attachmentId) {
      // Xóa đúng dòng có mã này.
      await Attachment.destroy({ ...options, where: { attachment_id: attachmentId } });
    },

    // Khóa theo đơn / lượt sửa (advisory lock, nhả khi transaction kết thúc): tải ảnh song song vẫn đếm đúng giới hạn.
    async lockOwner({ requestId, visitId }) {
      // Khóa này chỉ tự nhả khi transaction kết thúc, nên bắt buộc phải có transaction; thiếu là lỗi lập trình.
      if (!options.transaction) throw new TypeError('Transaction required for advisory lock');
      // pg_advisory_xact_lock: khóa của PostgreSQL theo một con số; hashtextextended biến chuỗi khóa thành số.
      // replacements: điền :key an toàn; khóa theo đơn nếu có requestId, không thì theo lần sửa.
      await Attachment.sequelize.query('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))', {
        ...options, replacements: { key: requestId ? `hrmss:attachments:request:${requestId}` : `hrmss:attachments:visit:${visitId}` },
      });
    },

    // Đếm số ảnh hiện có của một đơn hoặc một lần sửa (để chặn quá giới hạn).
    countAttachments({ requestId, visitId }) {
      // Có requestId thì đếm theo đơn, không thì đếm theo lần sửa.
      return Attachment.count({ ...options, where: requestId ? { request_id: requestId } : { visit_id: visitId } });
    },

    // Thêm một bản ghi ảnh mới.
    async insertAttachment(fields) {
      // created: dòng vừa tạo trong bảng attachment.
      const created = await Attachment.create(fields, { ...options });
      // row: đổi sang object thường.
      const row = created.get({ plain: true });
      // Chỉ trả các cột trong ATTACHMENT_FIELDS (cột thiếu thì null) để kết quả giống hệt khi đọc từ DB.
      return Object.fromEntries(ATTACHMENT_FIELDS.map((k) => [k, row[k] ?? null]));
    },

    // Tìm một ảnh theo mã.
    findAttachmentById(attachmentId) {
      // Lấy các cột cần dùng của đúng ảnh này.
      return Attachment.findOne({ ...options, attributes: ATTACHMENT_FIELDS, where: { attachment_id: attachmentId }, raw: true });
    },

    // Theo đơn: ảnh khách gửi kèm đơn + ảnh thợ chụp ở mọi lần sửa của đơn đó. Theo lần sửa: chỉ ảnh lần sửa.
    // customerOnly: chỉ ảnh khách gắn thẳng vào đơn (request_id), không lấy ảnh các lượt đến (dùng cho thợ).
    async listAttachments({ requestId, visitId, customerOnly = false }) {
      // where: điều kiện lọc, gán ở một trong ba nhánh bên dưới.
      let where;
      // Nhánh 1: chỉ ảnh khách gắn thẳng vào đơn.
      if (requestId && customerOnly) {
        // Lọc theo mã đơn.
        where = { request_id: requestId };
      // Nhánh 2: ảnh của cả đơn (ảnh khách + ảnh thợ ở mọi lần sửa của đơn).
      } else if (requestId) {
        // visits: các lần sửa thuộc đơn.
        const visits = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
        // visitIds: danh sách mã lần sửa.
        const visitIds = visits.map((v) => v.visit_id);
        // Có lần sửa thì lấy ảnh gắn vào đơn HOẶC vào một trong các lần sửa; chưa có lần sửa thì chỉ ảnh của đơn.
        where = visitIds.length
          ? { [Op.or]: [{ request_id: requestId }, { visit_id: { [Op.in]: visitIds } }] }
          : { request_id: requestId };
      // Nhánh 3: chỉ ảnh của một lần sửa.
      } else {
        // Lọc theo mã lần sửa.
        where = { visit_id: visitId };
      }
      // Lấy ảnh theo điều kiện, ảnh tải trước đứng trước (mã tăng dần).
      return Attachment.findAll({ ...options, attributes: ATTACHMENT_FIELDS, where, order: [['attachment_id', 'ASC']], raw: true });
    },
  };
}
