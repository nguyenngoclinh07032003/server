// Tầng truy vấn bảng notification và tìm người nhận theo đơn / vai trò / quyền.
import { createNotificationsRepository } from './notifications.repository.js';
// realtimeHub: điểm phát sự kiện Socket.IO dùng chung (đẩy thông báo tức thì xuống app/web).
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
// toId: đổi id sang số nếu an toàn, quá lớn thì giữ chuỗi (để app đọc id thống nhất).
import { toId } from '../../shared/utils/format.js';

// Ghi thông báo trong app CÙNG transaction với thao tác nghiệp vụ (rollback thì thông báo cũng không còn).
// Dùng: const notify = notifier(client); await notify.requestCustomer(requestId, { type, title, body, icon });
// notification_type: chữ IN HOA và "_" (ràng buộc DB). Tiêu đề/nội dung do server soạn, không lấy từ input người dùng.
// clip(s, n): cắt chuỗi tối đa n ký tự cho vừa độ dài cột DB; null giữ null.
const clip = (s, n) => (s == null ? null : String(s).slice(0, n));

// Mỗi thông báo cũng được phát realtime SAU KHI commit:
//   notification:new -> phòng của người nhận (payload = nội dung thông báo);
//   request:updated  -> phòng của đơn và phòng office ({ request_id, type }), client gọi lại API chi tiết đơn.
// Hàm tạo notifier; repository và hub truyền vào được để test thay bằng bản giả.
export function createNotifier(repository = createNotificationsRepository, hub = realtimeHub) {
  // Trả về hàm nhận context (transaction của thao tác nghiệp vụ) để thông báo ghi chung giao dịch.
  return (context) => {
    // repo: repository chạy trong cùng transaction với nghiệp vụ.
    const repo = repository(context);
    // build: tạo danh sách dòng thông báo, mỗi người nhận một dòng.
    // Lọc id rỗng, đổi về chuỗi và dùng Set để bỏ trùng (một người không nhận 2 lần cùng thông báo).
    const build = (userIds, requestId, n) => [...new Set(userIds.filter(Boolean).map(String))].map((uid) => ({
      // Người nhận thông báo.
      recipient_id: uid,
      // Loại thông báo (vd. POINTS_REDEEMED), app dựa vào đây để chọn cách hiển thị.
      notification_type: n.type,
      // Tiêu đề, tối đa 200 ký tự.
      title: clip(n.title, 200),
      // Nội dung, tối đa 2000 ký tự.
      body: clip(n.body, 2000),
      // Biểu tượng (emoji), tối đa 16 ký tự.
      icon: clip(n.icon, 16),
      // Đơn liên quan để bấm vào mở được đơn; không có thì null.
      request_id: requestId ?? null,
    }));
    // send: ghi thông báo vào DB rồi hẹn phát realtime (phát sau khi transaction commit).
    async function send(userIds, requestId, n) {
      // rows: các dòng thông báo cần ghi.
      const rows = build(userIds, requestId, n);
      // Ghi tất cả một lần vào bảng notification.
      await repo.insertMany(rows);
      // Với mỗi người nhận: đẩy sự kiện notification:new vào phòng riêng của họ để app hiện ngay.
      for (const row of rows) {
        // context truyền theo để hub chỉ phát sau khi commit (rollback thì không phát).
        hub.toUser(row.recipient_id, 'notification:new', {
          // Nội dung gửi kèm sự kiện: loại, tiêu đề, nội dung, biểu tượng, mã đơn.
          type: row.notification_type, title: row.title, body: row.body, icon: row.icon, request_id: toId(requestId),
        }, context);
      }
      // Nếu thông báo gắn với một đơn: báo thêm "đơn vừa thay đổi" để màn đang mở đơn tự tải lại.
      if (requestId != null) {
        // updated: dữ liệu ngắn gọn (mã đơn + loại thay đổi); app tự gọi lại API chi tiết đơn.
        const updated = { request_id: toId(requestId), type: n.type };
        // Gửi tới phòng của đơn (khách, thợ đang mở đơn đó).
        hub.toRequest(requestId, 'request:updated', updated, context);
        // Gửi tới phòng văn phòng (nhân viên điều phối) để danh sách đơn trên web cập nhật.
        hub.toOffice('request:updated', updated, context);
      }
    }
    // Các cách chọn người nhận mà service khác gọi.
    return {
      // Gửi cho danh sách tài khoản cụ thể; requestId tùy chọn để gắn thông báo vào đơn.
      async users(userIds, n, requestId = null) {
        // Chuyển cho send xử lý.
        await send(userIds, requestId, n);
      },
      // Khách sở hữu đơn.
      async requestCustomer(requestId, n) {
        // Tìm tài khoản của khách sở hữu đơn rồi gửi (khách chưa có tài khoản thì bị lọc bỏ trong build).
        await send([await repo.customerUserIdOfRequest(requestId)], requestId, n);
      },
      // Thợ đang phân công cho đơn.
      async requestTechnicians(requestId, n) {
        // Lấy danh sách thợ đang được phân công (ACTIVE) rồi gửi.
        await send(await repo.activeTechnicianIdsOfRequest(requestId), requestId, n);
      },
      // Thông báo về tiền của đơn: thợ đang phân công + thợ vừa nộp biên bản (đang chờ khách thanh toán).
      async requestPaymentTechnicians(requestId, n) {
        // Lấy danh sách thợ liên quan tới tiền của đơn rồi gửi.
        await send(await repo.paymentTechnicianIdsOfRequest(requestId), requestId, n);
      },
      // Mọi tài khoản ACTIVE của một role; except = người vừa thao tác (không tự báo cho mình).
      async role(roleId, n, { except } = {}) {
        // Không gắn đơn (null) vì đây là thông báo về vai trò.
        await send(withoutUser(await repo.activeUserIdsByRole(roleId), except), null, n);
      },
      // Mọi tài khoản ACTIVE có một mã quyền; requestId (tùy chọn) gắn thông báo vào đơn để bấm mở được đơn.
      async permission(permissionCode, n, { except, requestId = null } = {}) {
        // Lấy người có quyền, bỏ người vừa thao tác, rồi gửi.
        await send(withoutUser(await repo.activeUserIdsWithPermission(permissionCode), except), requestId, n);
      },
    };
  };
}

