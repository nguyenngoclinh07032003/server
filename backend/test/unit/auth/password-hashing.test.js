// Băm mật khẩu: Argon2id (mức OWASP) cho mật khẩu mới, vẫn nhận hash scrypt cũ và tự nâng cấp khi đăng nhập đúng.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, needsRehash } from '../../../src/shared/utils/password.js';
import { createSessionService } from '../../../src/modules/auth/session.service.js';

// Hash scrypt thật do code cũ tạo (scrypt$v1$32768$8$3), mật khẩu 'LegacyPass123!' — giống dữ liệu đang có trong DB.
const LEGACY = 'scrypt$v1$32768$8$3$8f3f2a4c0b1cf8e1429936e9aeb1fdcc$3c11ca33c96363df56bbeecafcff2376bb557a3a07ae2688bf0741434a966b97967d0dfc30f585b2fa275fabc2ba4267740dae61b8496baff60d1ce48ac5f2d7';

test('Hash scrypt cũ (đang có trong DB) vẫn đăng nhập được; sai mật khẩu -> false', async () => {
  assert.equal(await verifyPassword('LegacyPass123!', LEGACY), true);
  assert.equal(await verifyPassword('legacypass123!', LEGACY), false, 'phân biệt hoa thường');
  assert.equal(await verifyPassword(' LegacyPass123!', LEGACY), false, 'không trim');
});

test('Hash hỏng / tài khoản khóa không có mật khẩu (system: "!") -> false, không ném lỗi', async () => {
  for (const bad of ['!', '', 'scrypt$v1$16384$8$1$aa$bb', LEGACY.slice(0, -2), '$argon2id$v=19$m=19456,t=2,p=1$garbage', null, undefined]) {
    assert.equal(await verifyPassword('LegacyPass123!', bad), false, String(bad));
  }
  assert.equal(await verifyPassword(undefined, LEGACY), false);
});

test('Mật khẩu mới băm bằng Argon2id (19 MiB, t=2, p=1); kiểm đúng / sai; mỗi lần băm có salt riêng', async () => {
  const hash = await hashPassword('NewPass123!');
  assert.match(hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.ok(hash.length <= 255, 'vừa cột password_hash VARCHAR(255)');
  assert.equal(await verifyPassword('NewPass123!', hash), true);
  assert.equal(await verifyPassword('NewPass123?', hash), false);
  assert.notEqual(await hashPassword('NewPass123!'), hash);
});

test('needsRehash: hash scrypt cũ hoặc Argon2id khác tham số -> true; Argon2id đúng tham số -> false', async () => {
  assert.equal(needsRehash(LEGACY), true);
  assert.equal(needsRehash(await hashPassword('x1234567')), false);
  assert.equal(needsRehash('$argon2id$v=19$m=4096,t=3,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNo'), true);
  assert.equal(needsRehash('!'), false, 'không phải hash mật khẩu thì không đụng');
});

// Việc nâng cấp hash chạy nền sau khi login trả kết quả: chờ tối đa ~2 s cho tới khi điều kiện đúng.
const settle = async (done) => { for (let i = 0; i < 100 && !done(); i += 1) await new Promise((r) => setTimeout(r, 20)); };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Dịch vụ phiên với Redis / DB giả: đủ để chạy login.
function loginService(user, { failUpdate = false, slowUpdateMs = 0 } = {}) {
  const updates = [];
  const users = {
    async findCredentialsByIdentifier(id) { return id === user.username ? user : null; },
    async updateLastLogin() {},
    async updatePassword(userId, hash) {
      if (slowUpdateMs) await pause(slowUpdateMs);
      if (failUpdate) throw new Error('db down');
      updates.push([String(userId), hash]); user.password_hash = hash;
    },
  };
  const sessions = { async allowLogin() { return true; }, async releaseLoginAttempt() {}, async create() {} };
  const service = createSessionService({ sessions, users, jwtSecret: 'test-secret-'.padEnd(40, 'x') });
  return { service, updates };
}

test('Đăng nhập đúng với hash scrypt cũ: tự nâng cấp sang Argon2id; lần sau không băm lại; sai mật khẩu không nâng cấp', async () => {
  const user = { user_id: 7, username: 'khach1', password_hash: LEGACY, account_status: 'ACTIVE', role_code: 'CUSTOMER' };
  const { service, updates } = loginService(user);

  await assert.rejects(service.login({ identifier: 'khach1', password: 'WrongPass123!' }), { status: 401 });
  assert.equal(updates.length, 0, 'sai mật khẩu không đụng tới hash');

  const first = await service.login({ identifier: 'khach1', password: 'LegacyPass123!' });
  assert.ok(first.accessToken ?? first.access_token);
  await settle(() => updates.length === 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0][0], '7');
  assert.match(updates[0][1], /^\$argon2id\$/);
  assert.equal(await verifyPassword('LegacyPass123!', updates[0][1]), true, 'hash mới đúng mật khẩu cũ');

  await service.login({ identifier: 'khach1', password: 'LegacyPass123!' });
  await pause(200);
  assert.equal(updates.length, 1, 'đã là Argon2id thì không băm lại');
});

test('Nâng cấp hash lỗi (DB) thì vẫn cho đăng nhập; tài khoản không ACTIVE thì không nâng cấp', async () => {
  const user = { user_id: 8, username: 'khach2', password_hash: LEGACY, account_status: 'ACTIVE', role_code: 'CUSTOMER' };
  const failing = loginService(user, { failUpdate: true });
  assert.ok(await failing.service.login({ identifier: 'khach2', password: 'LegacyPass123!' }));
  await pause(200); // lỗi nền chỉ ghi log, không thành lỗi chưa bắt

  const locked = { user_id: 9, username: 'khach3', password_hash: LEGACY, account_status: 'LOCKED', role_code: 'CUSTOMER' };
  const { service, updates } = loginService(locked);
  await assert.rejects(service.login({ identifier: 'khach3', password: 'LegacyPass123!' }), { status: 403, code: 'ACCOUNT_LOCKED' });
  // Sai mật khẩu với tài khoản bị khóa: vẫn chỉ báo sai thông tin, không lộ trạng thái khóa.
  await assert.rejects(service.login({ identifier: 'khach3', password: 'WrongPass123!' }), { status: 401, code: 'UNAUTHENTICATED' });
  assert.equal(updates.length, 0);
});

test('Nâng cấp hash chạy nền: đăng nhập trả kết quả trước khi ghi hash mới xong', async () => {
  const user = { user_id: 10, username: 'khach4', password_hash: LEGACY, account_status: 'ACTIVE', role_code: 'CUSTOMER' };
  const { service, updates } = loginService(user, { slowUpdateMs: 300 });
  const result = await service.login({ identifier: 'khach4', password: 'LegacyPass123!' });
  assert.ok(result.accessToken ?? result.access_token);
  assert.equal(updates.length, 0, 'login đã xong trong khi hash mới chưa ghi');
  await settle(() => updates.length === 1);
  assert.match(updates[0][1], /^\$argon2id\$/);
});
