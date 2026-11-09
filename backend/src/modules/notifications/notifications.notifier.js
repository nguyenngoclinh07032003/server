import { createNotificationsRepository } from './notifications.repository.js';

// Ghi thông báo trong app CÙNG transaction với thao tác nghiệp vụ (rollback thì thông báo cũng không còn).
// Dùng: const notify = notifier(client); await notify.requestCustomer(requestId, { type, title, body, icon });
// notification_type: chữ IN HOA và "_" (ràng buộc DB). Tiêu đề/nội dung do server soạn, không lấy từ input người dùng.
const clip = (s, n) => (s == null ? null : String(s).slice(0, n));

export function createNotifier(repository = createNotificationsRepository) {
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
    return {
      async users(userIds, n, requestId = null) {
        await repo.insertMany(build(userIds, requestId, n));
      },
      // Khách sở hữu đơn.
      async requestCustomer(requestId, n) {
        await repo.insertMany(build([await repo.customerUserIdOfRequest(requestId)], requestId, n));
      },
      // Thợ đang phân công cho đơn.
      async requestTechnicians(requestId, n) {
        await repo.insertMany(build(await repo.activeTechnicianIdsOfRequest(requestId), requestId, n));
      },
    };
  };
}

export const notifier = createNotifier();

// Dùng trong test: không ghi gì.
export const noopNotifier = () => ({ async users() {}, async requestCustomer() {}, async requestTechnicians() {} });
