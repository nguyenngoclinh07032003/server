// Phiên đăng nhập cho app mobile: refresh token trong body (không cookie), luồng web giữ nguyên.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { AppError } from '../src/shared/utils/app-error.js';

const TOKEN = (c) => c.repeat(64);

// Session service giả: đăng nhập trả cặp token; refresh chỉ nhận đúng token đang sống rồi xoay vòng.
function fakeSessions() {
  const calls = [];
  let live = TOKEN('a');
  const pair = (refresh) => ({
    access_token: 'access.jwt.' + refresh.slice(0, 4), expires_in: 900,
    account: { user_id: 10, username: 'customer01', email: 'customer01@example.test', role: { role_code: 'CUSTOMER' } },
    refreshToken: refresh, refreshExpiresIn: 604800,
  });
  return {
    calls,
    async login(body, ip) {
      calls.push(['login', body.identifier, typeof ip]);
      if (body.password !== 'Customer123!') throw new AppError(401, 'INVALID_CREDENTIALS', 'Sai thông tin đăng nhập.');
      live = TOKEN('a');
      return pair(live);
    },
    async refresh(token) {
      calls.push(['refresh', token]);
      if (token !== live) throw new AppError(401, 'UNAUTHENTICATED', 'Phiên đăng nhập hết hạn.');
      live = live === TOKEN('a') ? TOKEN('b') : TOKEN('a');
      return pair(live);
    },
    async logoutRefresh(token) {
      calls.push(['logoutRefresh', token]);
      if (token !== live) throw new AppError(401, 'UNAUTHENTICATED', 'Phiên đăng nhập hết hạn.');
      live = null;
    },
    async authenticate() { throw new AppError(401, 'UNAUTHENTICATED', 'Vui lòng đăng nhập.'); },
  };
}

async function start(sessionService) {
  const server = createApp({ sessionService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/auth`;
  const post = async (path, body, headers = {}) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, cookie: r.headers.get('set-cookie'), body: await r.json() };
  };
  return { server, post };
}

test('App mobile: đăng nhập trả refresh_token trong body, không đặt cookie', async () => {
  const sessions = fakeSessions();
  const { server, post } = await start(sessions);
  try {
    const res = await post('/mobile/login', { identifier: 'customer01', password: 'Customer123!' });
    assert.equal(res.status, 200);
    assert.equal(res.cookie, null, 'không đặt cookie cho app');
    assert.deepEqual(Object.keys(res.body.data).sort(), ['access_token', 'account', 'expires_in', 'refresh_expires_in', 'refresh_token']);
    assert.equal(res.body.data.refresh_token, TOKEN('a'));
    assert.equal(res.body.data.refresh_expires_in, 604800);
    assert.equal((await post('/mobile/login', { identifier: 'customer01', password: 'sai' })).status, 401);
  } finally { server.close(); }
});

test('App mobile: làm mới bằng refresh_token trong body, xoay vòng token; token cũ / sai định dạng bị từ chối', async () => {
  const sessions = fakeSessions();
  const { server, post } = await start(sessions);
  try {
    const login = await post('/mobile/login', { identifier: 'customer01', password: 'Customer123!' });
    const first = await post('/mobile/refresh', { refresh_token: login.body.data.refresh_token });
    assert.equal(first.status, 200);
    assert.equal(first.cookie, null);
    assert.equal(first.body.data.refresh_token, TOKEN('b'), 'trả refresh token mới');
    assert.equal((await post('/mobile/refresh', { refresh_token: TOKEN('a') })).status, 401, 'token cũ đã bị thay');
    assert.equal((await post('/mobile/refresh', {})).status, 401);
    assert.equal((await post('/mobile/refresh', { refresh_token: 123 })).status, 401);
    // Chỉ đọc đúng trường refresh_token, không lấy token từ cookie.
    assert.deepEqual(sessions.calls.filter((c) => c[0] === 'refresh').map((c) => typeof c[1]), ['string', 'string', 'undefined', 'undefined']);
  } finally { server.close(); }
});

test('App mobile: đăng xuất bằng refresh_token; Origin lạ bị chặn; luồng web vẫn dùng cookie', async () => {
  const sessions = fakeSessions();
  const { server, post } = await start(sessions);
  try {
    const login = await post('/mobile/login', { identifier: 'customer01', password: 'Customer123!' });
    const out = await post('/mobile/logout', { refresh_token: login.body.data.refresh_token });
    assert.equal(out.status, 200);
    assert.equal((await post('/mobile/refresh', { refresh_token: login.body.data.refresh_token })).status, 401, 'đã đăng xuất');

    const evil = await post('/mobile/login', { identifier: 'customer01', password: 'Customer123!' }, { Origin: 'https://evil.example' });
    assert.equal(evil.status, 403);

    // Web: /auth/login giữ nguyên hợp đồng cũ (cookie HttpOnly, body không có refresh_token).
    const web = await post('/login', { identifier: 'customer01', password: 'Customer123!' });
    assert.equal(web.status, 200);
    assert.match(web.cookie ?? '', /HttpOnly/i);
    assert.equal('refresh_token' in web.body.data, false);
  } finally { server.close(); }
});
