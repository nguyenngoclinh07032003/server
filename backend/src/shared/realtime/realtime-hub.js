import { Transaction } from 'sequelize';
import { logger } from '../utils/logger.js';

// log: logger con gắn nhãn 'RealtimeHub'.
const log = logger.child('RealtimeHub');

// Phòng (room) Socket.IO: mỗi tài khoản 1 phòng riêng, mỗi đơn 1 phòng cho người đang mở đơn đó.
// userRoom(5) = 'user:5': phòng riêng của tài khoản 5 (mọi thiết bị đang đăng nhập tài khoản đó đều ở trong).
export const userRoom = (userId) => `user:${userId}`;
// requestRoom(12) = 'request:12': phòng của đơn 12 (app khách / thợ đang mở màn chi tiết đơn đó).
export const requestRoom = (requestId) => `request:${requestId}`;
// Phòng chung của văn phòng: socket có request.read.all hoặc request.manage (OFFICE_WORK_PERMISSIONS,
// xem realtime.gateway.js; mặc định MANAGER, OFFICE_STAFF).
export const OFFICE_ROOM = 'office';

/**
 * Điểm phát sự kiện realtime dùng chung cho mọi module.
 * Chưa gắn Socket.IO (test, script, lúc khởi động) thì mọi lệnh phát là no-op.
 * Sự kiện chỉ phát SAU KHI transaction commit: rollback thì app không nhận sự kiện "ma".
 */
export function createRealtimeHub() {
  let io = null;

  // context là transaction Sequelize -> chờ commit; không có transaction -> phát ngay.
  function afterCommit(context, fn) {
    const tx = context instanceof Transaction ? context : context?.transaction;
    if (tx instanceof Transaction) tx.afterCommit(fn);
    else fn();
  }

  return {
    // Gắn / gỡ server Socket.IO (gateway gắn lúc khởi động).
    attach(server) { io = server; },
    detach() { io = null; },
    // Phát tới mọi socket của 1 tài khoản.
    toUser(userId, event, payload, context) {
      if (!io || userId == null) return;
      afterCommit(context, () => io.to(userRoom(userId)).emit(event, payload));
    },
    // Phát tới người đang theo dõi 1 đơn (đã request:subscribe).
    toRequest(requestId, event, payload, context) {
      if (!io || requestId == null) return;
      afterCommit(context, () => io.to(requestRoom(requestId)).emit(event, payload));
    },
    // Phát tới phòng văn phòng.
    toOffice(event, payload, context) {
      if (!io) return;
      afterCommit(context, () => io.to(OFFICE_ROOM).emit(event, payload));
    },
    // Người dùng vừa mất quyền xem đơn (thợ trả việc / bị đổi): rời phòng đơn ngay sau commit, không chờ lượt
    // kiểm tra lại quyền định kỳ của gateway (tới 60 giây). Socket văn phòng (data.office) vẫn nghe mọi đơn.
    leaveRequest(userId, requestId, context) {
      if (!io || userId == null || requestId == null) return;
      afterCommit(context, () => io.in(userRoom(userId)).fetchSockets().then((sockets) => {
        for (const socket of sockets) {
          if (socket.data?.office) continue;
          socket.leave(requestRoom(requestId));
          socket.data?.requests?.delete(String(requestId));
        }
      }).catch((error) => log.warn('Could not remove sockets from request room', { userId, requestId, error: error.message })));
    },
  };
}

// realtimeHub: một hub duy nhất dùng chung toàn server (gateway gắn io vào, các module gọi để phát).
export const realtimeHub = createRealtimeHub();
