import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import { createClient } from 'redis';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { createSessionService } from '../src/modules/auth/session.service.js';
import { createSessionRepository } from '../src/modules/auth/session.repository.js';
import { verifyPassword } from '../src/shared/utils/password.js';
import { buildVerificationEmailHtml } from '../src/shared/utils/mailer.js';

test('Email OTP: escape tên người nhận, không cho chèn HTML/link', () => {
  const html = buildVerificationEmailHtml({ fullName: '<a href="https://evil">bấm</a>', otp: '123456' });
  assert.ok(!html.includes('<a href="https://evil">'));
  assert.ok(html.includes('&lt;a href=&quot;https://evil&quot;&gt;bấm&lt;/a&gt;'));
  assert.ok(buildVerificationEmailHtml({ fullName: '  ', otp: '1' }).includes('Quý khách'));
});

// Repository phiên giả trong bộ nhớ, mô phỏng đúng hành vi Lua của consumePasswordReset.
function createFakeSessions() {
  const codes = new Map();
  const counters = new Map();
  const revoked = [];
  const limit = (name, max) => (key) => {
    const id = name + key;
    counters.set(id, (counters.get(id) ?? 0) + 1);
    return counters.get(id) <= max;
  };
  return {
    codes, revoked,
    allowPasswordResetRequest: limit('ip:', 5),
    allowPasswordResetForUser: limit('user:', 3),
    allowPasswordResetVerify: limit('verify:', 20),
    async savePasswordReset(userId, hash) { codes.set(String(userId), { hash, attempts: 0 }); },
    async consumePasswordReset(userId, hash, max) {
      const state = codes.get(String(userId));
      if (!state) return 0;
      if (state.hash === hash) { codes.delete(String(userId)); return 1; }
      state.attempts += 1;
      if (state.attempts >= max) { codes.delete(String(userId)); return -1; }
      return 0;
    },
    async revokeAll(userId) { revoked.push(String(userId)); return 1; },
    cleared: [],
    async clearLoginAttempts(idHashes, ipHash) { this.cleared.push({ idHashes, ipHash }); },
  };
}

