// Xác thực email bằng OTP (auth.service: sendEmailVerificationOtp / verifyEmailOtp): không gửi mail thật, không cần DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthService } from '../src/modules/auth/auth.service.js';

// Mỗi test dùng user_id riêng: bộ lưu OTP nằm trong bộ nhớ của module, dùng chung giữa các service.
let nextUserId = 900;
function setup({ email = 'khach@example.test', verified = false } = {}) {
  const userId = String(nextUserId++);
  const sent = [];
  const marked = [];
  const users = {
    async getEmailVerificationStatus() { return email ? { email, email_verified: verified, username: 'khach' } : null; },
    async markEmailVerified(id) { marked.push(String(id)); return { email, email_verified: true }; },
  };
  const auth = createAuthService({
    transaction: (work) => work({}), repository: () => users, sendEmail: async (mail) => { sent.push(mail); },
  });
  const lastOtp = () => sent.at(-1).otp;
  return { auth, userId, sent, marked, lastOtp };
}
const wrongOf = (otp) => (otp === '000000' ? '111111' : '000000');

test('Gửi OTP: không có email -> 404; email đã xác thực -> không gửi; mã 6 số chỉ đi qua email, không trả trong API', async () => {
  const none = setup({ email: null });
  await assert.rejects(none.auth.sendEmailVerificationOtp(none.userId), { status: 404, code: 'EMAIL_NOT_FOUND' });

  const done = setup({ verified: true });
  assert.deepEqual(await done.auth.sendEmailVerificationOtp(done.userId), { email: 'khach@example.test', email_verified: true, expires_in: 0 });
  assert.equal(done.sent.length, 0);

  const { auth, userId, sent, lastOtp } = setup();
  const res = await auth.sendEmailVerificationOtp(userId);
  assert.deepEqual(res, { email: 'khach@example.test', email_verified: false, expires_in: 300 });
  assert.equal(sent[0].to, 'khach@example.test');
  assert.match(lastOtp(), /^\d{6}$/);
  assert.ok(!JSON.stringify(res).includes(lastOtp()));
});

test('Xác thực OTP: chưa gửi -> OTP_EXPIRED; sai -> OTP_INVALID; đúng -> đánh dấu đã xác thực; mã chỉ dùng một lần', async () => {
  const { auth, userId, marked, lastOtp } = setup();
  await assert.rejects(auth.verifyEmailOtp(userId, { otp: '123456' }), { status: 400, code: 'OTP_EXPIRED' });

  await auth.sendEmailVerificationOtp(userId);
  const otp = lastOtp();
  await assert.rejects(auth.verifyEmailOtp(userId, { otp: wrongOf(otp) }), { status: 400, code: 'OTP_INVALID' });
  assert.deepEqual(await auth.verifyEmailOtp(userId, { code: otp }), { email: 'khach@example.test', email_verified: true });
  assert.deepEqual(marked, [userId]);
  await assert.rejects(auth.verifyEmailOtp(userId, { otp }), { status: 400, code: 'OTP_EXPIRED' }, 'mã đã dùng');
});

test('Xác thực OTP: sai 5 lần thì lần thứ 6 bị khóa (429) dù nhập đúng, và mã bị hủy', async () => {
  const { auth, userId, marked, lastOtp } = setup();
  await auth.sendEmailVerificationOtp(userId);
  const otp = lastOtp();
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(auth.verifyEmailOtp(userId, { otp: wrongOf(otp) }), { code: 'OTP_INVALID' });
  }
  await assert.rejects(auth.verifyEmailOtp(userId, { otp }), { status: 429, code: 'OTP_TOO_MANY_ATTEMPTS' });
  await assert.rejects(auth.verifyEmailOtp(userId, { otp }), { status: 400, code: 'OTP_EXPIRED' }, 'phải xin mã mới');
  assert.equal(marked.length, 0);
});

test('Xác thực OTP: quá 5 phút thì hết hạn; gửi lại thì mã cũ hết dùng được', async (t) => {
  const { auth, userId, lastOtp } = setup();
  const realNow = Date.now;
  const start = realNow();
  t.mock.method(Date, 'now', () => start);
  await auth.sendEmailVerificationOtp(userId);
  const first = lastOtp();
  Date.now.mock.mockImplementation(() => start + 5 * 60 * 1000 + 1);
  await assert.rejects(auth.verifyEmailOtp(userId, { otp: first }), { status: 400, code: 'OTP_EXPIRED' });

  Date.now.mock.mockImplementation(() => start);
  await auth.sendEmailVerificationOtp(userId);
  const old = lastOtp();
  await auth.sendEmailVerificationOtp(userId);
  const latest = lastOtp();
  if (old !== latest) {
    await assert.rejects(auth.verifyEmailOtp(userId, { otp: old }), { code: 'OTP_INVALID' }, 'mã cũ bị ghi đè');
  }
  assert.equal((await auth.verifyEmailOtp(userId, { otp: latest })).email_verified, true);
});

test('Xác thực OTP: thiếu mã / mã không đủ 6 số -> 400 VALIDATION_ERROR', async () => {
  const { auth, userId } = setup();
  await assert.rejects(auth.verifyEmailOtp(userId, {}), { status: 400, code: 'VALIDATION_ERROR' });
  await assert.rejects(auth.verifyEmailOtp(userId, { otp: '12345' }), { status: 400, code: 'VALIDATION_ERROR' });
});
