import { createNotificationsRepository } from './notifications.repository.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { toId } from '../../shared/utils/format.js';

// Ghi thông báo trong app CÙNG transaction với thao tác nghiệp vụ (rollback thì thông báo cũng không còn).
// Dùng: const notify = notifier(client); await notify.requestCustomer(requestId, { type, title, body, icon });
// notification_type: chữ IN HOA và "_" (ràng buộc DB). Tiêu đề/nội dung do server soạn, không lấy từ input người dùng.
const clip = (s, n) => (s == null ? null : String(s).slice(0, n));

// Mỗi thông báo cũng được phát realtime SAU KHI commit:
//   notification:new -> phòng của người nhận (payload = nội dung thông báo);
//   request:updated  -> phòng của đơn và phòng office ({ request_id, type }), client gọi lại API chi tiết đơn.
export function createNotifier(repository = createNotificationsRepository, hub = realtimeHub) {
  return (context) => {
    const repo = repository(context);
    const build = (userIds, requestId, n) => [...new Set(userIds.filter(Boolean).map(String))].map((uid) => ({
      recipient_id: uid,
      notification_type: n.type,
      title: clip(n.title, 200),
      body: clip(n.body, 2000),
      icon: clip(n.icon, 16),
      request_id: requestId ?? null,
    }));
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
      async users(userIds, n, requestId = null) {
        await send(userIds, requestId, n);
      },
      // Khách sở hữu đơn.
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
    };
  };
}

export const notifier = createNotifier();

// Dùng trong test: không ghi gì.
export const noopNotifier = () => ({ async users() {}, async requestCustomer() {}, async requestTechnicians() {}, async requestPaymentTechnicians() {} });
