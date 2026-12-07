import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createApp } from '../src/app.js';
import { createUploadsService } from '../src/modules/uploads/uploads.service.js';
import { createImageStorage } from '../src/shared/utils/image-storage.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 2)]);
const TEXT = Buffer.from('<script>alert(1)</script> day khong phai anh, chi la van ban');

// ---------------- HTTP ----------------
const tokens = { C1: 'c1'.repeat(32), C2: 'c2'.repeat(32), T1: 'b1'.repeat(32), T2: 'b2'.repeat(32), T3: 'b3'.repeat(32), STAFF: 'aa'.repeat(32) };
const accounts = {
  [tokens.C1]: { user_id: '10', role: { role_code: 'CUSTOMER' } },
  [tokens.C2]: { user_id: '20', role: { role_code: 'CUSTOMER' } },
  [tokens.T1]: { user_id: '30', role: { role_code: 'TECHNICIAN' } },
  [tokens.T2]: { user_id: '40', role: { role_code: 'TECHNICIAN' } },
  [tokens.STAFF]: { user_id: '50', role: { role_code: 'OFFICE_STAFF' } },
  [tokens.T3]: { user_id: '60', role: { role_code: 'TECHNICIAN' } },
};

function fakeRepo() {
  const requests = { 1: { request_id: '1', request_status: 'RECEIVED', user: '10', visits: ['100'] }, 2: { request_id: '2', request_status: 'CANCELLED_BY_CUSTOMER', user: '10', visits: [] },
    3: { request_id: '3', request_status: 'COMPLETED', user: '10', visits: [] } };
  const assignments = {
    500: { assignment_id: '500', visit_id: '100', technician_id: '30', assignment_status: 'ACTIVE' },
    501: { assignment_id: '501', visit_id: '101', technician_id: '30', assignment_status: 'ENDED' },
    // Thợ 60 đã trả việc đơn 1 -> không còn xem ảnh khách của đơn.
    502: { assignment_id: '502', visit_id: '100', technician_id: '60', assignment_status: 'CANCELLED' },
  };
  const rows = [];
  return {
    rows,
    async findCustomerRequest(id, userId) { const r = requests[id]; return r && r.user === String(userId) ? r : null; },
    async findTechnicianAssignment(id, techId) { const a = assignments[id]; return a && a.technician_id === String(techId) ? a : null; },
    async findVisitRequestId(visitId) { const r = Object.values(requests).find((x) => x.visits.includes(String(visitId))); return r ? { request_id: r.request_id } : null; },
    async technicianHasVisit(techId, visitId) { return Object.values(assignments).some((a) => a.technician_id === String(techId) && a.visit_id === String(visitId)); },
    async technicianOnRequest(techId, requestId) {
      const visits = requests[requestId]?.visits || [];
      return Object.values(assignments).some((a) => a.technician_id === String(techId) && visits.includes(a.visit_id) && a.assignment_status !== 'CANCELLED');
    },
    async lockOwner() {},
    async countAttachments({ requestId, visitId }) { return rows.filter((r) => (requestId ? r.request_id === requestId : r.visit_id === visitId)).length; },
    async insertAttachment(f) { const row = { attachment_id: String(rows.length + 1), uploaded_at: new Date(), ...f }; rows.push(row); return row; },
    async findAttachmentById(id) { return rows.find((r) => r.attachment_id === String(id)) || null; },
    async deleteAttachment(id) { rows.splice(rows.findIndex((r) => r.attachment_id === String(id)), 1); },
    async listAttachments({ requestId, visitId, customerOnly }) {
      if (requestId && customerOnly) return rows.filter((r) => r.request_id === requestId);
      const visits = requestId ? requests[requestId].visits : [];
      return rows.filter((r) => (requestId ? (r.request_id === requestId || visits.includes(r.visit_id)) : r.visit_id === visitId));
    },
  };
}

function fakeStorage() {
  const calls = [];
  const destroyed = [];
  return {
    calls,
    destroyed,
    async saveImage(buffer, folder) {
      calls.push({ buffer, folder });
      const id = String(calls.length).padStart(12, '0');
      return { storage_key: `${folder}/00000000-0000-4000-8000-${id}.webp`, mime_type: 'image/webp', file_size: buffer.length };
    },
    async remove(key) { destroyed.push(key); },
  };
}

