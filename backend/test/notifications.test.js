import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createNotificationsService } from '../src/modules/notifications/notifications.service.js';
import { createNotifier } from '../src/modules/notifications/notifications.notifier.js';

const T = { C1: 'c1'.repeat(32), T1: 'b1'.repeat(32), STAFF: 'aa'.repeat(32) };
const accounts = {
  [T.C1]: { user_id: '10', role: { role_code: 'CUSTOMER' } },
  [T.T1]: { user_id: '30', role: { role_code: 'TECHNICIAN' } },
  [T.STAFF]: { user_id: '50', role: { role_code: 'OFFICE_STAFF' } },
};
const sessionService = { async authenticate(t) { if (accounts[t]) return accounts[t]; throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' }); } };

// Repo thông báo giả dùng chung cho notifier và service.
function notificationsStore() {
  const rows = [];
  let next = 1;
  const owners = { 1: '10' }; // request 1 thuộc khách user 10
  const techs = { 1: ['30'] }; // thợ 30 đang phụ trách đơn 1
  return {
    rows,
    repo: () => ({
      async insertMany(list) { for (const r of list) rows.push({ notification_id: String(next++), is_read: false, read_at: null, created_at: new Date(), ...r }); },
      async customerUserIdOfRequest(id) { return owners[id] ?? null; },
      async activeTechnicianIdsOfRequest(id) { return techs[id] ?? []; },
      async list({ recipientId, unreadOnly, page, limit }) {
        const mine = rows.filter((r) => r.recipient_id === String(recipientId) && (!unreadOnly || !r.is_read)).reverse();
        return { rows: mine.slice((page - 1) * limit, page * limit), count: mine.length };
      },
      async countUnread(uid) { return rows.filter((r) => r.recipient_id === String(uid) && !r.is_read).length; },
      async markRead(id, uid) { const r = rows.find((x) => x.notification_id === String(id) && x.recipient_id === String(uid)); if (!r) return 0; r.is_read = true; r.read_at = new Date(); return 1; },
      async markAllRead(uid) { let n = 0; for (const r of rows) if (r.recipient_id === String(uid) && !r.is_read) { r.is_read = true; n++; } return n; },
      async deleteOne(id, uid) {
        const index = rows.findIndex((r) => r.notification_id === String(id) && r.recipient_id === String(uid));
        if (index < 0) return 0;
        rows.splice(index, 1);
        return 1;
      },
      async deleteMany(uid, { readOnly = false } = {}) {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i].recipient_id === String(uid) && (!readOnly || rows[i].is_read)) rows.splice(i, 1);
        }
        return before - rows.length;
      },
    }),
  };
}

