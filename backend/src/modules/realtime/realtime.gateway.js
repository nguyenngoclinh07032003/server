import { Server } from 'socket.io';
import { logger } from '../../shared/utils/logger.js';
import { isAllowedOrigin } from '../auth/refresh-cookie.js';
import { createSessionService } from '../auth/session.service.js';
import { realtimeHub, userRoom, requestRoom, OFFICE_ROOM } from '../../shared/realtime/realtime-hub.js';
import { PERMISSIONS, defaultPermissionsForRole } from '../../shared/constants/permissions.js';
import { createRealtimeRepository } from './realtime.repository.js';

// Đi qua Caddy (/api/* -> backend) nên đường dẫn socket nằm dưới /api.
export const REALTIME_PATH = '/api/socket.io';
const REAUTH_MS = 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_.-]{1,2048}$/;
const ID_PATTERN = /^[1-9]\d{0,18}$/;

const log = logger.child('Realtime');

// Cùng luật với CORS HTTP: không có Origin (app native, server) hoặc Origin thuộc CORS_ORIGIN.
const originAllowed = (origin) => !origin || isAllowedOrigin(origin);

// Access token: handshake.auth.token (socket.io-client) hoặc header Authorization: Bearer.
function tokenOf(socket) {
  const fromAuth = socket.handshake.auth?.token;
  const fromHeader = (socket.handshake.headers.authorization ?? '').match(/^Bearer (.+)$/)?.[1];
  const token = fromAuth ?? fromHeader;
  return typeof token === 'string' && TOKEN_PATTERN.test(token) ? token : null;
}

// Người điều phối đơn (request.manage) nghe được mọi đơn: vào phòng office và subscribe đơn bất kỳ.
// Quyền lấy giống middleware authenticate (theo role hiện tại, đọc lại mỗi lần xác thực lại).
async function canManageRequests(sessionService, account) {
  const codes = typeof sessionService.permissionsFor === 'function'
    ? await sessionService.permissionsFor(account)
    : (Array.isArray(account.permissions) ? account.permissions : defaultPermissionsForRole(account.role?.role_code));
  return new Set(codes).has(PERMISSIONS.REQUEST_MANAGE);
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
 *  - Người có request.manage tự vào phòng office (nhận request:status / request:updated của mọi đơn)
 *    và subscribe được đơn bất kỳ; mất quyền thì rời phòng ở lần xác thực lại kế tiếp.
 *  - Mỗi reauthMs xác thực lại token (hết hạn / logout / khóa -> ngắt) và kiểm tra lại quyền các phòng đơn đang nghe.
 */
export function createRealtimeGateway(httpServer, {
  sessionService = createSessionService(),
  repository = createRealtimeRepository,
  hub = realtimeHub,
  reauthMs = REAUTH_MS,
} = {}) {
  const io = new Server(httpServer, {
    path: REALTIME_PATH,
    serveClient: false,
    cors: { origin: (origin, callback) => callback(null, originAllowed(origin)) },
    // CORS chỉ có tác dụng với trình duyệt qua polling; kiểm tra Origin ở đây cho cả websocket.
    allowRequest: (req, callback) => callback(null, originAllowed(req.headers.origin)),
  });

  io.use(async (socket, next) => {
    const token = tokenOf(socket);
    if (!token) return next(handshakeError('UNAUTHENTICATED', 'Please log in.'));
    try {
      socket.data.account = await sessionService.authenticate(token);
      socket.data.token = token;
      socket.data.requests = new Set();
      socket.data.office = await canManageRequests(sessionService, socket.data.account);
      return next();
    } catch (error) {
      const code = error.status === 503 ? 'SERVICE_UNAVAILABLE' : (error.code ?? 'UNAUTHENTICATED');
      log.warn('Socket handshake rejected', { code });
      return next(handshakeError(code, code === 'SERVICE_UNAVAILABLE' ? 'Service temporarily unavailable.' : 'Please log in.'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.data.account.user_id;
    socket.join(userRoom(userId));
    syncOfficeRoom(socket, socket.data.office);
    log.debug('Socket connected', { userId, office: socket.data.office });

    // Xác thực lại định kỳ; quyền nghe đơn có thể mất (thợ trả việc / bị đổi thợ) -> rời phòng.
    const timer = setInterval(async () => {
      try {
        const account = await sessionService.authenticate(socket.data.token);
        syncOfficeRoom(socket, await canManageRequests(sessionService, account));
      } catch (error) {
        socket.emit('session:expired', { code: error.code ?? 'UNAUTHENTICATED' });
        socket.disconnect(true);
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

    socket.on('request:unsubscribe', (payload, ack) => {
      const requestId = String(payload?.request_id ?? '');
      socket.leave(requestRoom(requestId));
      socket.data.requests.delete(requestId);
      if (typeof ack === 'function') ack({ ok: true });
    });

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
