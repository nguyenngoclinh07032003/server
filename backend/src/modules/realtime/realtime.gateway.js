import { Server } from 'socket.io';
import { logger } from '../../shared/utils/logger.js';
import { isAllowedOrigin } from '../auth/refresh-cookie.js';
import { createSessionService } from '../auth/session.service.js';
import { realtimeHub, userRoom, requestRoom, OFFICE_ROOM } from '../../shared/realtime/realtime-hub.js';
import { PERMISSIONS, OFFICE_WORK_PERMISSIONS } from '../../shared/constants/permissions.js';
import { loadPermissions } from '../../shared/middlewares/authenticate.js';
import { createRealtimeRepository } from './realtime.repository.js';
import { ID_PATTERN } from '../../shared/utils/validation.js';

// Đi qua Caddy (/api/* -> backend) nên đường dẫn socket nằm dưới /api.
export const REALTIME_PATH = '/api/socket.io';
// REAUTH_MS: cứ 60 giây kiểm tra lại token và quyền của mỗi kết nối.
const REAUTH_MS = 60 * 1000;
// REAUTH_MAX_FAILURES: số lần xác thực lại LIÊN TIẾP lỗi tạm thời (503 Redis lỗi, lỗi khác không phải 401) tối đa
// trước khi ngắt socket (~5 phút với REAUTH_MS). Không xác minh được phiên quá lâu thì không thể biết token đã bị thu hồi
// hay chưa, nên ngắt để người đã bị thu hồi không nhận sự kiện mãi; client tự kết nối lại (bắt tay xác thực lại từ đầu).
export const REAUTH_MAX_FAILURES = 5;
// TOKEN_PATTERN: token chỉ gồm chữ, số, _ . - và dài tối đa 2048 ký tự (chặn chuỗi rác trước khi kiểm tra).
const TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,2048}$/;
// ID_PATTERN: mã đơn phải là số dương tối đa 19 chữ số, không bắt đầu bằng 0.

// Logger con có nhãn 'Realtime'.
const log = logger.child('Realtime');

// Cùng luật với CORS HTTP: không có Origin (app native, server) hoặc Origin thuộc CORS_ORIGIN.
const originAllowed = (origin) => !origin || isAllowedOrigin(origin);

/**
 * Bắt tay socket (cả websocket lẫn polling): Origin hợp lệ theo originAllowed, HOẶC cùng host với chính server.
 * App Android (React Native) luôn tự gắn Origin = địa chỉ của chính server (wss://server… -> https://server…) và
 * không bỏ được; địa chỉ API không nằm trong CORS_ORIGIN nên trước 01/12/2026 mọi kết nối realtime từ APK bị 400.
 * Cùng host là cùng nguồn: trang web ở nơi khác không giả được Origin này. Không thêm địa chỉ cứng nào.
 */
