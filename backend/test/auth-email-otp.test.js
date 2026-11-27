// Xác thực email bằng OTP (auth.service: sendEmailVerificationOtp / verifyEmailOtp): không gửi mail thật, không cần DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createAuthService } from '../src/modules/auth/auth.service.js';
import { createApp } from '../src/app.js';
import { ActivitySink } from '../src/shared/logger/activity-sink.js';

// Mỗi test dùng user_id riêng: bộ lưu OTP nằm trong bộ nhớ của module, dùng chung giữa các service.
// mailer.deliver = kết quả của mailer giả (mặc định giống mailer thật khi SMTP nhận thư: { sent: true });
// đổi được giữa chừng để giả lập lần gửi sau bị lỗi.
let nextUserId = 900;
function setup({ email = 'khach@example.test', verified = false, deliver = async () => ({ sent: true }) } = {}) {
  const userId = String(nextUserId++);
  const sent = [];
  const marked = [];
  const mailer = { deliver };
  const users = {
    async getEmailVerificationStatus() { return email ? { email, email_verified: verified, username: 'khach' } : null; },
    async markEmailVerified(id) { marked.push(String(id)); return { email, email_verified: true }; },
  };
  const auth = createAuthService({
    transaction: (work) => work({}), repository: () => users,
    sendEmail: async (mail) => { sent.push(mail); return mailer.deliver(mail); },
  });
  const lastOtp = () => sent.at(-1).otp;
  return { auth, userId, sent, marked, lastOtp, mailer };
}
const wrongOf = (otp) => (otp === '000000' ? '111111' : '000000');

// Bắt các sự kiện log.auth (cùng nguồn với nhật ký thao tác của ADMIN) trong một test.
function captureAuthEvents(t) {
  const events = [];
  ActivitySink.attach((event) => { if (event.type === 'AUTH') events.push(event); });
  t.after(() => ActivitySink.detach());
  return events;
}
const actionsOf = (events, userId) => events.filter((e) => e.subject_id === userId).map((e) => e.action);

// Các kiểu "không gửi được": SMTP từ chối / lỗi mạng, chưa cấu hình SMTP, mailer không xác nhận, mailer ném lỗi.
const FAILURES = [
  ['SMTP từ chối (vd. 535 sai mật khẩu)', async () => ({ sent: false, reason: 'SEND_FAILED' }), 'SEND_FAILED'],
  ['chưa cấu hình SMTP', async () => ({ sent: false, reason: 'NO_SMTP_CREDENTIALS' }), 'NO_SMTP_CREDENTIALS'],
  ['mailer không xác nhận đã gửi', async () => undefined, 'NOT_CONFIRMED'],
  ['mailer ném lỗi', async () => { throw new TypeError('boom'); }, 'TypeError'],
];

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

test('Gửi OTP thành công: gửi tới đúng email của tài khoản (Gmail, Outlook, tên miền riêng), ghi EMAIL_VERIFICATION_SENT, mã dùng được', async (t) => {
  const events = captureAuthEvents(t);
  for (const email of ['khach.a@gmail.com', 'khach.b@outlook.com', 'khach.c@cong-ty-rieng.vn']) {
    const { auth, userId, sent, lastOtp } = setup({ email });
    assert.deepEqual(await auth.sendEmailVerificationOtp(userId), { email, email_verified: false, expires_in: 300 });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, email, 'người nhận là email của tài khoản, không cố định');
    assert.deepEqual(actionsOf(events, userId), ['EMAIL_VERIFICATION_SENT']);
    assert.equal((await auth.verifyEmailOtp(userId, { otp: lastOtp() })).email_verified, true);
  }
  assert.ok(!JSON.stringify(events).match(/\b\d{6}\b/), 'log không chứa mã OTP');
});

