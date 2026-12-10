import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createSessionService } from '../src/modules/auth/session.service.js';

// TC-SEC-017: giới hạn tải ảnh theo tài khoản dùng đúng cấu hình thật trong session.service (upload: 60 lần / 600 giây).
// Bộ đếm Redis được thay bằng bộ đếm trong bộ nhớ cùng ngữ nghĩa allowAttempt (đếm theo key, chặn khi vượt limit).
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const tokens = { C1: 'c1'.repeat(32), C2: 'c2'.repeat(32) };
const accounts = {
  [tokens.C1]: { user_id: '10', role: { role_code: 'CUSTOMER' } },
  [tokens.C2]: { user_id: '20', role: { role_code: 'CUSTOMER' } },
};

test('Tải ảnh: lần thứ 61 trong 10 phút của cùng tài khoản bị 429, không vào tới service; tài khoản khác đếm riêng', async (t) => {
  const counters = new Map();
  const windows = [];
  const sessions = {
    async allowUserAction(action, userId, limit, windowSeconds) {
      windows.push({ action, limit, windowSeconds });
      const key = `${action}:${userId}`;
      const next = (counters.get(key) || 0) + 1;
      counters.set(key, next);
      return next <= limit;
    },
  };
  const realLimits = createSessionService({ sessions });
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
    allowUserAction: realLimits.allowUserAction,
  };
  let serviceCalls = 0;
  const uploadsService = {
    async upload() {
      serviceCalls += 1;
      return { attachment: { attachment_id: String(serviceCalls), image_url: null } };
    },
  };
  const server = createApp({ sessionService, uploadsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/v1/uploads`;
  const upload = async (token) => {
    const form = new FormData();
    form.append('request_id', '1');
    form.append('file', new Blob([JPEG]), 'photo.jpg');
    const r = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
    return { status: r.status, body: await r.json() };
  };

  const statuses = [];
  for (let i = 0; i < 60; i += 1) statuses.push((await upload(tokens.C1)).status);
  assert.deepEqual([...new Set(statuses)], [201], '60 lần đầu đều được nhận');

  const blocked = await upload(tokens.C1);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.success, false);
  assert.equal(blocked.body.code, 'TOO_MANY_REQUESTS');
  assert.equal(serviceCalls, 60, 'lần bị chặn không vào tới service');

  assert.equal((await upload(tokens.C2)).status, 201, 'tài khoản khác đếm riêng');
  assert.deepEqual(windows[0], { action: 'upload', limit: 60, windowSeconds: 600 });
});
