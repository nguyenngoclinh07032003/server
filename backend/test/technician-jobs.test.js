import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';

const tokens = { TECH_A: 'a1'.repeat(32), TECH_B: 'b2'.repeat(32), CUSTOMER: 'c3'.repeat(32) };

// Repository giả: 1 việc ACTIVE giao cho thợ A (user 54), đơn đang ASSIGNED.
function fakeRepo() {
  const req = {
    request_id: '9',
    request_code: 'REQ-9',
    request_status: 'ASSIGNED',
    service_address_snapshot: '1 Lê Lợi',
    contact_name_snapshot: 'customer01',
    contact_phone_snapshot: '0900000001',
    items: [{ request_service_id: '1', service_id: '1', service_name_snapshot: 'Vệ sinh điều hòa', selected_price: '180000' }],
    quotations: [],
  };
  const visit = {
    visit_id: '5',
    request_id: '9',
    visit_number: '1',
    visit_status: 'SCHEDULED',
    request: req,
    diagnoses: [],
    material_usages: [],
  };
  const job = { assignment_id: '3', visit_id: '5', technician_id: '54', assignment_status: 'ACTIVE', visit };
  const materials = [
    { material_id: '1', material_name: 'Gas điều hòa R32 chính hãng', unit_of_measure: 'kg' },
    { material_id: '7', material_name: 'Dây curoa máy giặt lồng ngang', unit_of_measure: 'sợi' },
  ];
  const history = [];
  return {
    history,
    job,
    async listJobs({ technicianId, status }) {
      const items = String(technicianId) === '54' && (status === 'ALL' || status === job.assignment_status) ? [job] : [];
      return { items, total: items.length };
    },
    async findJob(id) { return String(id) === '3' ? job : null; },
    async updateVisit(_id, f) { Object.assign(visit, f); },
    async updateAssignment(_id, f) { Object.assign(job, f); },
    async changeRequestStatus({ from, to }) { req.request_status = to; history.push([from, to]); },
    async insertDiagnosis(d) { visit.diagnoses.push({ diagnosis_id: '1', ...d, repair_recommendation: d.recommendation }); },
    async listMaterials() { return materials; },
    async findMaterialById(id) { return materials.find((m) => m.material_id === String(id)) || null; },
    async insertMaterialUsage({ materialId, usedQuantity, notes }) {
      const mat = materials.find((m) => m.material_id === String(materialId));
      visit.material_usages.push({
        usage_id: String(visit.material_usages.length + 1),
        material_id: materialId,
        material: mat,
        used_quantity: usedQuantity,
        notes,
        recorded_at: new Date().toISOString(),
      });
    },
    async insertQuotation({ quotationCode, quotationType, totalAmount, items }) {
      const q = {
        quotation_id: String(req.quotations.length + 1),
        quotation_code: quotationCode,
        quotation_type: quotationType,
        quotation_status: 'SENT',
        total_amount: totalAmount,
        sent_at: new Date().toISOString(),
        items: items.map((it, idx) => ({ quotation_item_id: String(idx + 1), ...it })),
      };
      req.quotations.push(q);
      return q;
    },
    async onTheWayRequestIds() { return []; },
    async upsertTechnicianLocation({ technicianId, latitude, longitude, accuracy, sharingEnabled }) {
      return {
        user_id: Number(technicianId),
        location_sharing_enabled: sharingEnabled,
        latitude,
        longitude,
        location_accuracy: accuracy,
        updated_at: new Date().toISOString(),
      };
    },
  };
}