test('Gửi OTP thất bại: 503 EMAIL_DELIVERY_FAILED, không còn mã hợp lệ, không ghi EMAIL_VERIFICATION_SENT', async (t) => {
  const events = captureAuthEvents(t);
  for (const [label, deliver, reason] of FAILURES) {
    const { auth, userId, sent, lastOtp, marked } = setup({ deliver });
    const error = await auth.sendEmailVerificationOtp(userId).then(() => null, (e) => e);
    assert.equal(error?.status, 503, label);
    assert.equal(error.code, 'EMAIL_DELIVERY_FAILED', label);
    assert.equal(sent.length, 1, label);
    assert.ok(!error.message.includes(lastOtp()), `${label}: thông báo lỗi không chứa mã`);
    // Mã đã đưa cho mailer không dùng được (đã bị xóa), kể cả nhập đúng.
    await assert.rejects(auth.verifyEmailOtp(userId, { otp: lastOtp() }), { status: 400, code: 'OTP_EXPIRED' }, label);
    assert.equal(marked.length, 0, label);
    assert.deepEqual(actionsOf(events, userId), ['EMAIL_VERIFICATION_SEND_FAILED'], label);
    const failed = events.find((e) => e.subject_id === userId);
    assert.equal(failed.detail, reason, label);
    assert.ok(!failed.detail.includes(lastOtp()), `${label}: log không chứa mã`);
  }
});

test('Gửi lại thất bại sau một lần gửi thành công: mã trước đó cũng không còn hiệu lực', async (t) => {
  const events = captureAuthEvents(t);
  const { auth, userId, lastOtp, mailer } = setup();
  await auth.sendEmailVerificationOtp(userId);
  const first = lastOtp();
  mailer.deliver = async () => ({ sent: false, reason: 'SEND_FAILED' });
  await assert.rejects(auth.sendEmailVerificationOtp(userId), { status: 503, code: 'EMAIL_DELIVERY_FAILED' });
  await assert.rejects(auth.verifyEmailOtp(userId, { otp: first }), { status: 400, code: 'OTP_EXPIRED' });
  assert.deepEqual(actionsOf(events, userId), ['EMAIL_VERIFICATION_SENT', 'EMAIL_VERIFICATION_SEND_FAILED']);
});

test('HTTP POST /auth/email-verification/send: SMTP lỗi -> 503 EMAIL_DELIVERY_FAILED, không lộ mã; gửi được -> 200 EMAIL_OTP_SENT', async (t) => {
  const failing = setup({ deliver: async () => ({ sent: false, reason: 'SEND_FAILED' }) });
  const working = setup();
  const accounts = { ['aa'.repeat(32)]: failing.userId, ['bb'.repeat(32)]: working.userId };
  // Một authService phục vụ cả hai user: chuyển tới service của đúng user theo user_id.
  const byUser = { [failing.userId]: failing.auth, [working.userId]: working.auth };
  const authService = { sendEmailVerificationOtp: (userId) => byUser[String(userId)].sendEmailVerificationOtp(userId) };
  const sessionService = {
    async authenticate(token) {
      return { user_id: accounts[token], account_status: 'ACTIVE', role: { role_code: 'CUSTOMER' } };
    },
    async permissionsFor() { return []; },
  };
  const server = createApp({ authService, sessionService }).listen(0);
  t.after(() => server.close());
  await once(server, 'listening');
  const send = (token) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/email-verification/send`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
  });

  const bad = await send('aa'.repeat(32));
  const badBody = await bad.json();
  assert.equal(bad.status, 503);
  assert.equal(badBody.success, false);
  assert.equal(badBody.code, 'EMAIL_DELIVERY_FAILED');
  assert.equal(badBody.data, null);
  assert.ok(!JSON.stringify(badBody).includes(failing.lastOtp()), 'phản hồi không chứa mã');

  const ok = await send('bb'.repeat(32));
  const okBody = await ok.json();
  assert.equal(ok.status, 200);
  assert.equal(okBody.code, 'EMAIL_OTP_SENT');
  assert.deepEqual(okBody.data, { email: 'khach@example.test', email_verified: false, expires_in: 300 });
  assert.ok(!JSON.stringify(okBody).includes(working.lastOtp()), 'phản hồi không chứa mã');
});

test('Xác thực OTP: thiếu mã / mã không đủ 6 số -> 400 VALIDATION_ERROR', async () => {
  const { auth, userId } = setup();
  await assert.rejects(auth.verifyEmailOtp(userId, {}), { status: 400, code: 'VALIDATION_ERROR' });
  await assert.rejects(auth.verifyEmailOtp(userId, { otp: '12345' }), { status: 400, code: 'VALIDATION_ERROR' });
});
