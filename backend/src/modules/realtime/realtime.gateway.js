// Server của Socket.IO: kênh kết nối giữ mở liên tục để server chủ động đẩy sự kiện xuống app/web.
import { Server } from 'socket.io';
// Logger chung của backend.
import { logger } from '../../shared/utils/logger.js';
// isAllowedOrigin: kiểm tra địa chỉ web (Origin) có nằm trong danh sách CORS_ORIGIN được phép không.
import { isAllowedOrigin } from '../auth/refresh-cookie.js';
// createSessionService: dịch vụ phiên đăng nhập (kiểm tra token JWT + Redis), dùng chung với API HTTP.
import { createSessionService } from '../auth/session.service.js';
// realtimeHub: điểm phát sự kiện dùng chung; userRoom/requestRoom: tạo tên phòng "user:<id>", "request:<id>"; OFFICE_ROOM: phòng "office".
import { realtimeHub, userRoom, requestRoom, OFFICE_ROOM } from '../../shared/realtime/realtime-hub.js';
// OFFICE_WORK_PERMISSIONS: quyền của văn phòng (request.read.all, request.manage); PERMISSIONS hiện chưa dùng trong file này.
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
// loadPermissions: lấy danh sách mã quyền của tài khoản (giống middleware authenticate của HTTP).
import { loadPermissions } from '../../shared/middlewares/authenticate.js';
// Tầng truy vấn kiểm tra quyền nghe phòng của một đơn.
import { createRealtimeRepository } from './realtime.repository.js';

// Đi qua Caddy (/api/* -> backend) nên đường dẫn socket nằm dưới /api.
export const REALTIME_PATH = '/api/socket.io';
// REAUTH_MS: cứ 60 giây kiểm tra lại token và quyền của mỗi kết nối.
const REAUTH_MS = 60 * 1000;
// TOKEN_PATTERN: token chỉ gồm chữ, số, _ . - và dài tối đa 2048 ký tự (chặn chuỗi rác trước khi kiểm tra).
const TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,2048}$/;
// ID_PATTERN: mã đơn phải là số dương tối đa 19 chữ số, không bắt đầu bằng 0.
const ID_PATTERN = /^[1-9]\d{0,18}$/;

// Logger con có nhãn 'Realtime'.
const log = logger.child('Realtime');

// Cùng luật với CORS HTTP: không có Origin (app native, server) hoặc Origin thuộc CORS_ORIGIN.
const originAllowed = (origin) => !origin || isAllowedOrigin(origin);

// Access token: handshake.auth.token (socket.io-client) hoặc header Authorization: Bearer.
function tokenOf(socket) {
  // fromAuth: token app gửi trong gói bắt tay (auth: { token }).
  const fromAuth = socket.handshake.auth?.token;
  // fromHeader: token lấy từ header "Authorization: Bearer <token>" (nếu có).
  const fromHeader = (socket.handshake.headers.authorization ?? '').match(/^Bearer (.+)$/)?.[1];
  // token: ưu tiên token trong auth, không có thì lấy từ header.
  const token = fromAuth ?? fromHeader;
  // Chỉ chấp nhận chuỗi đúng mẫu; sai thì null (coi như chưa đăng nhập).
  return typeof token === 'string' && TOKEN_PATTERN.test(token) ? token : null;
}

// Người điều phối đơn (request.manage) nghe được mọi đơn: vào phòng office và subscribe đơn bất kỳ.
// Quyền nạp giống middleware authenticate (theo role hiện tại, đọc lại mỗi lần xác thực lại).
async function canManageRequests(sessionService, account) {
  // granted: danh sách mã quyền hiện tại của tài khoản.
  const granted = await loadPermissions(sessionService, account);
  // true nếu có ít nhất một quyền văn phòng.
  return OFFICE_WORK_PERMISSIONS.some((code) => granted.includes(code));
}

// Vào / rời phòng office theo quyền hiện tại.
function syncOfficeRoom(socket, allowed) {
  // Ghi nhớ trên kết nối là có quyền văn phòng hay không (dùng khi subscribe đơn).
  socket.data.office = allowed;
  // Có quyền -> vào phòng office để nhận sự kiện của mọi đơn.
  if (allowed) socket.join(OFFICE_ROOM);
  // Mất quyền -> rời phòng office.
  else socket.leave(OFFICE_ROOM);
}

// Lỗi handshake trả cho client qua connect_error: err.message + err.data.code (giống mã lỗi HTTP).
function handshakeError(code, message) {
  // Tạo Error có message và gắn thêm data.code để app biết lý do bị từ chối.
  return Object.assign(new Error(message), { data: { code } });
}