async function start(repo) {
  const accounts = {
    [tokens.TECH_A]: { user_id: '54', role: { role_code: 'TECHNICIAN' } },
    [tokens.TECH_B]: { user_id: '55', role: { role_code: 'TECHNICIAN' } },
    [tokens.CUSTOMER]: { user_id: '57', role: { role_code: 'CUSTOMER' } },
  };
  const sessionService = {
    async authenticate(t) {
      if (accounts[t]) return accounts[t];
      throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const technicianJobsService = createTechnicianJobsService({ dispatch: noopDispatch, transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier, billing: () => ({ async onCompleted() { return { warranty_start_date: '2026-11-09', warranty_end_date: '2027-01-08', points_awarded: 0, points_pending_formula: false }; }, async recordCashByTechnician() { return { amount: 0 }; } }) });
  const server = createApp({ sessionService, technicianJobsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/technician/jobs`;
  const call = async (path, { method = 'GET', token = tokens.TECH_A, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Technician jobs: RBAC và chống IDOR giữa các thợ', async () => {
  const { server, call } = await start(fakeRepo());
  try {
    assert.equal((await call('', { token: null })).status, 401);
    assert.equal((await call('', { token: tokens.CUSTOMER })).status, 403);
    const list = await call('');
    assert.equal(list.status, 200);
    assert.equal(list.body.data.items[0].request.request_code, 'REQ-9');
    assert.equal((await call('', { token: tokens.TECH_B })).body.data.items.length, 0);
    const other = await call('/3/start', { method: 'PATCH', token: tokens.TECH_B });
    assert.equal(other.status, 403);
    assert.equal((await call('/999')).status, 404);
    assert.equal((await call('/abc')).status, 400);
  } finally { server.close(); }
});

test('Technician jobs: luồng check-in -> chẩn đoán -> ghi vật tư -> hoàn thành và chặn sai thứ tự', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    // Chưa check-in thì không được chẩn đoán / hoàn thành.
    assert.equal((await call('/3/diagnosis', { method: 'POST', body: { findings: 'Hết gas lạnh' } })).status, 409);
    const started = await call('/3/start', { method: 'PATCH' });
    assert.equal(started.status, 200);
    assert.equal(started.body.data.job.visit.visit_status, 'IN_PROGRESS');
    assert.equal(started.body.data.job.request.request_status, 'IN_PROGRESS');
    assert.equal((await call('/3/start', { method: 'PATCH' })).status, 409);

    const bad = await call('/3/diagnosis', { method: 'POST', body: { findings: 'x', role: 'ADMIN' } });
    assert.equal(bad.status, 400);
    const diag = await call('/3/diagnosis', { method: 'POST', body: { findings: 'Dàn lạnh bám bẩn <script>x</script>' } });
    assert.equal(diag.status, 201);
    assert.ok(!diag.body.data.job.diagnoses[0].findings.includes('<script>'));

    // Ghi nhận vật tư sử dụng
    const matRes = await call('/3/materials', {
      method: 'POST',
      body: { material_id: '1', used_quantity: 0.5, notes: 'Nạp bổ sung 0.5kg gas R32' },
    });
    assert.equal(matRes.status, 201);
    assert.equal(matRes.body.data.job.material_usages.length, 1);
    assert.equal(matRes.body.data.job.material_usages[0].material_name, 'Gas điều hòa R32 chính hãng');

    const done = await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Vệ sinh dàn lạnh, chạy thử ổn định' } });
    assert.equal(done.status, 200);
    assert.equal(done.body.data.job.assignment_status, 'ENDED');
    assert.equal(done.body.data.job.visit.visit_status, 'WORK_COMPLETED');
    // Kiểm chứng Zero-Leakage PII: Sau khi đóng việc (ENDED), SĐT khách hàng phải được che tự động
    assert.equal(done.body.data.job.request.contact_phone, '090****001');
    assert.deepEqual(repo.history, [['ASSIGNED', 'IN_PROGRESS'], ['IN_PROGRESS', 'PENDING_REVIEW']]);
    assert.equal(done.body.data.completion.request_status, 'PENDING_REVIEW', 'chờ văn phòng nghiệm thu (app WF2)');
    assert.equal((await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Làm lại lần nữa' } })).status, 409);
  } finally { server.close(); }
});

test('Technician jobs: gửi báo giá phát sinh, danh mục vật tư & cập nhật định vị GPS', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    // Tải danh mục vật tư
    const mats = await call('/materials');
    assert.equal(mats.status, 200);
    assert.equal(mats.body.data.items.length, 2);

    // Cập nhật GPS của thợ
    const loc = await call('/location', {
      method: 'PUT',
      body: { latitude: 21.033333, longitude: 105.783333, location_accuracy: 5, location_sharing_enabled: true },
    });
    assert.equal(loc.status, 200);
    assert.equal(loc.body.data.location.latitude, 21.033333);

    // Check-in và gửi báo giá phát sinh
    await call('/3/start', { method: 'PATCH' });
    const quoteRes = await call('/3/quotation', {
      method: 'POST',
      body: {
        quotation_type: 'INITIAL',
        items: [
          { item_type: 'SERVICE', request_service_id: '1', description_snapshot: 'Vệ sinh điều hòa', quantity: 1, unit_price: 180000 },
          { item_type: 'MATERIAL', material_id: '1', description_snapshot: 'Gas R32 bổ sung', quantity: 1, unit_price: 250000 },
        ],
      },
    });
    assert.equal(quoteRes.status, 201);
    assert.equal(quoteRes.body.data.job.quotations[0].total_amount, '430000.00');
    assert.equal(repo.job.visit.request.request_status, 'DIAGNOSED_PENDING_QUOTATION');

    // Đang chờ khách duyệt báo giá thì chặn hoàn thành
    const r = await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Thay block máy nén' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'QUOTATION_PENDING');
  } finally { server.close(); }
});