async function start() {
  const store = notificationsStore();
  const notifier = createNotifier(store.repo);
  const app = createApp({ sessionService, notificationsService: createNotificationsService({ repository: store.repo }) });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, path, token) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}` } });
    return { status: r.status, body: await r.json() };
  };
  return { server, call, store, notifier };
}

test('Thông báo: chỉ thấy của mình, đếm chưa đọc, đánh dấu đã đọc / tất cả; không đánh dấu được của người khác', async () => {
  const { server, call, notifier, store } = await start();
  try {
    const n = notifier({});
    await n.requestCustomer(1, { type: 'TECH_ASSIGNED', title: 'Đã có thợ nhận đơn', icon: '🧑‍🔧' });
    await n.requestTechnicians(1, { type: 'QUOTATION_APPROVED', title: 'Khách đã duyệt báo giá' });
    await n.users(['10', '10', null], { type: 'JOB_COMPLETED', title: 'Đơn đã hoàn thành' }, 1);
    assert.equal(store.rows.filter((r) => r.recipient_id === '10').length, 2, 'bỏ trùng và bỏ người nhận rỗng');

    const mine = await call('GET', '/notifications', T.C1);
    assert.equal(mine.status, 200);
    assert.equal(mine.body.data.items.length, 2);
    assert.equal(mine.body.data.unread_count, 2);
    assert.equal(mine.body.data.items[0].type, 'JOB_COMPLETED', 'mới nhất trước');
    assert.equal(mine.body.data.items[0].request_id, 1);

    const techId = store.rows.find((r) => r.recipient_id === '30').notification_id;
    assert.equal((await call('PATCH', `/notifications/${techId}/read`, T.C1)).status, 404, 'không đọc hộ người khác');
    const first = mine.body.data.items[1].notification_id;
    const read = await call('PATCH', `/notifications/${first}/read`, T.C1);
    assert.equal(read.body.data.unread_count, 1);
    assert.equal((await call('GET', '/notifications?unread_only=true', T.C1)).body.data.items.length, 1);
    assert.equal((await call('PATCH', '/notifications/read-all', T.C1)).body.data.updated, 1);
    assert.equal((await call('GET', '/notifications', T.C1)).body.data.unread_count, 0);
    assert.equal((await call('GET', '/notifications?limit=500', T.C1)).status, 400);
    assert.equal((await call('PATCH', '/notifications/abc/read', T.C1)).status, 400);
    // Văn phòng xem được thông báo của chính mình (cảnh báo tác vụ định kỳ), không thấy của người khác.
    const staff = await call('GET', '/notifications', T.STAFF);
    assert.equal(staff.status, 200);
    assert.equal(staff.body.data.items.length, 0);
  } finally { server.close(); }
});

test('Thông báo: xóa một thông báo, xóa đã đọc, xóa tất cả; không xóa được thông báo của người khác', async () => {
  const { server, call, notifier, store } = await start();
  try {
    const n = notifier({});
    await n.users(['10'], { type: 'NOTICE_READ', title: 'Đã đọc' });
    await n.users(['10'], { type: 'NOTICE_UNREAD', title: 'Chưa đọc' });
    await n.users(['10'], { type: 'NOTICE_ALL', title: 'Xóa cùng toàn bộ' });
    await n.users(['30'], { type: 'NOTICE_OTHER', title: 'Của tài khoản khác' });
    const mine = store.rows.filter((r) => r.recipient_id === '10');
    const readId = mine.find((r) => r.notification_type === 'NOTICE_READ').notification_id;
    const unreadId = mine.find((r) => r.notification_type === 'NOTICE_UNREAD').notification_id;
    const allId = mine.find((r) => r.notification_type === 'NOTICE_ALL').notification_id;
    const otherId = store.rows.find((r) => r.recipient_id === '30').notification_id;

    assert.equal((await call('PATCH', `/notifications/${readId}/read`, T.C1)).status, 200);
    assert.equal((await call('DELETE', `/notifications/${otherId}`, T.C1)).status, 404);
    assert.equal((await call('DELETE', '/notifications/not-an-id', T.C1)).status, 400);

    const deleteRead = await call('DELETE', '/notifications/read', T.C1);
    assert.equal(deleteRead.status, 200);
    assert.equal(deleteRead.body.code, 'NOTIFICATIONS_READ_DELETED');
    assert.equal(deleteRead.body.data.deleted, 1);
    assert.equal(deleteRead.body.data.unread_count, 2);

    const deleteOne = await call('DELETE', `/notifications/${unreadId}`, T.C1);
    assert.equal(deleteOne.status, 200);
    assert.equal(deleteOne.body.code, 'NOTIFICATION_DELETED');
    assert.equal(deleteOne.body.data.unread_count, 1);

    const deleteAll = await call('DELETE', '/notifications', T.C1);
    assert.equal(deleteAll.status, 200);
    assert.equal(deleteAll.body.code, 'NOTIFICATIONS_DELETED');
    assert.equal(deleteAll.body.data.deleted, 1);
    assert.equal((await call('DELETE', `/notifications/${allId}`, T.C1)).status, 404, 'đã xóa toàn bộ thông báo của người đang đăng nhập');
    assert.equal((await call('GET', '/notifications', T.T1)).body.data.items.length, 1, 'không xóa thông báo của tài khoản khác');
  } finally { server.close(); }
});