/**
 * Kênh realtime Socket.IO gắn vào HTTP server của API.
 *  - Xác thực bằng chính sessionService của HTTP (JWT + Redis blacklist); Redis lỗi -> từ chối.
 *  - Mỗi tài khoản tự vào phòng user:<id>; vào phòng request:<id> qua 'request:subscribe' sau khi kiểm tra quyền.
 *  - Người có request.manage tự vào phòng office (nhận request:status / request:updated của mọi đơn)
 *    và subscribe được đơn bất kỳ; mất quyền thì rời phòng ở lần xác thực lại kế tiếp.
 *  - Mỗi reauthMs xác thực lại token (hết hạn / logout / khóa -> ngắt) và kiểm tra lại quyền các phòng đơn đang nghe.
 */
export function createRealtimeGateway(httpServer, {
  // Dịch vụ phiên đăng nhập (test có thể truyền bản giả).
  sessionService = createSessionService(),
  // Hàm tạo repository kiểm tra quyền nghe đơn.
  repository = createRealtimeRepository,
  // Điểm phát sự kiện dùng chung, sẽ được gắn io bên dưới.
  hub = realtimeHub,
  // Chu kỳ xác thực lại (mili-giây).
  reauthMs = REAUTH_MS,
} = {}) {
  // io: máy chủ Socket.IO chạy chung cổng với HTTP server của API.
  const io = new Server(httpServer, {
    // Đường dẫn kết nối socket (app phải dùng đúng path này).
    path: REALTIME_PATH,
    // Không phát file thư viện client socket.io.js (app tự có thư viện).
    serveClient: false,
    // CORS cho trình duyệt: chỉ cho Origin hợp lệ.
    cors: { origin: (origin, callback) => callback(null, originAllowed(origin)) },
    // CORS chỉ có tác dụng với trình duyệt qua polling; kiểm tra Origin ở đây cho cả websocket.
    allowRequest: (req, callback) => callback(null, originAllowed(req.headers.origin)),
  });

  // Middleware bắt tay: chạy một lần khi app mở kết nối, kiểm tra đăng nhập trước khi cho vào.
  io.use(async (socket, next) => {
    // token: access token app gửi lên.
    const token = tokenOf(socket);
    // Không có token hợp lệ -> từ chối, yêu cầu đăng nhập.
    if (!token) return next(handshakeError('UNAUTHENTICATED', 'Please log in.'));
    // Thử xác thực token.
    try {
      // Tài khoản đã xác thực (token hợp lệ, phiên còn trong Redis, tài khoản ACTIVE).
      socket.data.account = await sessionService.authenticate(token);
      // Lưu token để xác thực lại định kỳ.
      socket.data.token = token;
      // Tập các mã đơn mà kết nối này đang nghe.
      socket.data.requests = new Set();
      // Có quyền văn phòng hay không.
      socket.data.office = await canManageRequests(sessionService, socket.data.account);
      // Cho kết nối đi tiếp.
      return next();
    } catch (error) {
      // code: Redis/DB lỗi (503) -> SERVICE_UNAVAILABLE; lỗi khác dùng mã lỗi có sẵn hoặc UNAUTHENTICATED.
      const code = error.status === 503 ? 'SERVICE_UNAVAILABLE' : (error.code ?? 'UNAUTHENTICATED');
      // Ghi cảnh báo (chỉ ghi mã lỗi, không ghi token).
      log.warn('Socket handshake rejected', { code });
      // Từ chối kết nối kèm thông điệp phù hợp.
      return next(handshakeError(code, code === 'SERVICE_UNAVAILABLE' ? 'Service temporarily unavailable.' : 'Please log in.'));
    }
  });

  // Khi một kết nối đã qua bước bắt tay.
  io.on('connection', (socket) => {
    // userId: id tài khoản của kết nối này.
    const userId = socket.data.account.user_id;
    // Vào phòng riêng user:<id> để nhận thông báo của chính mình.
    socket.join(userRoom(userId));
    // Vào phòng office nếu có quyền văn phòng.
    syncOfficeRoom(socket, socket.data.office);
    // Ghi log mức debug để theo dõi khi phát triển.
    log.debug('Socket connected', { userId, office: socket.data.office });

    // Xác thực lại định kỳ; quyền nghe đơn có thể mất (thợ trả việc / bị đổi thợ) -> rời phòng.
    // timer: bộ hẹn giờ chạy lặp mỗi reauthMs.
    const timer = setInterval(async () => {
      // Kiểm tra lại token và quyền văn phòng.
      try {
        // account: tài khoản sau khi xác thực lại (lỗi nếu token hết hạn / đã đăng xuất / bị khóa).
        const account = await sessionService.authenticate(socket.data.token);
        // Cập nhật phòng office theo quyền mới nhất.
        syncOfficeRoom(socket, await canManageRequests(sessionService, account));
      } catch (error) {
        // Báo app phiên đã hết để app đăng nhập lại / làm mới token.
        socket.emit('session:expired', { code: error.code ?? 'UNAUTHENTICATED' });
        // Ngắt kết nối hẳn.
        socket.disconnect(true);
        // Dừng lượt kiểm tra này.
        return;
      }
      // Kiểm tra lại từng phòng đơn đang nghe.
      for (const requestId of socket.data.requests) {
        // Thử kiểm tra quyền.
        try {
          // Văn phòng, hoặc vẫn còn quyền với đơn -> giữ phòng, sang đơn tiếp theo.
          if (socket.data.office || await repository().canAccessRequest(userId, requestId)) continue;
        } catch (error) {
          // Lỗi DB khi kiểm tra thì ghi log; để an toàn vẫn cho rời phòng ở dưới.
          log.error('Socket room re-check failed', error);
        }
        // Rời phòng của đơn không còn quyền.
        socket.leave(requestRoom(requestId));
        // Xóa đơn khỏi danh sách đang nghe.
        socket.data.requests.delete(requestId);
      }
    }, reauthMs);
    // unref: bộ hẹn giờ không giữ tiến trình Node sống khi server tắt.
    timer.unref?.();

    // App xin nghe sự kiện của một đơn (vd. mở màn chi tiết đơn / theo dõi thợ).
    // payload: { request_id }; ack: hàm app truyền để nhận kết quả trả lời.
    socket.on('request:subscribe', async (payload, ack) => {
      // reply: hàm trả lời; app không truyền ack thì dùng hàm rỗng để không lỗi.
      const reply = typeof ack === 'function' ? ack : () => {};
      // requestId: mã đơn app gửi, đổi về chuỗi.
      const requestId = String(payload?.request_id ?? '');
      // Mã đơn sai mẫu -> trả lỗi dữ liệu.
      if (!ID_PATTERN.test(requestId)) return reply({ ok: false, code: 'VALIDATION_ERROR', message: 'Invalid request ID.' });
      // Kiểm tra quyền nghe đơn.
      try {
        // Không phải văn phòng và không có quyền với đơn (không phải khách/thợ của đơn) -> từ chối.
        if (!socket.data.office && !await repository().canAccessRequest(userId, requestId)) {
          // Trả lỗi cấm.
          return reply({ ok: false, code: 'FORBIDDEN', message: 'You do not have access to this request.' });
        }
      } catch (error) {
        // Lỗi DB -> ghi log và báo dịch vụ tạm thời không dùng được.
        log.error('Socket subscribe failed', error);
        // Trả lỗi 503 dạng mã.
        return reply({ ok: false, code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable.' });
      }
      // Đủ quyền -> vào phòng request:<id>.
      socket.join(requestRoom(requestId));
      // Ghi nhớ để định kỳ kiểm tra lại quyền.
      socket.data.requests.add(requestId);
      // Trả lời thành công.
      return reply({ ok: true });
    });

    // App thôi nghe một đơn (vd. rời màn chi tiết đơn).
    socket.on('request:unsubscribe', (payload, ack) => {
      // requestId: mã đơn cần rời, đổi về chuỗi.
      const requestId = String(payload?.request_id ?? '');
      // Rời phòng của đơn.
      socket.leave(requestRoom(requestId));
      // Xóa khỏi danh sách đang nghe.
      socket.data.requests.delete(requestId);
      // Có ack thì trả lời thành công.
      if (typeof ack === 'function') ack({ ok: true });
    });

    // Khi kết nối bị ngắt (app đóng, mất mạng...).
    socket.on('disconnect', () => {
      // Dừng bộ hẹn giờ xác thực lại để không chạy thừa.
      clearInterval(timer);
      // Ghi log mức debug.
      log.debug('Socket disconnected', { userId });
    });
  });

  // Gắn io vào hub để các module khác (notifier, dispatch...) phát được sự kiện.
  hub.attach(io);
  // Trả về cho server.js.
  return {
    // io: máy chủ Socket.IO (dùng khi cần).
    io,
    // Ngắt mọi socket để HTTP server đóng được khi tắt tiến trình.
    close() {
      // Gỡ io khỏi hub: từ giờ các lệnh phát sự kiện không làm gì.
      hub.detach();
      // Ngắt toàn bộ kết nối đang mở.
      io.disconnectSockets(true);
    },
  };
}