async function startServer() {
  const sessions = createFakeSessions();
  const accounts = [
    { user_id: '7', username: 'khach1', email: 'khach1@example.test', account_status: 'ACTIVE', password_hash: 'old' },
    { user_id: '8', username: 'bikhoa', email: 'bikhoa@example.test', account_status: 'LOCKED', password_hash: 'old' },
    { user_id: '9', username: 'khongmail', email: null, account_status: 'ACTIVE', password_hash: 'old' },
  ];
  const emails = [];
  const users = {
    findCredentialsByIdentifier: async (identifier) =>
      accounts.find((a) => a.username === identifier || a.email === identifier) ?? null,
    findProfileByUserId: async (userId) => (userId === '7' ? { full_name: 'Nguyễn Văn Khách' } : null),
    updatePassword: async (userId, hash) => { accounts.find((a) => a.user_id === userId).password_hash = hash; },
  };
  // Transaction giả: lỗi thì khôi phục mật khẩu như rollback của PostgreSQL.
  const transaction = async (work) => {
    const snapshot = accounts.map((a) => a.password_hash);
    try {
      return await work({});
    } catch (error) {
      accounts.forEach((a, i) => { a.password_hash = snapshot[i]; });
      throw error;
    }
  };
  const sessionService = createSessionService({
    sessions,
    permissions: {},
    users,
    transaction,
    userRepository: () => users,
    sendResetEmail: async (mail) => { emails.push(mail); },
  });
  const server = createApp({ sessionService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/auth`;
  async function post(path, body, headers = {}) {
    const response = await fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie') };
  }
  // Email được gửi chạy nền; chờ một nhịp event loop để fake mailer nhận được.
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return { server, post, sessions, accounts, emails, flush };
}

const strongPassword = 'MatKhauMoi123!';

test('Quên mật khẩu: luôn trả cùng phản hồi, chỉ gửi mã cho tài khoản ACTIVE có email', async () => {
  const { server, post, emails, sessions, flush } = await startServer();
  try {
    const responses = [];
    for (const identifier of ['KHACH1', 'khongtontai', 'bikhoa', 'khongmail']) {
      responses.push(await post('/forgot-password', { identifier }));
    }
    await flush();
    for (const res of responses) {
      assert.equal(res.status, 200);
      assert.equal(res.body.code, 'PASSWORD_RESET_REQUESTED');
      assert.equal(res.body.data, null);
    }
    assert.deepEqual(responses.map((r) => r.body.message), Array(4).fill(responses[0].body.message));
    // Chỉ khach1 nhận email; mã không xuất hiện trong response, Redis chỉ lưu hash.
    assert.equal(emails.length, 1);
    assert.equal(emails[0].to, 'khach1@example.test');
    assert.match(emails[0].otp, /^\d{6}$/);
    assert.ok(!JSON.stringify(responses).includes(emails[0].otp));
    // Email chào bằng họ tên trong hồ sơ, không phải username.
    assert.equal(emails[0].fullName, 'Nguyễn Văn Khách');
    // Redis lưu HMAC có khóa bí mật, không phải mã thô hay SHA-256 tra ngược được.
    const stored = sessions.codes.get('7').hash;
    assert.notEqual(stored, emails[0].otp);
    assert.notEqual(stored, createHash('sha256').update(emails[0].otp).digest('hex'));
    assert.match(stored, /^[a-f0-9]{64}$/);

    assert.equal((await post('/forgot-password', {})).status, 400);
    assert.equal((await post('/forgot-password', { identifier: 'khach1', extra: 1 })).status, 400);
    // Origin lạ bị chặn như các tuyến auth khác.
    assert.equal((await post('/forgot-password', { identifier: 'khach1' }, { Origin: 'https://evil.example' })).status, 403);
  } finally {
    server.close();
  }
});

test('Quên mật khẩu: giới hạn theo IP và theo tài khoản', async () => {
  const { server, post, emails, flush } = await startServer();
  try {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await post('/forgot-password', { identifier: 'khach1' })).status);
    await flush();
    // 5 lần/IP rồi 429; trong 5 lần đó tài khoản chỉ nhận tối đa 3 email.
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
    assert.equal(emails.length, 3);
  } finally {
    server.close();
  }
});

test('Đặt lại mật khẩu: đúng mã thì đổi mật khẩu, thu hồi phiên, mã chỉ dùng một lần', async () => {
  const { server, post, emails, sessions, accounts, flush } = await startServer();
  try {
    await post('/forgot-password', { identifier: 'khach1@example.test' });
    await flush();
    const otp = emails[0].otp;
    const body = { identifier: 'khach1', otp, new_password: strongPassword, confirm_password: strongPassword };

    assert.equal((await post('/reset-password', { ...body, confirm_password: 'KhacNhau123!' })).status, 400);
    assert.equal((await post('/reset-password', { ...body, otp: '12345' })).status, 400);

    const ok = await post('/reset-password', body);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.code, 'PASSWORD_RESET');
    assert.match(ok.cookie, /hrmss_refresh=;/);
    assert.ok(await verifyPassword(strongPassword, accounts[0].password_hash));
    assert.deepEqual(sessions.revoked, ['7']);

    // Mở giới hạn login sai cho cả username và email của tài khoản (identifier đã băm, không lưu dạng thô).
    assert.equal(sessions.cleared.length, 1);
    assert.equal(sessions.cleared[0].idHashes.length, 2);
    assert.ok(sessions.cleared[0].idHashes.every((h) => /^[0-9a-f]{64}$/.test(h)));

    const reused = await post('/reset-password', body);
    assert.equal(reused.status, 400);
    assert.equal(reused.body.code, 'RESET_CODE_INVALID');
  } finally {
    server.close();
  }
});

test('Đặt lại mật khẩu: sai mã 5 lần thì hủy mã; tài khoản không hợp lệ trả cùng lỗi', async () => {
  const { server, post, emails, accounts, flush } = await startServer();
  try {
    await post('/forgot-password', { identifier: 'khach1' });
    await flush();
    const otp = emails[0].otp;
    const wrong = otp === '000000' ? '111111' : '000000';
    const attempt = (code) => post('/reset-password', {
      identifier: 'khach1', otp: code, new_password: strongPassword, confirm_password: strongPassword,
    });
    for (let i = 0; i < 4; i += 1) assert.equal((await attempt(wrong)).body.code, 'RESET_CODE_INVALID');
    const locked = await attempt(wrong);
    assert.equal(locked.status, 429);
    assert.equal(locked.body.code, 'RESET_CODE_LOCKED');
    // Mã đúng cũng không dùng được nữa sau khi đã bị hủy.
    assert.equal((await attempt(otp)).body.code, 'RESET_CODE_INVALID');
    assert.equal(accounts[0].password_hash, 'old');

    for (const identifier of ['khongtontai', 'bikhoa']) {
      const res = await post('/reset-password', {
        identifier, otp: '123456', new_password: strongPassword, confirm_password: strongPassword,
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.code, 'RESET_CODE_INVALID');
    }
  } finally {
    server.close();
  }
});

test('Đặt lại mật khẩu: Redis lỗi khi thu hồi phiên thì rollback, mật khẩu cũ giữ nguyên', async () => {
  const { server, post, emails, sessions, accounts, flush } = await startServer();
  try {
    await post('/forgot-password', { identifier: 'khach1' });
    await flush();
    sessions.revokeAll = async () => { throw new Error('redis down'); };
    const res = await post('/reset-password', {
      identifier: 'khach1', otp: emails[0].otp, new_password: strongPassword, confirm_password: strongPassword,
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'SESSION_UNAVAILABLE');
    assert.equal(accounts[0].password_hash, 'old');
  } finally {
    server.close();
  }
});

test('Đặt lại mật khẩu: không xóa được bộ đếm login sai thì vẫn trả 200 (mật khẩu đã đổi)', async () => {
  const { server, post, emails, sessions, accounts, flush } = await startServer();
  try {
    await post('/forgot-password', { identifier: 'khach1' });
    await flush();
    sessions.clearLoginAttempts = async () => { throw new Error('redis down'); };
    const res = await post('/reset-password', {
      identifier: 'khach1', otp: emails[0].otp, new_password: strongPassword, confirm_password: strongPassword,
    });
    assert.equal(res.status, 200);
    assert.ok(await verifyPassword(strongPassword, accounts[0].password_hash));
  } finally {
    server.close();
  }
});

test('Đặt lại mật khẩu: Redis lỗi thì trả 503, không bỏ qua kiểm tra', async () => {
  const sessionService = createSessionService({
    sessions: { allowPasswordResetVerify: async () => { throw new Error('redis down'); } },
    users: {}, permissions: {},
  });
  await assert.rejects(
    sessionService.resetPassword({ identifier: 'khach1', otp: '123456', new_password: strongPassword, confirm_password: strongPassword }),
    { status: 503, code: 'SESSION_UNAVAILABLE' },
  );
});

test('Redis thật: mã đặt lại lưu dạng hash, dùng một lần, sai đủ lượt thì hủy', { skip: process.env.REDIS_SESSION_TEST !== '1' }, async () => {
  const client = createClient({ url: env.REDIS_URL, socket: { reconnectStrategy: false, connectTimeout: 3000 } });
  client.on('error', () => {});
  await client.connect();
  const namespace = `hrmss-test:${randomBytes(12).toString('hex')}:`;
  const repository = createSessionRepository({ client, connect: async () => {}, namespace });
  const codeKey = namespace + 'hrmss:auth:password-reset:42';
  try {
    await repository.savePasswordReset('42', 'a'.repeat(64), 600);
    assert.ok((await client.ttl(codeKey)) > 0);
    assert.equal(await repository.consumePasswordReset('42', 'b'.repeat(64), 3), 0);
    assert.equal(await repository.consumePasswordReset('42', 'a'.repeat(64), 3), 1);
    assert.equal(await client.exists(codeKey), 0);
    assert.equal(await repository.consumePasswordReset('42', 'a'.repeat(64), 3), 0);

    await repository.savePasswordReset('42', 'a'.repeat(64), 600);
    assert.equal(await repository.consumePasswordReset('42', 'b'.repeat(64), 2), 0);
    assert.equal(await repository.consumePasswordReset('42', 'b'.repeat(64), 2), -1);
    assert.equal(await client.exists(codeKey), 0);
  } finally {
    for await (const key of client.scanIterator({ MATCH: namespace + '*', COUNT: 100 })) await client.del(key);
    await client.quit();
  }
});