// withoutUser: bỏ một tài khoản (except) khỏi danh sách người nhận; except rỗng thì giữ nguyên.
const withoutUser = (ids, except) => (except == null ? ids : ids.filter((id) => String(id) !== String(except)));

// notifier: bản dùng thật cho toàn backend (repository thật + hub Socket.IO thật).
export const notifier = createNotifier();

// Dùng trong test: không ghi gì.
export const noopNotifier = () => ({
  // Các hàm cùng tên với notifier thật nhưng không làm gì.
  async users() {}, async requestCustomer() {}, async requestTechnicians() {}, async requestPaymentTechnicians() {},
  // Hai hàm còn lại cũng rỗng.
  async role() {}, async permission() {},
});

// Dùng trong test: ghi lại các lần gọi để kiểm tra người nhận và loại thông báo.
export function recordingNotifier() {
  // sent: mảng lưu mọi lần gọi gửi thông báo.
  const sent = [];
  // make: hàm thay cho notifier(context), trả object có đủ các hàm gửi.
  const make = () => ({
    // users: ghi lại danh sách người nhận (đổi về chuỗi), mã đơn và nội dung.
    async users(userIds, n, requestId = null) { sent.push({ to: 'users', userIds: userIds.map(String), requestId, ...n }); },
    // requestCustomer: ghi lại mã đơn và nội dung.
    async requestCustomer(requestId, n) { sent.push({ to: 'requestCustomer', requestId, ...n }); },
    // requestTechnicians: ghi lại mã đơn và nội dung.
    async requestTechnicians(requestId, n) { sent.push({ to: 'requestTechnicians', requestId, ...n }); },
    // requestPaymentTechnicians: ghi lại mã đơn và nội dung.
    async requestPaymentTechnicians(requestId, n) { sent.push({ to: 'requestPaymentTechnicians', requestId, ...n }); },
    // role: ghi lại mã vai trò, người bị loại trừ và nội dung.
    async role(roleId, n, { except } = {}) { sent.push({ to: 'role', roleId: String(roleId), except: except == null ? null : String(except), ...n }); },
    // permission: ghi lại mã quyền, người bị loại trừ và nội dung.
    async permission(code, n, { except } = {}) { sent.push({ to: 'permission', permission: code, except: except == null ? null : String(except), ...n }); },
  });
  // Gắn mảng sent vào make để test đọc lại được.
  make.sent = sent;
  // Trả make để test truyền vào service thay cho notifier thật.
  return make;
}
