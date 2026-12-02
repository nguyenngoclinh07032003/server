// Kịch bản d: "bão" kết nối Socket.IO + Redis khởi động lại — kiểm tra xác thực lại hoãn (deferred re-auth).
// - Đăng nhập N khách (load_cust_*, mỗi người 1 IP qua X-Forwarded-For), mở N socket CÙNG LÚC.
// - Gateway xác thực lại mỗi 60 s. Script dừng container Redis ngay trước lượt xác thực lại đầu tiên (T+REDIS_STOP_AT s)
//   trong REDIS_DOWN_S giây -> lượt đó lỗi 503: mong đợi socket KHÔNG bị ngắt, KHÔNG nhận session:expired.
// - Sau khi Redis chạy lại, đăng xuất LOGOUT_USERS người -> lượt xác thực lại kế tiếp phải gửi session:expired + ngắt đúng họ.
// - Theo dõi tới T+OBSERVE_S giây rồi in bảng kết quả.
// Chạy: BASE_URL=http://127.0.0.1:5099 SEED_PASSWORD=... REDIS_CONTAINER=hrmss-qa-redis node backend/testing/socket-storm.mjs
// AN TOÀN: chỉ dừng/khởi động container có tên bắt đầu bằng "hrmss-qa-" (container test dùng một lần).
import { execFileSync } from 'node:child_process';
import { io } from 'socket.io-client';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:5000').replace(/\/$/, '');
const PASSWORD = process.env.SEED_PASSWORD || 'Hrmss@2026';
const N = Number(process.env.SOCKETS || 200);
const REDIS_CONTAINER = process.env.REDIS_CONTAINER || '';
const REDIS_STOP_AT = Number(process.env.REDIS_STOP_AT || 50);
const REDIS_DOWN_S = Number(process.env.REDIS_DOWN_S || 15);
const OBSERVE_S = Number(process.env.OBSERVE_S || 200);
const LOGOUT_USERS = Number(process.env.LOGOUT_USERS || 5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const user = (i) => `load_cust_${String(i).padStart(3, '0')}`;
const t0 = Date.now();
const ts = () => `T+${((Date.now() - t0) / 1000).toFixed(1)}s`;

if (REDIS_CONTAINER && !REDIS_CONTAINER.startsWith('hrmss-qa-')) throw new Error('REDIS_CONTAINER must be a throwaway hrmss-qa-* container');

async function login(i) {
  const res = await fetch(`${BASE}/api/v1/auth/mobile/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.200.${i >> 8}.${i & 255}` },
    body: JSON.stringify({ identifier: user(i), password: PASSWORD }),
  });
  const json = await res.json();
  if (res.status !== 200) throw new Error(`login ${user(i)} -> ${res.status}`);
  return json.data;
}

// Đăng nhập theo lô 25 để không đo nhầm chi phí Argon2 vào thời gian kết nối socket.
const sessions = [];
for (let i = 1; i <= N; i += 25) {
  sessions.push(...await Promise.all(Array.from({ length: Math.min(25, N - i + 1) }, (_, k) => login(i + k))));
}
console.log(`${ts()} logged in ${sessions.length} users`);

const stats = sessions.map(() => ({ connected: false, connects: 0, disconnects: [], expired: 0, connectMs: null, errors: [] }));
const sockets = [];
const connectStart = Date.now();
await Promise.all(sessions.map((s, idx) => new Promise((resolve) => {
  const socket = io(BASE, {
    path: '/api/socket.io', transports: ['websocket'], auth: { token: s.access_token },
    reconnection: true, reconnectionDelay: 1000, reconnectionDelayMax: 5000, timeout: 20000,
  });
  sockets.push(socket);
  const st = stats[idx];
  socket.on('connect', () => {
    st.connected = true; st.connects++;
    if (st.connectMs === null) st.connectMs = Date.now() - connectStart;
    resolve();
  });
  socket.on('connect_error', (err) => { st.errors.push(err?.data?.code || err.message); if (st.connects === 0 && st.errors.length > 3) resolve(); });
  socket.on('disconnect', (reason) => { st.connected = false; st.disconnects.push(`${ts()} ${reason}`); });
  socket.on('session:expired', () => { st.expired++; });
})));
const connectTimes = stats.map((s) => s.connectMs).filter((x) => x !== null).sort((a, b) => a - b);
const pct = (p) => connectTimes[Math.min(connectTimes.length - 1, Math.floor(connectTimes.length * p))];
console.log(`${ts()} connected ${connectTimes.length}/${N} sockets; connect ms p50=${pct(0.5)} p95=${pct(0.95)} max=${connectTimes.at(-1)}`);
const connectedAt = Date.now();

