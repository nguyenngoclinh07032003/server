// Op: toán tử lọc của Sequelize (Op.in, Op.ne...); QueryTypes: báo kiểu câu SQL thô (SELECT) để nhận về mảng dòng.
import { Op, QueryTypes } from 'sequelize';
// ormContext: trả về các model (bảng), đối tượng database và options có gắn transaction nếu có.
import { ormContext } from '../../db/orm-context.js';

// Các cột của bảng notification được đọc ra cho app (mã, loại, tiêu đề, nội dung, biểu tượng, đơn, đã đọc, thời gian tạo/đọc).
const FIELDS = ['notification_id', 'notification_type', 'title', 'body', 'icon', 'request_id', 'is_read', 'created_at', 'read_at'];

// Bảng notification (thông báo trong app) và truy vấn người nhận theo đơn.
// context: transaction của thao tác nghiệp vụ (để thông báo ghi cùng giao dịch) hoặc để trống khi chỉ đọc.
export function createNotificationsRepository(context) {
  // models: các bảng; database: kết nối để chạy SQL thô; options: chứa transaction.
  const { models, database, options } = ormContext(context);
  // Lấy ra các model cần dùng và đặt tên ngắn.
  const {
    // Bảng notification: hộp thông báo của từng tài khoản.
    notification: Notification,
    // Bảng service_request: đơn sửa chữa.
    service_request: ServiceRequest,
    // Bảng customer: hồ sơ khách (có user_id = tài khoản đăng nhập của khách).
    customer: Customer,
    // Bảng repair_visit: các lần thợ đến nhà của một đơn.
    repair_visit: RepairVisit,
    // Bảng technician_assignment: phân công thợ cho từng lần đến.
    technician_assignment: Assignment,
  } = models;

  // visitIdsOf: lấy mã mọi lần đến (visit) của một đơn, vì phân công thợ gắn theo visit chứ không gắn thẳng vào đơn.
  const visitIdsOf = async (requestId) => (await RepairVisit.findAll({
    // Chỉ lấy cột visit_id của các lần đến thuộc đơn này.
    ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true,
  // Đổi danh sách dòng thành danh sách mã visit.
  })).map((v) => v.visit_id);
  // activeAssignments: các phân công đang hiệu lực (ACTIVE) của những visit cho trước.
  const activeAssignments = (visitIds) => Assignment.findAll({
    // Chỉ lấy mã thợ; visit nằm trong danh sách và phân công còn ACTIVE.
    ...options, attributes: ['technician_id'], where: { visit_id: { [Op.in]: visitIds }, assignment_status: 'ACTIVE' }, raw: true,
  });
  // technicianIds: rút mã thợ, đổi về chuỗi và bỏ trùng (một thợ có thể được phân ở nhiều visit).
  const technicianIds = (rows) => [...new Set(rows.map((r) => String(r.technician_id)))];

  // Trả về các hàm truy vấn.
  return {
    // Ghi nhiều thông báo một lần.
    async insertMany(rows) {
      // Chỉ ghi khi có dòng (danh sách rỗng thì bỏ qua, không gọi DB).
      if (rows.length) await Notification.bulkCreate(rows, { ...options });
    },

    // Tài khoản của khách sở hữu đơn (khách gọi hotline có thể chưa có tài khoản -> null).
    async customerUserIdOfRequest(requestId) {
      // Tìm đơn và nối sang hồ sơ khách để lấy user_id.
      const row = await ServiceRequest.findOne({
        // Gắn transaction (nếu có).
        ...options,
        // Chỉ cần mã đơn.
        attributes: ['request_id'],
        // Đúng đơn cần tìm.
        where: { request_id: requestId },
        // Nối bảng customer, chỉ lấy user_id; required: true = đơn phải có khách.
        include: [{ model: Customer, as: 'customer', attributes: ['user_id'], required: true }],
        // raw: trả object thường.
        raw: true,
        // nest: gom cột bảng nối thành object con (row.customer.user_id).
        nest: true,
      });
      // Trả tài khoản của khách; không có thì null (notifier sẽ bỏ qua).
      return row?.customer?.user_id ?? null;
    },

    // Thợ đang được phân công (ACTIVE) cho đơn.
    async activeTechnicianIdsOfRequest(requestId) {
      // visitIds: các lần đến của đơn.
      const visitIds = await visitIdsOf(requestId);
      // Có visit thì lấy thợ ACTIVE; đơn chưa có visit thì chưa có thợ -> mảng rỗng.
      return visitIds.length ? technicianIds(await activeAssignments(visitIds)) : [];
    },

    // Thợ cần biết tiền của đơn: thợ đang phân công (ACTIVE) + thợ vừa nộp biên bản hoàn thành (phân công đã ENDED,
    // có completed_at). Sau khi nộp biên bản thợ không còn ACTIVE nhưng vẫn chờ khách trả tiền / xác nhận tiền mặt.
    async paymentTechnicianIdsOfRequest(requestId) {
      // visitIds: các lần đến của đơn.
      const visitIds = await visitIdsOf(requestId);
      // Đơn chưa có lần đến nào thì không có thợ để báo.
      if (!visitIds.length) return [];
      // lastCompleted: thợ nộp biên bản hoàn thành gần nhất của đơn.
      const lastCompleted = await Assignment.findOne({
        // Gắn transaction (nếu có).
        ...options,
        // Chỉ cần mã thợ.
        attributes: ['technician_id'],
        // Thuộc các visit của đơn và đã có thời điểm hoàn thành (completed_at khác null).
        where: { visit_id: { [Op.in]: visitIds }, completed_at: { [Op.ne]: null } },
        // Mới hoàn thành nhất lên đầu để findOne lấy đúng người gần nhất.
        order: [['completed_at', 'DESC']],
        // Trả object thường.
        raw: true,
      });
      // Gộp thợ ACTIVE với thợ vừa hoàn thành (nếu có), rồi bỏ trùng.
      return technicianIds([...await activeAssignments(visitIds), ...(lastCompleted ? [lastCompleted] : [])]);
    },

    // Tài khoản ACTIVE đang giữ một role (thông báo đổi quyền của role).
    async activeUserIdsByRole(roleId) {
      // Câu SQL có tham số $1 (bind: [roleId]) để không nối chuỗi, tránh SQL injection; QueryTypes.SELECT = chỉ nhận mảng dòng.
      const rows = await database.query(
        `SELECT user_id FROM hrmss.user_account WHERE role_id = $1 AND account_status = 'ACTIVE'`,
        { ...options, bind: [roleId], type: QueryTypes.SELECT });
      // Trả danh sách mã tài khoản dạng chuỗi.
      return rows.map((r) => String(r.user_id));
    },

    // Tài khoản ACTIVE có một mã quyền qua role (vd request.manage = văn phòng, attendance.review = người duyệt công).
    async activeUserIdsWithPermission(permissionCode) {
      // SQL nối user_account -> role_permission -> permission để tìm ai có mã quyền $1; DISTINCT bỏ trùng.
      // bind: [permissionCode] truyền giá trị cho $1 an toàn.
      const rows = await database.query(
        `SELECT DISTINCT u.user_id FROM hrmss.user_account u
           JOIN hrmss.role_permission rp ON rp.role_id = u.role_id
           JOIN hrmss.permission p ON p.permission_id = rp.permission_id AND p.permission_code = $1
          WHERE u.account_status = 'ACTIVE'`,
        { ...options, bind: [permissionCode], type: QueryTypes.SELECT });
      // Trả danh sách mã tài khoản dạng chuỗi.
      return rows.map((r) => String(r.user_id));
    },

    // Danh sách thông báo của một người nhận, có phân trang và lọc "chỉ chưa đọc".
    async list({ recipientId, unreadOnly, page, limit }) {
      // where: luôn lọc theo người nhận (chống xem thông báo người khác); unreadOnly thì thêm is_read = false.
      const where = { recipient_id: recipientId, ...(unreadOnly ? { is_read: false } : {}) };
      // Lấy dòng của trang hiện tại và tổng số dòng.
      const { rows, count } = await Notification.findAndCountAll({
        // Gắn transaction, chỉ lấy các cột FIELDS, áp điều kiện where.
        ...options, attributes: FIELDS, where,
        // Mới nhất lên trước; trùng thời gian thì xếp theo mã giảm dần.
        order: [['created_at', 'DESC'], ['notification_id', 'DESC']],
        // limit: số dòng mỗi trang; offset: bỏ qua các trang trước.
        limit, offset: (page - 1) * limit, raw: true,
      });
      // Trả dòng và tổng số.
      return { rows, count };
    },

    // Đếm số thông báo chưa đọc (để app hiện chấm đỏ / số trên chuông).
    countUnread(recipientId) {
      // Đếm thông báo của người nhận có is_read = false.
      return Notification.count({ ...options, where: { recipient_id: recipientId, is_read: false } });
    },

    // Chỉ đánh dấu thông báo của chính người nhận (chống IDOR). Trả số dòng đã cập nhật.
    async markRead(notificationId, recipientId) {
      // exists: thông báo có tồn tại VÀ thuộc đúng người nhận không.
      const exists = await Notification.count({ ...options, where: { notification_id: notificationId, recipient_id: recipientId } });
      // Không có (hoặc của người khác) -> 0, service sẽ trả 404.
      if (!exists) return 0;
      // Đánh dấu đã đọc và ghi thời điểm đọc.
      await Notification.update(
        // Giá trị mới: đã đọc, thời điểm đọc là bây giờ.
        { is_read: true, read_at: new Date() },
        // Chỉ cập nhật khi còn chưa đọc (đã đọc rồi thì giữ nguyên read_at cũ).
        { ...options, where: { notification_id: notificationId, recipient_id: recipientId, is_read: false } },
      );
      // Thông báo tồn tại nên coi là thành công (gọi lại nhiều lần vẫn ổn).
      return 1;
    },

    // Đánh dấu tất cả thông báo chưa đọc của người nhận là đã đọc.
    async markAllRead(recipientId) {
      // update trả về mảng [số dòng đã đổi]; lấy phần tử đầu là count.
      const [count] = await Notification.update(
        // Giá trị mới: đã đọc, thời điểm đọc là bây giờ.
        { is_read: true, read_at: new Date() },
        // Chỉ các thông báo chưa đọc của đúng người này.
        { ...options, where: { recipient_id: recipientId, is_read: false } },
      );
      // Trả số thông báo vừa được đánh dấu.
      return count;
    },
  };
}