async function start({ maxBytes, mediaDir, storage = fakeStorage(), legacyStorage } = {}) {
  const repo = fakeRepo();
  const uploadsService = createUploadsService({
    transaction: (w) => w({}), repository: () => repo, storage, legacyStorage,
    ...(maxBytes ? { maxBytes } : {}),
  });
  const sessionService = {
    async authenticate(token) {
      if (accounts[token]) return accounts[token];
      throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const server = createApp({ sessionService, uploadsService, mediaDir }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/uploads`;
  const upload = async (token, fields, file = JPEG, name = 'photo.jpg') => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    if (file) form.append('file', new Blob([file]), name);
    const r = await fetch(base, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: form });
    return { status: r.status, body: await r.json() };
  };
  const get = async (token, path) => {
    const r = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
    return { status: r.status, body: await r.json() };
  };
  return { server, base, repo, storage, upload, get };
}

test('Uploads: API đang chạy chỉ trả URL cho ảnh lưu trên VPS', async (t) => {
  const { server, repo, get } = await start({
    legacyStorage: { deliveryUrl: () => 'https://legacy.example.test/photo.jpg' },
  });
  t.after(() => server.close());
  await repo.insertAttachment({ request_id: '1', storage_reference: 'cloudinary:v123/hrmss/requests/1/old.jpg' });
  const result = await get(tokens.C1, '/1');
  assert.equal(result.status, 200);
  assert.equal(result.body.data.attachment.image_url, null);
});

test('Uploads: lưu WebP đã thu nhỏ trên VPS và chỉ phục vụ ảnh qua URL có chữ ký', async (t) => {
  const mediaDir = await mkdtemp(path.join(tmpdir(), 'hrmss-attachments-'));
  t.after(() => rm(mediaDir, { recursive: true, force: true }));
  const { server, base, repo, upload } = await start({ mediaDir, storage: createImageStorage({ rootDir: mediaDir }) });
  t.after(() => server.close());
  const source = await sharp({
    create: { width: 2400, height: 1200, channels: 3, background: 'blue' },
  }).png().toBuffer();
  const result = await upload(tokens.C1, { request_id: '1' }, source, 'evidence.png');
  assert.equal(result.status, 201);
  const attachment = result.body.data.attachment;
  const url = new URL(attachment.image_url);
  assert.equal(url.origin, new URL(base).origin);
  assert.equal(attachment.mime_type, 'image/webp');
  const image = await fetch(url);
  assert.equal(image.status, 200);
  assert.match(image.headers.get('cache-control'), /no-store/);
  const bytes = Buffer.from(await image.arrayBuffer());
  const metadata = await sharp(bytes).metadata();
  assert.deepEqual([metadata.format, metadata.width, metadata.height], ['webp', 1600, 800]);
  assert.equal(attachment.file_size, bytes.length);
  assert.equal(repo.rows[0].file_size, bytes.length);
  assert.equal((await fetch(new URL('/api/v1/media/' + repo.rows[0].storage_reference, url))).status, 404);
  const unsigned = new URL(url.pathname, url);
  assert.equal((await fetch(unsigned)).status, 404);
  const tampered = new URL(url);
  tampered.searchParams.set('expires', String(Number(url.searchParams.get('expires')) + 60));
  assert.equal((await fetch(tampered)).status, 404);

  const deleted = await fetch(`${base}/${attachment.attachment_id}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${tokens.C1}` },
  });
  assert.equal(deleted.status, 200);
  assert.equal((await fetch(url)).status, 404);
});

test('Uploads: khách tải ảnh vào đơn của mình; nhận dạng ảnh theo nội dung, không theo đuôi file', async () => {
  const { server, storage, upload } = await start();
  try {
    const res = await upload(tokens.C1, { request_id: '1', description: 'Máy kêu to <script>x</script>' }, PNG, 'anh.jpg');
    assert.equal(res.status, 201);
    assert.equal(res.body.code, 'ATTACHMENT_UPLOADED');
    const a = res.body.data.attachment;
    assert.equal(a.request_id, 1);
    assert.equal(a.visit_id, null);
    assert.equal(a.evidence_type, null);
    assert.equal(a.mime_type, 'image/webp');
    assert.match(a.image_url, /\/api\/v1\/attachment-media\/attachments\/requests\/1\//);
    assert.ok(!('storage_reference' in a));
    assert.ok(!a.description.includes('<script>'));
    assert.equal(storage.calls[0].folder, 'attachments/requests/1');
  } finally { server.close(); }
});

test('Uploads: chặn đơn của khách khác, đơn đã hủy, evidence_type của khách, file không phải ảnh, thiếu file', async () => {
  const { server, storage, upload, base } = await start();
  try {
    assert.equal((await upload(tokens.C2, { request_id: '1' })).body.code, 'REQUEST_NOT_FOUND');
    assert.equal((await upload(tokens.C1, { request_id: '2' })).body.code, 'REQUEST_CLOSED');
    // Đơn đã hoàn thành cũng chỉ đọc (cùng luật với sửa/xóa ảnh).
    const done = await upload(tokens.C1, { request_id: '3' });
    assert.equal(done.status, 409);
    assert.equal(done.body.code, 'REQUEST_CLOSED');
    const ev = await upload(tokens.C1, { request_id: '1', evidence_type: 'AFTER_REPAIR' });
    assert.equal(ev.status, 400);
    const txt = await upload(tokens.C1, { request_id: '1' }, TEXT, 'virus.jpg');
    assert.equal(txt.status, 415);
    assert.equal(txt.body.code, 'UNSUPPORTED_FILE_TYPE');
    assert.equal((await upload(tokens.C1, { request_id: '1' }, null)).status, 400);
    assert.equal((await upload(tokens.C1, { request_id: '1', job_id: '500' })).status, 400);
    assert.equal((await upload(tokens.C1, { request_id: '1', hacker: 'x' })).status, 400);
    const json = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${tokens.C1}`, 'Content-Type': 'application/json' }, body: '{"request_id":"1"}' });
    assert.equal(json.status, 415);
    assert.equal(storage.calls.length, 0, 'không lưu file của yêu cầu bị chặn');
  } finally { server.close(); }
});

