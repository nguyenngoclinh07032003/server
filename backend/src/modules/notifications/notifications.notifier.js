import { createNotificationsRepository } from './notifications.repository.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { toId } from '../../shared/utils/format.js';

// Ghi thông báo trong app CÙNG transaction với thao tác nghiệp vụ (rollback thì thông báo cũng không còn).
// Dùng: const notify = notifier(client); await notify.requestCustomer(requestId, { type, title, body, icon });
// notification_type: chữ IN HOA và "_" (ràng buộc DB). Tiêu đề/nội dung do server soạn, không lấy từ input người dùng.
// Cắt chuỗi tối đa n ký tự cho vừa cột DB (null giữ null).
const clip = (s, n) => (s == null ? null : String(s).slice(0, n));

// Mỗi thông báo cũng được phát realtime SAU KHI commit:
//   notification:new -> phòng của người nhận (payload = nội dung thông báo);
//   request:updated  -> phòng của đơn và phòng office ({ request_id, type }), client gọi lại API chi tiết đơn.
// Hàm tạo notifier; repository và hub truyền vào được để test thay bằng bản giả.
export function createNotifier(repository = createNotificationsRepository, hub = realtimeHub) {
  // Trả về hàm nhận context (transaction) và tạo bộ gửi thông báo gắn với transaction đó.
  return (context) => {
    const repo = repository(context);
    // Tạo các dòng notification: bỏ ID rỗng, gộp người nhận trùng.
    const build = (userIds, requestId, n) => [...new Set(userIds.filter(Boolean).map(String))].map((uid) => ({
      recipient_id: uid,
      notification_type: n.type,
      title: clip(n.title, 200),
      body: clip(n.body, 2000),
      icon: clip(n.icon, 16),
      request_id: requestId ?? null,
    }));
    // Ghi thông báo rồi hẹn phát realtime (hub tự chờ commit nếu context là transaction).
    // Lưu ý: có requestId thì luôn phát request:updated, kể cả khi không có người nhận nào.
    async function send(userIds, requestId, n) {
      const rows = build(userIds, requestId, n);
      await repo.insertMany(rows);
      for (const row of rows) {
        hub.toUser(row.recipient_id, 'notification:new', {
          type: row.notification_type, title: row.title, body: row.body, icon: row.icon, request_id: toId(requestId),
        }, context);
      }
      if (requestId != null) {
        const updated = { request_id: toId(requestId), type: n.type };
        hub.toRequest(requestId, 'request:updated', updated, context);
        hub.toOffice('request:updated', updated, context);
      }
    }
    return {
      // Gửi cho danh sách user_id cụ thể.
      async users(userIds, n, requestId = null) {
        await send(userIds, requestId, n);
      },
      // Khách sở hữu đơn (khách chưa có tài khoản thì không ghi thông báo nào).
      async requestCustomer(requestId, n) {
        await send([await repo.customerUserIdOfRequest(requestId)], requestId, n);
      },
      // Thợ đang phân công cho đơn.
      async requestTechnicians(requestId, n) {
        await send(await repo.activeTechnicianIdsOfRequest(requestId), requestId, n);
      },
      // Thông báo về tiền của đơn: thợ đang phân công + thợ vừa nộp biên bản (đang chờ khách thanh toán).
      async requestPaymentTechnicians(requestId, n) {
        await send(await repo.paymentTechnicianIdsOfRequest(requestId), requestId, n);
      },
      // Mọi tài khoản ACTIVE của một role; except = người vừa thao tác (không tự báo cho mình).
      async role(roleId, n, { except } = {}) {
        await send(withoutUser(await repo.activeUserIdsByRole(roleId), except), null, n);
      },
      // Mọi tài khoản ACTIVE có một mã quyền; requestId (tùy chọn) gắn thông báo vào đơn để bấm mở được đơn.
      async permission(permissionCode, n, { except, requestId = null } = {}) {
        await send(withoutUser(await repo.activeUserIdsWithPermission(permissionCode), except), requestId, n);
      },
    };
  };
}

// Bỏ người thao tác (except) khỏi danh sách người nhận.
const withoutUser = (ids, except) => (except == null ? ids : ids.filter((id) => String(id) !== String(except)));

// Notifier mặc định dùng repository thật và realtimeHub chung.
export const notifier = createNotifier();

// Dùng trong test: không ghi gì.
export const noopNotifier = () => ({
  async users() {}, async requestCustomer() {}, async requestTechnicians() {}, async requestPaymentTechnicians() {},
  async role() {}, async permission() {},
});

// Dùng trong test: ghi lại các lần gọi để kiểm tra người nhận và loại thông báo.
export function recordingNotifier() {
  const sent = [];
  const make = () => ({
    async users(userIds, n, requestId = null) { sent.push({ to: 'users', userIds: userIds.map(String), requestId, ...n }); },
    async requestCustomer(requestId, n) { sent.push({ to: 'requestCustomer', requestId, ...n }); },
    async requestTechnicians(requestId, n) { sent.push({ to: 'requestTechnicians', requestId, ...n }); },
    async requestPaymentTechnicians(requestId, n) { sent.push({ to: 'requestPaymentTechnicians', requestId, ...n }); },
    async role(roleId, n, { except } = {}) { sent.push({ to: 'role', roleId: String(roleId), except: except == null ? null : String(except), ...n }); },
    async permission(code, n, { except } = {}) { sent.push({ to: 'permission', permission: code, except: except == null ? null : String(except), ...n }); },
  });
  make.sent = sent;
  return make;
}