const snapshot = (label) => {
  const connected = stats.filter((s) => s.connected).length;
  const disc = stats.reduce((a, s) => a + s.disconnects.length, 0);
  const exp = stats.reduce((a, s) => a + s.expired, 0);
  console.log(`${ts()} [${label}] connected=${connected} disconnects=${disc} session:expired=${exp}`);
  return { label, connected, disconnects: disc, expired: exp };
};
const timeline = [snapshot('after connect')];

// Dừng Redis ngay trước lượt xác thực lại đầu tiên (60 s sau khi kết nối).
const since = () => (Date.now() - connectedAt) / 1000;
let redisRestarted = false;
if (REDIS_CONTAINER) {
  await sleep(Math.max(0, REDIS_STOP_AT - since()) * 1000);
  console.log(`${ts()} docker stop ${REDIS_CONTAINER}`);
  execFileSync('docker', ['stop', '-t', '1', REDIS_CONTAINER]);
  const httpDown = await fetch(`${BASE}/api/v1/auth/me`, { headers: { authorization: `Bearer ${sessions[0].access_token}` } });
  console.log(`${ts()} HTTP /auth/me while Redis down -> ${httpDown.status} (expect 503)`);
  timeline.push({ ...snapshot('redis down'), httpWhileDown: httpDown.status });
  await sleep(REDIS_DOWN_S * 1000);
  execFileSync('docker', ['start', REDIS_CONTAINER]);
  console.log(`${ts()} docker start ${REDIS_CONTAINER}`);
  redisRestarted = true;
  await sleep(3000);
  const httpUp = await fetch(`${BASE}/api/v1/auth/me`, { headers: { authorization: `Bearer ${sessions[0].access_token}` } });
  console.log(`${ts()} HTTP /auth/me after Redis restart -> ${httpUp.status} (expect 200; 401 if Redis lost the session data)`);
  timeline.push({ ...snapshot('redis back'), httpAfter: httpUp.status });
}

// Đăng xuất vài người: lượt xác thực lại kế tiếp phải gửi session:expired và ngắt đúng họ.
const loggedOut = [];
for (let k = 0; k < LOGOUT_USERS; k++) {
  const idx = N - 1 - k;
  const r = await fetch(`${BASE}/api/v1/auth/mobile/logout`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${sessions[idx].access_token}` },
    body: JSON.stringify({ refresh_token: sessions[idx].refresh_token }),
  });
  loggedOut.push({ idx, status: r.status });
}
console.log(`${ts()} logged out ${loggedOut.length} users: ${loggedOut.map((x) => x.status).join(',')}`);

while (since() < OBSERVE_S) {
  await sleep(10000);
  timeline.push(snapshot(`t=${Math.round(since())}s after connect`));
}

const outIdx = new Set(loggedOut.map((x) => x.idx));
const others = stats.filter((_, i) => !outIdx.has(i));
const outs = stats.filter((_, i) => outIdx.has(i));
const result = {
  sockets: N,
  connectedInitially: connectTimes.length,
  connectP95ms: pct(0.95),
  redisRestarted,
  othersStillConnected: others.filter((s) => s.connected).length,
  othersEverDisconnected: others.filter((s) => s.disconnects.length).length,
  othersSessionExpired: others.reduce((a, s) => a + s.expired, 0),
  othersReconnected: others.filter((s) => s.connects > 1).length,
  loggedOutGotExpired: outs.filter((s) => s.expired > 0).length,
  loggedOutDisconnected: outs.filter((s) => !s.connected).length,
};
console.table(timeline);
console.table([result]);
const sample = others.find((s) => s.disconnects.length);
if (sample) console.log('sample disconnect:', sample.disconnects, sample.errors.slice(-3));
const pass = result.connectedInitially === N && result.othersStillConnected === others.length
  && result.othersSessionExpired === 0 && result.loggedOutGotExpired === outs.length;
console.log(pass ? 'RESULT: PASS' : 'RESULT: FAIL');
for (const s of sockets) s.close();
process.exit(pass ? 0 : 1);
