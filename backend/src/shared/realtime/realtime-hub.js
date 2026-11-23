// Transaction: để nhận biết context truyền vào có phải transaction Sequelize không (chờ commit rồi mới phát).
import { Transaction } from 'sequelize';
// logger: ghi log có cấu trúc.
import { logger } from '../utils/logger.js';

// log: logger con gắn nhãn 'RealtimeHub'.
const log = logger.child('RealtimeHub');

// Phòng (room) Socket.IO: mỗi tài khoản 1 phòng riêng, mỗi đơn 1 phòng cho người đang mở đơn đó.
// userRoom(5) = 'user:5': phòng riêng của tài khoản 5 (mọi thiết bị đang đăng nhập tài khoản đó đều ở trong).
export const userRoom = (userId) => `user:${userId}`;
// requestRoom(12) = 'request:12': phòng của đơn 12 (app khách / thợ đang mở màn chi tiết đơn đó).
export const requestRoom = (requestId) => `request:${requestId}`;
// Phòng chung của nhân viên điều phối (quyền request.manage: mặc định MANAGER, OFFICE_STAFF).
export const OFFICE_ROOM = 'office';

/**
 * Điểm phát sự kiện realtime dùng chung cho mọi module.
 * Chưa gắn Socket.IO (test, script, lúc khởi động) thì mọi lệnh phát là no-op.
 * Sự kiện chỉ phát SAU KHI transaction commit: rollback thì app không nhận sự kiện "ma".
 */
export function createRealtimeHub() {
  // io: máy chủ Socket.IO; null = chưa gắn (realtime.gateway.js gắn khi server khởi động).
  let io = null;

  // context là transaction Sequelize -> chờ commit; không có transaction -> phát ngay.
  function afterCommit(context, fn) {
    // tx: chính context nếu nó là transaction, hoặc context.transaction (dạng object của repository/test).
    const tx = context instanceof Transaction ? context : context?.transaction;
    // Có transaction -> đăng ký fn chạy sau khi commit thành công (rollback thì fn không bao giờ chạy).
    if (tx instanceof Transaction) tx.afterCommit(fn);
    // Không có transaction -> dữ liệu đã lưu xong, phát luôn.
    else fn();
  }

  // Trả bộ hàm phát sự kiện; các module (notifier, dispatch, model...) gọi qua realtimeHub.
  return {
    // attach: gắn máy chủ Socket.IO vào hub (gọi từ realtime.gateway.js).
    attach(server) { io = server; },
    // detach: gỡ máy chủ khi tắt server; sau đó mọi lệnh phát thành không làm gì.
    detach() { io = null; },
    // toUser: gửi sự kiện cho một tài khoản (vd. thông báo mới hiện trên app của người đó).
    toUser(userId, event, payload, context) {
      // Chưa gắn Socket.IO hoặc thiếu userId -> bỏ qua.
      if (!io || userId == null) return;
      // Sau commit: phát event kèm payload vào phòng user:<id>.
      afterCommit(context, () => io.to(userRoom(userId)).emit(event, payload));
    },
    // toRequest: gửi sự kiện cho mọi người đang mở một đơn (vd. trạng thái đơn đổi, app tự cập nhật màn chi tiết).
    toRequest(requestId, event, payload, context) {
      // Chưa gắn Socket.IO hoặc thiếu requestId -> bỏ qua.
      if (!io || requestId == null) return;
      // Sau commit: phát vào phòng request:<id>.
      afterCommit(context, () => io.to(requestRoom(requestId)).emit(event, payload));
    },
    // toOffice: gửi sự kiện cho toàn bộ văn phòng (màn điều phối trên web tự làm mới).
    toOffice(event, payload, context) {
      // Chưa gắn Socket.IO -> bỏ qua.
      if (!io) return;
      // Sau commit: phát vào phòng 'office'.
      afterCommit(context, () => io.to(OFFICE_ROOM).emit(event, payload));
    },
    // Người dùng vừa mất quyền xem đơn (thợ trả việc / bị đổi): rời phòng đơn ngay sau commit, không chờ lượt
    // kiểm tra lại quyền định kỳ của gateway (tới 60 giây). Socket văn phòng (request.manage) vẫn nghe mọi đơn.
    leaveRequest(userId, requestId, context) {
      // Thiếu Socket.IO, userId hoặc requestId -> bỏ qua.
      if (!io || userId == null || requestId == null) return;
      // Sau commit: lấy mọi kết nối (thiết bị) của tài khoản đó rồi cho rời phòng đơn.
      afterCommit(context, () => io.in(userRoom(userId)).fetchSockets().then((sockets) => {
        // Duyệt từng kết nối của tài khoản.
        for (const socket of sockets) {
          // Kết nối của người văn phòng thì giữ nguyên (văn phòng được xem mọi đơn).
          if (socket.data?.office) continue;
          // Rời phòng request:<id> -> không nhận sự kiện của đơn này nữa.
          socket.leave(requestRoom(requestId));
          // Xóa đơn khỏi danh sách đơn kết nối này đang nghe (để lượt kiểm tra định kỳ không xét lại).
          socket.data?.requests?.delete(String(requestId));
        }
      // Lỗi khi lấy danh sách kết nối -> chỉ ghi cảnh báo, không làm hỏng nghiệp vụ đã commit.
      }).catch((error) => log.warn('Could not remove sockets from request room', { userId, requestId, error: error.message })));
    },
  };
}

// realtimeHub: một hub duy nhất dùng chung toàn server (gateway gắn io vào, các module gọi để phát).
export const realtimeHub = createRealtimeHub();