export function socketRequestAllowed(req) {
  const origin = req?.headers?.origin;
  if (originAllowed(origin)) return true;
  const host = String(req?.headers?.host ?? '').toLowerCase();
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// Access token: handshake.auth.token (socket.io-client) hoặc header Authorization: Bearer.
function tokenOf(socket) {
  const fromAuth = socket.handshake.auth?.token;
  const fromHeader = (socket.handshake.headers.authorization ?? '').match(/^Bearer (.+)$/)?.[1];
  const token = fromAuth ?? fromHeader;
  return typeof token === 'string' && TOKEN_PATTERN.test(token) ? token : null;
}

// Người điều phối đơn (request.manage hoặc request.read_all — OFFICE_WORK_PERMISSIONS) nghe được mọi đơn:
// vào phòng office và subscribe đơn bất kỳ.
// Quyền nạp giống middleware authenticate (theo role hiện tại, đọc lại mỗi lần xác thực lại).
async function canManageRequests(sessionService, account) {
  const granted = await loadPermissions(sessionService, account);
  return OFFICE_WORK_PERMISSIONS.some((code) => granted.includes(code));
}

// Vào / rời phòng office theo quyền hiện tại.
function syncOfficeRoom(socket, allowed) {
  socket.data.office = allowed;
  if (allowed) socket.join(OFFICE_ROOM);
  else socket.leave(OFFICE_ROOM);
}

// Lỗi handshake trả cho client qua connect_error: err.message + err.data.code (giống mã lỗi HTTP).
function handshakeError(code, message) {
  return Object.assign(new Error(message), { data: { code } });
}

/**
 * Kênh realtime Socket.IO gắn vào HTTP server của API.
 *  - Xác thực bằng chính sessionService của HTTP (JWT + Redis blacklist); Redis lỗi -> từ chối.
 *  - Mỗi tài khoản tự vào phòng user:<id>; vào phòng request:<id> qua 'request:subscribe' sau khi kiểm tra quyền.
 *  - Người có request.manage / request.read_all tự vào phòng office (nhận request:status / request:updated của mọi đơn)
 *    và subscribe được đơn bất kỳ; mất quyền thì rời phòng ở lần xác thực lại kế tiếp.
 *  - Mỗi reauthMs xác thực lại token (hết hạn / logout / khóa -> session:expired + ngắt; lỗi tạm thời liên tiếp
 *    maxReauthFailures lần -> chỉ ngắt) và kiểm tra lại quyền các phòng đơn đang nghe.
 */
export function createRealtimeGateway(httpServer, {
  sessionService = createSessionService(),
  repository = createRealtimeRepository,
  hub = realtimeHub,
  reauthMs = REAUTH_MS,
  maxReauthFailures = REAUTH_MAX_FAILURES,
} = {}) {
  const io = new Server(httpServer, {
    path: REALTIME_PATH,
    serveClient: false,
    cors: { origin: (origin, callback) => callback(null, originAllowed(origin)) },
    // CORS chỉ có tác dụng với trình duyệt qua polling; kiểm tra Origin ở đây cho cả websocket.
    allowRequest: (req, callback) => callback(null, socketRequestAllowed(req)),
  });

  // Middleware handshake: xác thực token, lưu account/token vào socket.data và xác định quyền phòng office.
  io.use(async (socket, next) => {
    const token = tokenOf(socket);
    if (!token) return next(handshakeError('UNAUTHENTICATED', 'Please log in.'));
    try {
      socket.data.account = await sessionService.authenticate(token);
      socket.data.token = token;
      socket.data.requests = new Set();
      // Số lần xác thực lại lỗi tạm thời liên tiếp (về 0 khi xác thực lại thành công).
      socket.data.reauthFailures = 0;
      socket.data.office = await canManageRequests(sessionService, socket.data.account);
      return next();
    } catch (error) {
      const code = error.status === 503 ? 'SERVICE_UNAVAILABLE' : (error.code ?? 'UNAUTHENTICATED');
      log.warn('Socket handshake rejected', { code });
      return next(handshakeError(code, code === 'SERVICE_UNAVAILABLE' ? 'Service temporarily unavailable.' : 'Please log in.'));
    }
  });

  // Socket đã qua handshake: vào phòng user, phòng office (nếu có quyền) và đăng ký các sự kiện.
  io.on('connection', (socket) => {
    const userId = socket.data.account.user_id;
    socket.join(userRoom(userId));
    syncOfficeRoom(socket, socket.data.office);
    log.debug('Socket connected', { userId, office: socket.data.office });

    // Xác thực lại định kỳ; quyền nghe đơn có thể mất (thợ trả việc / bị đổi thợ) -> rời phòng.
    // Lưu ý: lỗi DB khi kiểm tra lại quyền cũng làm socket rời phòng đơn (an toàn trước).
    const timer = setInterval(async () => {
      try {
        const account = await sessionService.authenticate(socket.data.token);
        syncOfficeRoom(socket, await canManageRequests(sessionService, account));
        socket.data.reauthFailures = 0;
      } catch (error) {
        // Chỉ 401 (token hết hạn / bị thu hồi / tài khoản bị khóa) mới là phiên hết hạn thật -> ngắt.
        // 503 (Redis lỗi) hoặc lỗi tạm thời khác: giữ kết nối, bỏ qua lượt này và thử lại ở lần kế tiếp;
        // lỗi liên tiếp maxReauthFailures lần thì ngắt (không phát session:expired).
        if (error?.status === 401) {
          socket.emit('session:expired', { code: error.code ?? 'UNAUTHENTICATED' });
          socket.disconnect(true);
          return;
        }
        socket.data.reauthFailures += 1;
        const meta = { userId, code: error?.code ?? 'UNKNOWN', status: error?.status, failures: socket.data.reauthFailures };
        // Lỗi kéo dài: ngắt KHÔNG gửi session:expired (client không đăng xuất), chỉ kết nối lại khi dịch vụ ổn.
        if (socket.data.reauthFailures >= maxReauthFailures) {
          log.warn('Socket disconnected after repeated re-auth failures', meta);
          socket.disconnect(true);
          return;
        }
        log.warn('Socket re-auth deferred', meta);
        return;
      }
      for (const requestId of socket.data.requests) {
        try {
          if (socket.data.office || await repository().canAccessRequest(userId, requestId)) continue;
        } catch (error) {
          log.error('Socket room re-check failed', error);
        }
        socket.leave(requestRoom(requestId));
        socket.data.requests.delete(requestId);
      }
    }, reauthMs);
    timer.unref?.();

    // Xin nghe phòng của một đơn ({ request_id }); trả qua ack { ok, code?, message? }.
    socket.on('request:subscribe', async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const requestId = String(payload?.request_id ?? '');
      if (!ID_PATTERN.test(requestId)) return reply({ ok: false, code: 'VALIDATION_ERROR', message: 'Invalid request ID.' });
      try {
        if (!socket.data.office && !await repository().canAccessRequest(userId, requestId)) {
          return reply({ ok: false, code: 'FORBIDDEN', message: 'You do not have access to this request.' });
        }
      } catch (error) {
        log.error('Socket subscribe failed', error);
        return reply({ ok: false, code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable.' });
      }
      socket.join(requestRoom(requestId));
      socket.data.requests.add(requestId);
      return reply({ ok: true });
    });

    // Rời phòng của một đơn; luôn ack { ok: true }.
    socket.on('request:unsubscribe', (payload, ack) => {
      const requestId = String(payload?.request_id ?? '');
      socket.leave(requestRoom(requestId));
      socket.data.requests.delete(requestId);
      if (typeof ack === 'function') ack({ ok: true });
    });

    // Ngắt kết nối: dừng hẹn giờ xác thực lại.
    socket.on('disconnect', () => {
      clearInterval(timer);
      log.debug('Socket disconnected', { userId });
    });
  });

  hub.attach(io);
  return {
    io,
    // Ngắt mọi socket để HTTP server đóng được khi tắt tiến trình.
    close() {
      hub.detach();
      io.disconnectSockets(true);
    },
  };
}