test('Uploads: chặn chưa đăng nhập, sai vai trò, 2 file, ảnh quá lớn', async () => {
  const { server, upload, base } = await start({ maxBytes: 40 });
  try {
    assert.equal((await upload(null, { request_id: '1' })).status, 401);
    assert.equal((await upload(tokens.STAFF, { request_id: '1' })).status, 403);
    const big = await upload(tokens.C1, { request_id: '1' });
    assert.equal(big.status, 413);
    assert.equal(big.body.code, 'FILE_TOO_LARGE');
    const form = new FormData();
    form.append('request_id', '1');
    form.append('file', new Blob([JPEG]), 'a.jpg');
    form.append('file', new Blob([JPEG]), 'b.jpg');
    const two = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${tokens.C1}` }, body: form });
    assert.equal(two.status, 400);
  } finally { server.close(); }
});

test('Uploads: thợ tải ảnh trước/sau vào việc của mình; khách chủ đơn xem được, người khác không', async () => {
  const { server, upload, get } = await start();
  try {
    const before = await upload(tokens.T1, { job_id: '500', evidence_type: 'BEFORE_REPAIR' });
    assert.equal(before.status, 201);
    assert.equal(before.body.data.attachment.visit_id, 100);
    assert.equal(before.body.data.attachment.evidence_type, 'BEFORE_REPAIR');
    assert.equal((await upload(tokens.T2, { job_id: '500' })).body.code, 'JOB_NOT_FOUND');
    assert.equal((await upload(tokens.T1, { job_id: '501' })).body.code, 'JOB_NOT_ACTIVE');
    assert.equal((await upload(tokens.T1, { request_id: '1' })).status, 400);

    await upload(tokens.C1, { request_id: '1' });
    const id = before.body.data.attachment.attachment_id;
    assert.equal((await get(tokens.C1, `/${id}`)).status, 200);
    assert.equal((await get(tokens.T1, `/${id}`)).status, 200);
    assert.equal((await get(tokens.C2, `/${id}`)).status, 404);
    assert.equal((await get(tokens.T2, `/${id}`)).status, 404);
    assert.equal((await get(tokens.C1, '/abc')).status, 400);

    // Khách xem theo đơn: thấy cả ảnh mình gửi lẫn ảnh thợ chụp ở lần sửa.
    const list = await get(tokens.C1, '/?request_id=1');
    assert.equal(list.status, 200);
    assert.equal(list.body.data.items.length, 2);
    assert.equal((await get(tokens.C2, '/?request_id=1')).status, 404);
    const techList = await get(tokens.T1, '/?job_id=500');
    assert.equal(techList.body.data.items.length, 1);
  } finally { server.close(); }
});

test('Uploads: thợ đang làm / đã làm xong đơn xem được ảnh khách gửi lúc đặt (request_id), chỉ ảnh của khách', async () => {
  const { server, upload, get } = await start();
  try {
    const custPhoto = await upload(tokens.C1, { request_id: '1', description: 'Máy kêu to khi chạy' });
    const techPhoto = await upload(tokens.T1, { job_id: '500', evidence_type: 'PROBLEM_PHOTO', description: '[Triệu chứng] Rò gas' });
    assert.equal(custPhoto.status, 201);
    assert.equal(techPhoto.status, 201);

    // App thợ: GET /uploads?request_id= (listRequestPhotos) -> chỉ ảnh khách, ảnh của thợ đã có ở job_id.
    const list = await get(tokens.T1, '/?request_id=1');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.items.map((a) => [a.attachment_id, a.request_id, a.visit_id]),
      [[custPhoto.body.data.attachment.attachment_id, 1, null]]);
    assert.equal(list.body.data.items[0].description, 'Máy kêu to khi chạy');

    // Thợ không được giao / đã trả việc -> 404 như đơn không tồn tại; đơn không có thật -> 404.
    assert.equal((await get(tokens.T2, '/?request_id=1')).body.code, 'REQUEST_NOT_FOUND');
    assert.equal((await get(tokens.T3, '/?request_id=1')).body.code, 'REQUEST_NOT_FOUND');
    assert.equal((await get(tokens.T1, '/?request_id=999')).status, 404);
    assert.equal((await get(tokens.T1, '/?request_id=abc')).status, 400);

    // Xem từng ảnh khách: cùng luật.
    const id = custPhoto.body.data.attachment.attachment_id;
    assert.equal((await get(tokens.T1, `/${id}`)).status, 200);
    assert.equal((await get(tokens.T2, `/${id}`)).status, 404);
    assert.equal((await get(tokens.T3, `/${id}`)).status, 404);

    // Khách vẫn thấy đủ cả ảnh mình và ảnh thợ.
    assert.equal((await get(tokens.C1, '/?request_id=1')).body.data.items.length, 2);
  } finally { server.close(); }
});

test('Uploads: ghi DB lỗi hoặc vượt giới hạn khi đếm lại dưới khóa thì xóa file vừa lưu', async () => {
  const file = { buffer: JPEG, originalname: 'a.jpg' };
  const repo = fakeRepo();
  repo.insertAttachment = async () => { throw new Error('db down'); };
  const storage = fakeStorage();
  const service = createUploadsService({ transaction: (w) => w({}), repository: () => repo, storage });
  await assert.rejects(service.upload(accounts[tokens.C1], { request_id: '1' }, file), /db down/);
  assert.deepEqual(storage.destroyed, ['attachments/requests/1/00000000-0000-4000-8000-000000000001.webp']);

  // Lần đếm trước còn chỗ; trong transaction (sau khi khóa) đã đủ 20 ảnh do lượt tải song song.
  const full = fakeRepo();
  let counted = 0;
  full.countAttachments = async () => (counted++ === 0 ? 19 : 20);
  const storage2 = fakeStorage();
  const service2 = createUploadsService({ transaction: (w) => w({}), repository: () => full, storage: storage2 });
  await assert.rejects(service2.upload(accounts[tokens.C1], { request_id: '1' }, file), { code: 'ATTACHMENT_LIMIT' });
  assert.equal(full.rows.length, 0);
  assert.equal(storage2.destroyed.length, 1);
});

test('Uploads: ảnh hỏng dù có magic bytes hợp lệ bị từ chối trước khi ghi DB', async (t) => {
  const repo = fakeRepo();
  const mediaDir = await mkdtemp(path.join(tmpdir(), 'hrmss-corrupt-attachment-'));
  t.after(() => rm(mediaDir, { recursive: true, force: true }));
  const service = createUploadsService({ repository: () => repo, storage: createImageStorage({ rootDir: mediaDir }) });
  await assert.rejects(
    service.upload(accounts[tokens.C1], { request_id: '1' }, { buffer: JPEG, originalname: 'a.jpg' }),
    { code: 'UNSUPPORTED_FILE_TYPE' },
  );
  assert.equal(repo.rows.length, 0);
});
