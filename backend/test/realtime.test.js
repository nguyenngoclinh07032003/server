import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import { createRealtimeGateway, REALTIME_PATH, REAUTH_MAX_FAILURES, socketRequestAllowed } from '../src/modules/realtime/realtime.gateway.js';
import { createRealtimeHub } from '../src/shared/realtime/realtime-hub.js';
import { createNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';

const CUSTOMER = 'c3'.repeat(32);
const OTHER = 'd4'.repeat(32);
const STAFF = 'e5'.repeat(32);

// Phiên giả: 2 khách + 1 nhân viên văn phòng (request.manage); revoked chứa token đã bị thu hồi (logout / khóa).
function fakeSessions() {
  const accounts = {
    [CUSTOMER]: { user_id: '57' }, [OTHER]: { user_id: '58' },
    [STAFF]: { user_id: '70', permissions: ['request.manage'] },
  };
  const revoked = new Set();
  // unavailable = true: giả lập Redis lỗi (sessionService ném 503 SESSION_UNAVAILABLE).
  const state = { unavailable: false };
  return {
    revoked,
    accounts,
    state,
    async authenticate(token) {
      if (state.unavailable) throw Object.assign(new Error('x'), { status: 503, code: 'SESSION_UNAVAILABLE' });
      if (accounts[token] && !revoked.has(token)) return accounts[token];
      throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
}

async function start({ reauthMs = 60000, ...options } = {}) {
  const sessions = fakeSessions();
  // Khách 57 sở hữu đơn 9; khách 58 không có đơn nào.
  const access = { owners: new Map([['9', '57']]) };
  const hub = createRealtimeHub();
  const server = createServer();
  const gateway = createRealtimeGateway(server, {
    sessionService: sessions, hub, reauthMs, ...options,
    repository: () => ({ async canAccessRequest(userId, requestId) { return access.owners.get(String(requestId)) === String(userId); } }),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const clients = [];
  const client = (token, opts = {}) => {
    const socket = connect(url, { path: REALTIME_PATH, transports: ['websocket'], reconnection: false, auth: token ? { token } : {}, ...opts });
    clients.push(socket);
    return socket;
  };
  const stop = () => { clients.forEach((c) => c.close()); gateway.close(); server.close(); };
  return { client, hub, sessions, access, stop, url };
}

const connected = (socket) => new Promise((resolve, reject) => {
  socket.once('connect', resolve);
  socket.once('connect_error', reject);
});
const nextEvent = (socket, event, ms = 1000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`no ${event}`)), ms);
  socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
});

test('Realtime: không có token / token sai / Origin lạ bị từ chối khi bắt tay', async () => {
  const { client, stop } = await start();
  try {
    await assert.rejects(connected(client(null)), (e) => e.data?.code === 'UNAUTHENTICATED');
    await assert.rejects(connected(client('bad')), (e) => e.data?.code === 'UNAUTHENTICATED');
    await assert.rejects(connected(client('ff'.repeat(32))), (e) => e.data?.code === 'UNAUTHENTICATED');
    await assert.rejects(connected(client(CUSTOMER, { transports: ['polling'], extraHeaders: { origin: 'http://evil.example' } })));
  } finally { stop(); }
});

test('Realtime: app Android tự gửi Origin = địa chỉ chính server -> bắt tay được (cùng nguồn); Origin lạ qua websocket vẫn bị chặn', async () => {
  const { client, stop, url } = await start();
  try {
    // React Native (Android) gắn Origin = địa chỉ của chính server; trước 01/12/2026 bị 400 nên APK không có realtime.
    await connected(client(CUSTOMER, { extraHeaders: { origin: url } }));
    await assert.rejects(connected(client(CUSTOMER, { extraHeaders: { origin: 'http://evil.example' } })));
  } finally { stop(); }
  assert.equal(socketRequestAllowed({ headers: { host: 'server.hrmss.cyou', origin: 'https://server.hrmss.cyou' } }), true);
  assert.equal(socketRequestAllowed({ headers: { host: 'server.hrmss.cyou' } }), true, 'không có Origin (app native cũ, server)');
  assert.equal(socketRequestAllowed({ headers: { host: 'server.hrmss.cyou', origin: 'https://evil.example' } }), false);
  assert.equal(socketRequestAllowed({ headers: { host: 'server.hrmss.cyou', origin: 'https://server.hrmss.cyou.evil.example' } }), false);
  assert.equal(socketRequestAllowed({ headers: { origin: 'https://server.hrmss.cyou' } }), false, 'thiếu Host thì không đoán');
  assert.equal(socketRequestAllowed({ headers: { host: 'server.hrmss.cyou', origin: 'không-phải-url' } }), false);
});

test('Realtime: phòng riêng của tài khoản và phòng đơn chỉ cho chủ đơn', async () => {
  const { client, hub, stop } = await start();
  try {
    const owner = client(CUSTOMER);
    const other = client(OTHER);
    await Promise.all([connected(owner), connected(other)]);

    const own = nextEvent(owner, 'notification:new');
    hub.toUser('57', 'notification:new', { type: 'TEST' });
    assert.deepEqual(await own, { type: 'TEST' });

    assert.deepEqual(await other.emitWithAck('request:subscribe', { request_id: 9 }), { ok: false, code: 'FORBIDDEN', message: 'You do not have access to this request.' });
    assert.equal((await other.emitWithAck('request:subscribe', { request_id: 'x' })).code, 'VALIDATION_ERROR');
    assert.deepEqual(await owner.emitWithAck('request:subscribe', { request_id: 9 }), { ok: true });

    const leaked = nextEvent(other, 'request:updated', 300);
    const updated = nextEvent(owner, 'request:updated');
    hub.toRequest('9', 'request:updated', { request_id: 9 });
    assert.deepEqual(await updated, { request_id: 9 });
    await assert.rejects(leaked, /no request:updated/);

    await owner.emitWithAck('request:unsubscribe', { request_id: 9 });
    const afterLeave = nextEvent(owner, 'request:updated', 300);
    hub.toRequest('9', 'request:updated', { request_id: 9 });
    await assert.rejects(afterLeave, /no request:updated/);
  } finally { stop(); }
});

test('Realtime: xác thực lại định kỳ - phiên bị thu hồi thì ngắt, mất quyền đơn thì rời phòng', async () => {
  const { client, hub, sessions, access, stop } = await start({ reauthMs: 50 });
  try {
    const owner = client(CUSTOMER);
    await connected(owner);
    await owner.emitWithAck('request:subscribe', { request_id: 9 });

    access.owners.delete('9');
    await new Promise((r) => setTimeout(r, 120));
    const lost = nextEvent(owner, 'request:updated', 300);
    hub.toRequest('9', 'request:updated', { request_id: 9 });
    await assert.rejects(lost, /no request:updated/);

    const expired = nextEvent(owner, 'session:expired');
    const gone = nextEvent(owner, 'disconnect');
    sessions.revoked.add(CUSTOMER);
    assert.deepEqual(await expired, { code: 'UNAUTHENTICATED' });
    assert.equal(await gone, 'io server disconnect');
  } finally { stop(); }
});

test('Realtime: xác thực lại gặp 503 (Redis lỗi) thì giữ kết nối và thử lại; hết lỗi mà phiên bị thu hồi mới ngắt', async () => {
  // Trần lỗi liên tiếp đặt rất cao: test này chỉ xét việc giữ kết nối khi lỗi tạm thời (trần có test riêng).
  const { client, hub, sessions, stop } = await start({ reauthMs: 50, maxReauthFailures: 1000 });
  try {
    const owner = client(CUSTOMER);
    await connected(owner);
    await owner.emitWithAck('request:subscribe', { request_id: 9 });
    let expired = false;
    owner.on('session:expired', () => { expired = true; });

    sessions.state.unavailable = true;
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(expired, false);
    assert.equal(owner.connected, true);
    const kept = nextEvent(owner, 'request:updated');
    hub.toRequest('9', 'request:updated', { request_id: 9 });
    assert.deepEqual(await kept, { request_id: 9 });

    sessions.state.unavailable = false;
    const gone = nextEvent(owner, 'disconnect');
    sessions.revoked.add(CUSTOMER);
    assert.equal(await gone, 'io server disconnect');
    assert.equal(expired, true);
  } finally { stop(); }
});

test('Realtime: xác thực lại lỗi tạm thời 5 lần LIÊN TIẾP thì ngắt (không gửi session:expired); thành công xen giữa thì đếm lại', async () => {
  assert.equal(REAUTH_MAX_FAILURES, 5);
  const { client, sessions, stop } = await start({ reauthMs: 30 });
  // Kịch bản theo lượt xác thực lại (lượt 0 là bắt tay): lỗi 503 ở lượt 1–4, thành công lượt 5, rồi lỗi mãi từ lượt 6.
  let calls = 0;
  const authenticate = sessions.authenticate;
  sessions.authenticate = async (token) => {
    const n = calls++;
    if ((n >= 1 && n <= 4) || n >= 6) throw Object.assign(new Error('x'), { status: 503, code: 'SESSION_UNAVAILABLE' });
    return authenticate(token);
  };
  try {
    const owner = client(CUSTOMER);
    let expired = false;
    owner.on('session:expired', () => { expired = true; });
    await connected(owner);
    const gone = nextEvent(owner, 'disconnect', 2000);
    assert.equal(await gone, 'io server disconnect');
    // Bắt tay + 4 lỗi + 1 thành công (đếm về 0) + đúng 5 lỗi liên tiếp nữa = 11 lượt; 4 lỗi đầu chưa đủ để ngắt.
    assert.equal(calls, 11);
    assert.equal(expired, false);
  } finally { stop(); }
});

test('Realtime: leaveRequest đẩy người vừa mất quyền ra khỏi phòng đơn ngay, không chờ xác thực lại', async () => {
  const { client, hub, stop } = await start(); // reauth 60 giây: không kịp chạy trong test
  try {
    const owner = client(CUSTOMER);
    await connected(owner);
    await owner.emitWithAck('request:subscribe', { request_id: 9 });
    hub.leaveRequest('57', '9');
    await new Promise((r) => setTimeout(r, 50));
    const lost = nextEvent(owner, 'request:updated', 300);
    hub.toRequest('9', 'request:updated', { request_id: 9 });
    await assert.rejects(lost, /no request:updated/);
    // Vẫn ở phòng riêng của mình.
    const own = nextEvent(owner, 'notification:new');
    hub.toUser('57', 'notification:new', { type: 'X' });
    assert.deepEqual(await own, { type: 'X' });
  } finally { stop(); }
});

test('Realtime: notifier phát notification:new cho người nhận và request:updated cho phòng đơn + phòng office', async () => {
  const sent = [];
  const hub = {
    toUser: (userId, event, payload) => sent.push(['user', userId, event, payload]),
    toRequest: (requestId, event, payload) => sent.push(['request', requestId, event, payload]),
    toOffice: (event, payload) => sent.push(['office', event, payload]),
  };
  const repo = { async insertMany() {}, async customerUserIdOfRequest() { return '57'; } };
  await createNotifier(() => repo, hub)({}).requestCustomer('9', { type: 'TECH_ARRIVED', title: 'Thợ đã đến', body: 'b', icon: 'i' });
  assert.deepEqual(sent, [
    ['user', '57', 'notification:new', { type: 'TECH_ARRIVED', title: 'Thợ đã đến', body: 'b', icon: 'i', request_id: 9 }],
    ['request', '9', 'request:updated', { request_id: 9, type: 'TECH_ARRIVED' }],
    ['office', 'request:updated', { request_id: 9, type: 'TECH_ARRIVED' }],
  ]);
});

test('Realtime: nhân viên request.manage vào phòng office, subscribe được mọi đơn; khách không nghe phòng office', async () => {
  const { client, hub, stop } = await start();
  try {
    const staff = client(STAFF);
    const customer = client(CUSTOMER);
    await Promise.all([connected(staff), connected(customer)]);

    const leaked = nextEvent(customer, 'request:status', 300);
    const got = nextEvent(staff, 'request:status');
    hub.toOffice('request:status', { request_id: 9, new_status: 'ASSIGNED' });
    assert.deepEqual(await got, { request_id: 9, new_status: 'ASSIGNED' });
    await assert.rejects(leaked, /no request:status/);

    // Không phải chủ đơn / thợ được gán nhưng có request.manage -> vẫn subscribe được.
    assert.deepEqual(await staff.emitWithAck('request:subscribe', { request_id: 123 }), { ok: true });
    const room = nextEvent(staff, 'request:updated');
    hub.toRequest('123', 'request:updated', { request_id: 123 });
    assert.deepEqual(await room, { request_id: 123 });
  } finally { stop(); }
});

test('Realtime: mất quyền request.manage thì rời phòng office và phòng đơn ở lần xác thực lại', async () => {
  const { client, hub, sessions, stop } = await start({ reauthMs: 50 });
  try {
    const staff = client(STAFF);
    await connected(staff);
    await staff.emitWithAck('request:subscribe', { request_id: 123 });

    sessions.accounts[STAFF].permissions = [];
    await new Promise((r) => setTimeout(r, 120));
    const office = nextEvent(staff, 'request:status', 300);
    const room = nextEvent(staff, 'request:updated', 300);
    hub.toOffice('request:status', { request_id: 9 });
    hub.toRequest('123', 'request:updated', { request_id: 123 });
    await assert.rejects(office, /no request:status/);
    await assert.rejects(room, /no request:updated/);
  } finally { stop(); }
});

test('Realtime: ghi lịch sử trạng thái đơn thì phát request:status cho phòng đơn và phòng office', async () => {
  const { realtimeHub } = await import('../src/shared/realtime/realtime-hub.js');
  const { getModels } = await import('../src/db/sequelize.models.js');
  const emitted = [];
  realtimeHub.attach({ to: (room) => ({ emit: (event, payload) => emitted.push([room, event, payload]) }) });
  try {
    const { request_status_history: History } = getModels();
    const row = History.build({ request_id: 9, previous_status: 'RECEIVED', new_status: 'ASSIGNED', changed_at: new Date('2026-11-14T10:00:00Z') });
    await History.runHooks('afterCreate', row, {});
    const payload = { request_id: 9, previous_status: 'RECEIVED', new_status: 'ASSIGNED', changed_at: '2026-11-14T10:00:00.000Z' };
    assert.deepEqual(emitted, [['request:9', 'request:status', payload], ['office', 'request:status', payload]]);
  } finally { realtimeHub.detach(); }
});

test('Realtime: vị trí thợ chỉ phát cho đơn thợ đang trên đường tới, tắt chia sẻ thì không phát', async () => {
  const sent = [];
  const realtime = { toRequest: (requestId, event, payload) => sent.push([requestId, event, payload.latitude]) };
  const repo = {
    async onTheWayRequestIds() { return ['9']; },
    async upsertTechnicianLocation({ latitude, sharingEnabled }) {
      return { location_sharing_enabled: sharingEnabled, latitude: sharingEnabled ? latitude : null };
    },
  };
  const service = createTechnicianJobsService({ dispatch: noopDispatch, transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier, realtime });
  await service.updateLocation('54', { latitude: 21.03, longitude: 105.85 });
  assert.deepEqual(sent, [['9', 'technician:location', 21.03]]);
  await service.updateLocation('54', { latitude: 21.03, longitude: 105.85, location_sharing_enabled: false });
  assert.equal(sent.length, 1);
});

test('Realtime: trong transaction thì chỉ phát sau khi commit (rollback không phát)', async () => {
  const { Transaction } = await import('sequelize');
  const { sequelize } = await import('../src/config/sequelize.js');
  const emitted = [];
  const hub = createRealtimeHub();
  hub.attach({ to: (room) => ({ emit: (event) => emitted.push([room, event]) }) });

  // Không có transaction -> phát ngay.
  hub.toUser('57', 'notification:new', {}, {});
  assert.deepEqual(emitted, [['user:57', 'notification:new']]);

  // Có transaction -> chờ hook afterCommit (Sequelize chỉ chạy hook này khi COMMIT thành công).
  const tx = new Transaction(sequelize, {});
  hub.toRequest('9', 'request:updated', {}, tx);
  hub.toUser('57', 'notification:new', {}, { transaction: tx });
  assert.equal(emitted.length, 1, 'chưa commit thì chưa phát');
  for (const hook of tx._afterCommitHooks) await hook(tx);
  assert.deepEqual(emitted.slice(1), [['request:9', 'request:updated'], ['user:57', 'notification:new']]);
});
