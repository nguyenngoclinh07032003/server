import { noopNotifier, recordingNotifier } from '../src/modules/notifications/notifications.notifier.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTechnicianJobsService, isSameAsLatestDiagnosis } from '../src/modules/technician-jobs/technician-jobs.service.js';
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
    async endSupportsOfVisit() {},
    async changeRequestStatus({ from, to }) { req.request_status = to; history.push([from, to]); },
    async insertDiagnosis(d) {
      visit.diagnoses.push({
        diagnosis_id: String(visit.diagnoses.length + 1), recorded_by: d.recordedBy,
        symptoms: d.symptoms, findings: d.findings, repair_recommendation: d.recommendation,
      });
    },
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
        items: items.map(({ external_purchase: ext, ...it }, idx) => ({ quotation_item_id: String(idx + 1), ...it, is_external_purchase: Boolean(ext), receipt_attachment_id: null })),
      };
      req.quotations.push(q);
      return q;
    },
    // Biên lai linh kiện mua ngoài: ảnh 70 là ảnh thợ 54 tải cho lượt đến 5.
    async findQuotationItem(itemId) {
      for (const q of req.quotations) {
        const it = q.items.find((x) => x.quotation_item_id === String(itemId));
        if (it) return { ...it, quotation: { quotation_id: q.quotation_id, quotation_status: q.quotation_status } };
      }
      return null;
    },
    async setQuotationItemReceipt(itemId, attachmentId) {
      for (const q of req.quotations) for (const it of q.items) if (it.quotation_item_id === String(itemId)) it.receipt_attachment_id = attachmentId;
    },
    async findVisitPhotos(ids, visitId, by) { return ids.filter((id) => String(id) === '70' && visitId === '5' && String(by) === '54').map((id) => ({ attachment_id: id })); },
    async onTheWayRequestIds() { return []; },
    // Khách có tài khoản app (mặc định); đơn hotline khách chưa có app thì đặt hasAppAccount = false.
    hasAppAccount: true,
    async customerHasAppAccount() { return this.hasAppAccount; },
    documents: [],
    async markDocumentPhotos(ids) { this.documents.push(...ids); },
    async recordOnSiteApproval(quotationId, _requestId, technicianId) {
      Object.assign(req.quotations.find((q) => q.quotation_id === String(quotationId)), {
        quotation_status: 'APPROVED', customer_decision: 'APPROVED', decision_method: 'SIGNATURE', decision_recorded_by: String(technicianId),
      });
    },
    locations: [],
    async upsertTechnicianLocation({ technicianId, latitude, longitude, accuracy, sharingEnabled }) {
      this.locations.push({ technicianId: String(technicianId), latitude, longitude, accuracy, sharingEnabled });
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
  const technicianJobsService = createTechnicianJobsService({ dispatch: noopDispatch, transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier, billing: () => ({ async onCompleted() { return { warranty_start_date: '2026-11-09', warranty_end_date: '2027-01-08', points_awarded: 0, points_pending_formula: false }; }, async recordCashByTechnician() { return { amount: 0 }; }, async settleAfterWork() { return 'PENDING_PAYMENT'; } }) });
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
    assert.equal(other.status, 404);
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
    // Chưa check-in (/arrive) thì /start bị chặn: không bỏ qua kiểm tra bán kính GPS và ghi mức trễ.
    const early = await call('/3/start', { method: 'PATCH' });
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'CHECK_IN_REQUIRED');
    repo.job.arrived_at = new Date();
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

    // Thợ đã check-in tại nhà khách: nộp biên bản thì ghi lại vị trí (tọa độ check-in) với thời điểm mới.
    Object.assign(repo.job, { check_in_latitude: '21.0285000', check_in_longitude: '105.8542000', check_in_accuracy: '12.00' });
    repo.locations.length = 0;
    const done = await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Vệ sinh dàn lạnh, chạy thử ổn định' } });
    assert.equal(done.status, 200);
    assert.deepEqual(repo.locations, [{ technicianId: '54', latitude: 21.0285, longitude: 105.8542, accuracy: '12.00', sharingEnabled: true }]);
    assert.equal(done.body.data.job.assignment_status, 'ENDED');
    assert.equal(done.body.data.job.visit.visit_status, 'WORK_COMPLETED');
    // Kiểm chứng Zero-Leakage PII: Sau khi đóng việc (ENDED), SĐT khách hàng phải được che tự động
    assert.equal(done.body.data.job.request.contact_phone, '090****001');
    assert.deepEqual(repo.history, [['ASSIGNED', 'IN_PROGRESS'], ['IN_PROGRESS', 'PENDING_PAYMENT']]);
    assert.equal(done.body.data.completion.request_status, 'PENDING_PAYMENT', 'sửa xong -> khách kiểm tra máy và thanh toán rồi mới nghiệm thu');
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
    repo.job.arrived_at = new Date();
    await call('/3/start', { method: 'PATCH' });
    const gas = { item_type: 'MATERIAL', material_id: '1', description_snapshot: 'Gas R32 bổ sung', quantity: 1, unit_price: 250000 };
    // Phát sinh được cộng thêm vào giá đã đặt -> không được chứa lại dịch vụ khách đã đặt (tránh tính 2 lần),
    // dù gửi theo request_service_id hay chỉ trùng tên (khác hoa thường / khoảng trắng).
    for (const booked of [
      { item_type: 'SERVICE', request_service_id: '1', description_snapshot: 'Dịch vụ đã đặt', quantity: 1, unit_price: 180000 },
      { item_type: 'SERVICE', description_snapshot: '  vệ sinh  ĐIỀU HÒA ', quantity: 1, unit_price: 180000 },
    ]) {
      const dup = await call('/3/quotation', { method: 'POST', body: { items: [gas, booked] } });
      assert.equal(dup.status, 400);
      assert.equal(dup.body.code, 'QUOTATION_DUPLICATES_BOOKED_SERVICE');
      assert.equal(dup.body.errors[0].field, 'items.1');
    }
    // Sau check-in báo giá là SUPPLEMENTAL (cộng thêm) do server quyết; app cũ gửi INITIAL vẫn được nhận và lưu SUPPLEMENTAL.
    const quoteRes = await call('/3/quotation', {
      method: 'POST',
      body: {
        quotation_type: 'INITIAL',
        items: [
          // Công thêm trùng tên nhưng loại LABOR (không phải dịch vụ đã đặt) vẫn được.
          { item_type: 'LABOR', description_snapshot: 'Vệ sinh điều hòa', quantity: 1, unit_price: 50000 },
          gas,
        ],
      },
    });
    assert.equal(quoteRes.status, 201);
    assert.equal(quoteRes.body.data.job.quotations[0].total_amount, '300000.00');
    assert.equal(quoteRes.body.data.job.quotations[0].quotation_type, 'SUPPLEMENTAL');
    assert.equal(repo.job.visit.request.request_status, 'DIAGNOSED_PENDING_QUOTATION');

    // Đang chờ khách duyệt báo giá thì chặn hoàn thành
    const r = await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Thay block máy nén' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'QUOTATION_PENDING');
  } finally { server.close(); }
});

test('Báo giá phát sinh y hệt báo giá khách đã duyệt -> 409 QUOTATION_DUPLICATE (khách không bị tính 2 lần); khác số lượng vẫn gửi được', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    repo.job.arrived_at = new Date();
    await call('/3/start', { method: 'PATCH' });
    const gas = { item_type: 'MATERIAL', material_id: '1', description_snapshot: 'Gas R32 bổ sung', quantity: 1, unit_price: 250000 };
    const labor = { item_type: 'LABOR', description_snapshot: 'Công nạp gas', quantity: 1, unit_price: 50000 };
    const first = await call('/3/quotation', { method: 'POST', body: { items: [gas, labor] } });
    assert.equal(first.status, 201);
    const approved = repo.job.visit.request.quotations[0];
    approved.quotation_status = 'APPROVED';

    // Cùng các dòng (khác thứ tự, khác hoa thường / khoảng trắng) -> trùng.
    const dup = await call('/3/quotation', { method: 'POST', body: { items: [{ ...labor, description_snapshot: '  công NẠP gas ' }, gas] } });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'QUOTATION_DUPLICATE');
    assert.equal(dup.body.errors[0].message, approved.quotation_code);
    assert.equal(repo.job.visit.request.quotations.length, 1, 'không tạo báo giá mới');

    // Thêm 1 bình gas nữa (số lượng khác) là phần việc mới -> gửi được.
    const more = await call('/3/quotation', { method: 'POST', body: { items: [{ ...gas, quantity: 2 }, labor] } });
    assert.equal(more.status, 201);
  } finally { server.close(); }
});

test('Linh kiện mua ngoài: báo giá phát sinh đánh dấu mua ngoài, khách duyệt rồi mới gắn biên lai; thiếu biên lai không nộp biên bản được', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    repo.job.arrived_at = new Date();
    assert.equal((await call('/3/start', { method: 'PATCH' })).status, 200);
    const line ={ item_type: 'MATERIAL', description_snapshot: 'Tụ nguồn 400V mua ngoài', quantity: 1, unit_price: 150000, external_purchase: true };
    assert.equal((await call('/3/quotation', { method: 'POST', body: { items: [{ ...line, item_type: 'LABOR' }] } })).status, 400, 'chỉ MATERIAL/OTHER được mua ngoài');
    const sent = await call('/3/quotation', { method: 'POST', body: { items: [line] } });
    assert.equal(sent.status, 201);
    const item = sent.body.data.job.quotations[0].items[0];
    assert.deepEqual([item.is_external_purchase, item.receipt_attachment_id, item.quotation_item_id], [true, null, 1]);

    const receipt = (itemId, attachment_id) => call(`/3/quotation-items/${itemId}/receipt`, { method: 'PATCH', body: { attachment_id } });
    assert.equal((await receipt(1, 70)).body.code, 'QUOTATION_NOT_APPROVED', 'chưa duyệt thì chưa mua');

    // Khách duyệt báo giá phát sinh.
    repo.job.visit.request.quotations[0].quotation_status = 'APPROVED';
    repo.job.visit.request.request_status = 'READY_FOR_REPAIR';
    const blocked = await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Thay tụ nguồn mới' } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'RECEIPT_REQUIRED');
    assert.deepEqual(blocked.body.errors, [{ field: 'quotation_items.1', message: 'Tụ nguồn 400V mua ngoài' }]);

    assert.equal((await receipt(1, 71)).body.code, 'INVALID_PHOTO', 'ảnh không phải của việc này');
    assert.equal((await receipt(99, 70)).status, 404);
    const attached = await receipt(1, 70);
    assert.equal(attached.status, 200);
    assert.equal(attached.body.data.job.quotations[0].items[0].receipt_attachment_id, 70);
    assert.equal((await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Thay tụ nguồn mới' } })).status, 200);
  } finally { server.close(); }
});

test('Biên lai mua ngoài theo app: attachment_id dạng số, một ảnh dùng cho nhiều dòng; thiếu dòng nào thì chặn nộp biên bản', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    repo.job.arrived_at = new Date();
    assert.equal((await call('/3/start', { method: 'PATCH' })).status, 200);
    const part = (name, price) => ({ item_type: 'MATERIAL', description_snapshot: name, quantity: 1, unit_price: price, external_purchase: true });
    const sent = await call('/3/quotation', { method: 'POST', body: { items: [part('Tụ nguồn 400V', 150000), part('Rắc co đồng 6.35', 200000)] } });
    assert.equal(sent.status, 201);
    const receipt = (itemId, attachment_id) => call(`/3/quotation-items/${itemId}/receipt`, { method: 'PATCH', body: { attachment_id } });
    const receiptsNow = () => repo.job.visit.request.quotations[0].items.map((it) => it.receipt_attachment_id);

    // App gắn ngay sau khi gửi: chưa duyệt -> 409, app tự hoãn và gắn lại sau khi khách duyệt.
    assert.equal((await receipt(1, 70)).body.code, 'QUOTATION_NOT_APPROVED');
    repo.job.visit.request.quotations[0].quotation_status = 'APPROVED';
    repo.job.visit.request.request_status = 'READY_FOR_REPAIR';

    assert.equal((await receipt(1, 70)).status, 200, 'app gửi attachment_id dạng số');
    // Còn thiếu biên lai dòng 2 -> chưa nộp biên bản được.
    const blocked = await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Thay tụ nguồn và rắc co' } });
    assert.equal(blocked.body.code, 'RECEIPT_REQUIRED');
    assert.deepEqual(blocked.body.errors, [{ field: 'quotation_items.2', message: 'Rắc co đồng 6.35' }]);

    // App tự gắn lại có thể dùng lại ảnh đã gắn (một hóa đơn cho nhiều linh kiện) -> backend nhận.
    assert.equal((await receipt(2, '70')).status, 200);
    assert.equal((await receipt(2, 71)).body.code, 'INVALID_PHOTO', 'ảnh không phải của thợ / lượt đến này');
    assert.deepEqual(receiptsNow(), ['70', '70']);
    assert.equal((await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Thay tụ nguồn và rắc co' } })).status, 200);
  } finally { server.close(); }
});

test('Chẩn đoán gửi lặp đúng nội dung bản mới nhất của chính thợ không ghi thêm; trạng thái đơn vẫn xử lý', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    repo.job.arrived_at = new Date();
    assert.equal((await call('/3/start', { method: 'PATCH' })).status, 200);
    const a = { symptoms: 'Hỏng tụ (Thay thế), Rò gas (Sửa chữa)', findings: 'Tụ phồng, rò gas rắc co', repair_recommendation: 'Thay tụ, hàn rắc co' };
    const post = (body) => call('/3/diagnosis', { method: 'POST', body });
    assert.equal((await post({ ...a, needs_quotation: false })).status, 201);
    assert.equal(repo.job.visit.diagnoses.length, 1);
    // Gửi lại y hệt nhưng có phát sinh -> không thêm bản ghi, đơn vẫn chuyển sang chờ báo giá.
    const again = await post({ ...a, needs_quotation: true });
    assert.equal(again.status, 201);
    assert.equal(repo.job.visit.diagnoses.length, 1);
    assert.equal(repo.job.visit.request.request_status, 'DIAGNOSED_PENDING_QUOTATION');
    assert.ok(!('recorded_by' in again.body.data.job.diagnoses[0]), 'không trả người ghi ra app');
    // Khoảng trắng đầu/cuối bị cắt như lúc lưu -> vẫn coi là trùng.
    await post({ ...a, findings: '  Tụ phồng, rò gas rắc co  ' });
    assert.equal(repo.job.visit.diagnoses.length, 1);
    await post({ ...a, repair_recommendation: null });
    assert.equal(repo.job.visit.diagnoses.length, 2, 'khác hướng xử lý -> bản mới');
    await post(a);
    assert.equal(repo.job.visit.diagnoses.length, 3, 'giống bản cũ nhưng không phải bản mới nhất -> vẫn ghi');
    assert.deepEqual(again.body.data.job.diagnoses.map((d) => d.diagnosis_id), [1]);
  } finally { server.close(); }
});

test('isSameAsLatestDiagnosis: so bản có id lớn nhất, chỉ khi cùng thợ ghi', () => {
  const entry = { symptoms: 'Rò gas', findings: 'Rò rắc co', recommendation: null };
  const rows = [
    { diagnosis_id: '9', recorded_by: '54', symptoms: 'Khác', findings: 'Khác', repair_recommendation: null },
    { diagnosis_id: '10', recorded_by: '54', symptoms: 'Rò gas', findings: 'Rò rắc co', repair_recommendation: '' },
  ];
  assert.equal(isSameAsLatestDiagnosis(rows, '54', entry), true, "'10' > '9' theo số, '' coi như null");
  assert.equal(isSameAsLatestDiagnosis([...rows].reverse(), 54, entry), true, 'không phụ thuộc thứ tự mảng');
  assert.equal(isSameAsLatestDiagnosis(rows, '55', entry), false, 'bản mới nhất của thợ khác -> ghi bản riêng');
  assert.equal(isSameAsLatestDiagnosis(rows, '54', { ...entry, findings: 'Rò rắc co dàn nóng' }), false);
  assert.equal(isSameAsLatestDiagnosis([], '54', entry), false);
  assert.equal(isSameAsLatestDiagnosis(undefined, '54', entry), false);
  assert.equal(isSameAsLatestDiagnosis([{ ...rows[1], recorded_by: null }], '54', entry), false);
});

test('Khách yêu cầu báo giá lại báo giá trước khi đi: thợ không xuất phát / check-in được tới khi gửi báo giá mới', async () => {
  const repo = fakeRepo();
  repo.job.visit.request.quotations.push({
    quotation_id: '1', quotation_code: 'QT-1', quotation_type: 'INITIAL', quotation_status: 'REVISION_REQUESTED',
    total_amount: '180000.00', items: [],
  });
  const { server, call } = await start(repo);
  try {
    const travel = await call('/3/travel', { method: 'PATCH' });
    assert.equal(travel.status, 409);
    assert.equal(travel.body.code, 'QUOTATION_REVISION_PENDING');
    // Đã check-in nhưng báo giá vẫn chờ sửa -> /start cũng bị chặn.
    repo.job.arrived_at = new Date();
    const r = await call('/3/start', { method: 'PATCH' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'QUOTATION_REVISION_PENDING');
    assert.equal(repo.job.visit.visit_status, 'SCHEDULED', 'không đổi trạng thái lượt đến');
  } finally { server.close(); }
});

test('Báo giá và dòng báo giá luôn trả theo thứ tự tạo (DB không ORDER BY include)', async () => {
  const repo = fakeRepo();
  const item = (id) => ({ quotation_item_id: id, item_type: 'LABOR', description_snapshot: `Dòng ${id}`, quantity: 1, unit_price: '1000' });
  repo.job.visit.request.quotations.push(
    { quotation_id: '12', quotation_code: 'QT-12', quotation_type: 'SUPPLEMENTAL', quotation_status: 'SENT', total_amount: '2000', items: [item('21'), item('3'), { item_type: 'OTHER', description_snapshot: 'Dòng không ID', quantity: 1, unit_price: '500' }] },
    { quotation_id: '9', quotation_code: 'QT-9', quotation_type: 'INITIAL', quotation_status: 'APPROVED', total_amount: '1000', items: [] },
  );
  const { server, call } = await start(repo);
  try {
    const { quotations } = (await call('/3')).body.data.job;
    assert.deepEqual(quotations.map((q) => q.quotation_id), [9, 12]);
    assert.deepEqual(quotations[1].items.map((i) => i.quotation_item_id), [null, 3, 21]);
  } finally { server.close(); }
});

test('Ghi chú sửa chữa: thêm, sửa và xóa ghi chú lưu DB qua /progress', async () => {
  const repo = fakeRepo();
  repo.job.visit.visit_status = 'IN_PROGRESS';
  repo.job.visit.request.request_status = 'IN_PROGRESS';
  const progressRows = [];
  repo.lastProgressPercent = async () => 0;
  repo.insertProgress = async ({ visitId, percent, note }) => {
    const row = { progress_id: String(progressRows.length + 1), visit_id: visitId, progress_percent: percent, note, recorded_at: new Date().toISOString() };
    progressRows.push(row);
    repo.job.visit.progress_updates = [...progressRows];
    return row;
  };
  repo.findProgress = async (progressId, visitId) =>
    progressRows.find((r) => String(r.progress_id) === String(progressId) && String(r.visit_id) === String(visitId)) ?? null;
  repo.updateProgress = async (progressId, fields) => {
    const row = progressRows.find((r) => String(r.progress_id) === String(progressId));
    if (row) Object.assign(row, fields);
  };
  repo.deleteProgress = async (progressId) => {
    const idx = progressRows.findIndex((r) => String(r.progress_id) === String(progressId));
    if (idx >= 0) progressRows.splice(idx, 1);
    repo.job.visit.progress_updates = [...progressRows];
  };
  const { server, call } = await start(repo);
  try {
    const add = await call('/3/progress', { method: 'POST', body: { note: 'Đã kiểm tra tụ <script>x</script>' } });
    assert.equal(add.status, 201);
    assert.equal(add.body.data.job.progress[0].progress_id, 1);
    assert.ok(!add.body.data.job.progress[0].note.includes('<script>'));

    assert.equal((await call('/3/progress/1', { method: 'PATCH', body: { note: '' } })).status, 400);
    assert.equal((await call('/3/progress/999', { method: 'PATCH', body: { note: 'x' } })).status, 404);
    assert.equal((await call('/3/progress/1', { method: 'PATCH', token: tokens.TECH_B, body: { note: 'x' } })).status, 404);

    const upd = await call('/3/progress/1', { method: 'PATCH', body: { note: 'Đã thay tụ mới 400V' } });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.data.job.progress[0].note, 'Đã thay tụ mới 400V');

    const del = await call('/3/progress/1', { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal(del.body.data.job.progress.length, 0);
    assert.equal((await call('/3/progress/1', { method: 'DELETE' })).status, 404);
  } finally { server.close(); }
});

test('Sửa chẩn đoán (SUC-044): PATCH chỉ sửa trường gửi lên, không đổi trạng thái đơn; chỉ bản của mình khi đang sửa', async () => {
  const repo = fakeRepo();
  repo.job.visit.visit_status = 'IN_PROGRESS';
  repo.job.visit.request.request_status = 'IN_PROGRESS';
  repo.job.visit.diagnoses.push({ diagnosis_id: '1', visit_id: '5', recorded_by: '54', symptoms: 'Không lạnh', findings: 'Hết gas', repair_recommendation: null });
  repo.findDiagnosis = async (diagnosisId, visitId, recordedBy) => repo.job.visit.diagnoses.find((d) =>
    String(d.diagnosis_id) === String(diagnosisId) && String(d.visit_id) === String(visitId) && String(d.recorded_by) === String(recordedBy)) ?? null;
  repo.updateDiagnosis = async (diagnosisId, fields) => {
    Object.assign(repo.job.visit.diagnoses.find((d) => String(d.diagnosis_id) === String(diagnosisId)), fields);
  };
  const { server, call } = await start(repo);
  try {
    assert.equal((await call('/3/diagnosis/1', { method: 'PATCH', body: {} })).status, 400);
    assert.equal((await call('/3/diagnosis/1', { method: 'PATCH', body: { findings: 'x' } })).status, 400);
    assert.equal((await call('/3/diagnosis/1', { method: 'PATCH', body: { needs_quotation: true } })).status, 400);
    assert.equal((await call('/3/diagnosis/999', { method: 'PATCH', body: { findings: 'Hở ống đồng' } })).status, 404);
    assert.equal((await call('/3/diagnosis/1', { method: 'PATCH', token: tokens.TECH_B, body: { findings: 'Hở ống đồng' } })).status, 404);

    const upd = await call('/3/diagnosis/1', { method: 'PATCH', body: { findings: 'Hở ống đồng <script>x</script>' } });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.code, 'DIAGNOSIS_UPDATED');
    const d = upd.body.data.job.diagnoses[0];
    assert.equal(d.diagnosis_id, 1);
    assert.ok(d.findings.startsWith('Hở ống đồng') && !d.findings.includes('<script>'));
    assert.equal(d.symptoms, 'Không lạnh');
    assert.equal(upd.body.data.job.request.request_status, 'IN_PROGRESS');
    assert.equal(repo.history.length, 0);

    repo.job.visit.visit_status = 'COMPLETED';
    assert.equal((await call('/3/diagnosis/1', { method: 'PATCH', body: { findings: 'Hở ống đồng' } })).status, 409);
  } finally { server.close(); }
});

test('Gia hạn: thợ đang sửa gửi đề nghị (giờ đề xuất tùy chọn), không gửi trùng khi đang chờ duyệt', async () => {
  const repo = fakeRepo();
  const { visit } = repo.job;
  Object.assign(visit, { visit_status: 'SCHEDULED', scheduled_start: new Date(Date.now() - 3600_000), scheduled_end: new Date(Date.now() + 600_000) });
  const { server, call } = await start(repo);
  try {
    assert.equal((await call('/3/extension', { method: 'POST', body: { reason: 'Chờ linh kiện' } })).status, 409, 'chưa check-in');
    visit.visit_status = 'IN_PROGRESS';
    assert.equal((await call('/3/extension', { method: 'POST', body: { reason: 'x' } })).status, 400);
    const past = await call('/3/extension', { method: 'POST', body: { reason: 'Chờ linh kiện', proposed_end: new Date(Date.now() + 60_000).toISOString() } });
    assert.equal(past.status, 400, 'giờ đề xuất phải sau giờ kết thúc hiện tại');
    assert.equal((await call('/3/extension', { method: 'POST', token: tokens.TECH_B, body: { reason: 'Chờ linh kiện' } })).status, 404);

    const proposed = new Date(Date.now() + 7200_000).toISOString();
    const ok = await call('/3/extension', { method: 'POST', body: { reason: 'Chờ linh kiện', proposed_end: proposed } });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.code, 'EXTENSION_REQUESTED');
    assert.equal(visit.extension_status, 'PENDING');
    assert.equal(visit.extension_requested_by, '54');
    assert.deepEqual([ok.body.data.job.visit.extension.status, ok.body.data.job.visit.extension.proposed_end], ['PENDING', proposed]);
    const dup = await call('/3/extension', { method: 'POST', body: { reason: 'Chờ linh kiện thêm' } });
    assert.equal(dup.body.code, 'EXTENSION_ALREADY_PENDING');
  } finally { server.close(); }
});

// ---- Thợ phụ (đội nhiều thợ) ----
// Việc của thợ 54 là thợ PHỤ, phụ trách danh mục 2; lượt đến đã bắt đầu (thợ chính 60 đang làm).
function supportRepo() {
  const repo = fakeRepo();
  Object.assign(repo.job, { assignment_role: 'SUPPORT', support_category_ids: ['2'] });
  repo.job.visit.visit_status = 'IN_PROGRESS';
  repo.job.visit.request.request_status = 'IN_PROGRESS';
  // Dịch vụ dòng 1 thuộc danh mục 1 (thợ chính), dòng 2 thuộc danh mục 2 (thợ phụ).
  repo.job.visit.request.items.push({ request_service_id: '2', service_id: '8', service_name_snapshot: 'Sửa điện', selected_price: '150000' });
  const steps = { 11: { step_id: '11', request_service_id: '1', step_no: 1, title: 'Tháo máy', step_status: 'PENDING' },
    12: { step_id: '12', request_service_id: '2', step_no: 1, title: 'Đo dây', step_status: 'PENDING' } };
  const progress = { 21: { progress_id: '21', visit_id: '5', recorded_by: '60' }, 22: { progress_id: '22', visit_id: '5', recorded_by: '54' } };
  Object.assign(repo, {
    async serviceCategoryMap(ids) { return new Map(ids.map((id) => [String(id), id === '8' ? '2' : '1'])); },
    async findProcedureStep(id) { return steps[id] ?? null; },
    async updateProcedureStep(id, f) { Object.assign(steps[id], f); },
    async countStepPhotos() { return 0; },
    async insertProgress() {},
    async findProgress(id) { return progress[id] ?? null; },
    async updateProgress(id, f) { Object.assign(progress[id], f); },
    async findLeadOfVisit() { return { assignment_id: '2', technician_id: '60' }; },
    async insertDecline() {},
  });
  return { repo, steps };
}

function supportService(repo, { fills = [] } = {}) {
  const notify = recordingNotifier();
  const dispatch = () => ({ ...noopDispatch(), async fillSupports(request, categories) { fills.push([request.request_id, categories]); return []; } });
  const service = createTechnicianJobsService({ dispatch, transaction: (w) => w({}), repository: () => repo, notifier: notify });
  return { service, sent: notify.sent };
}

test('Thợ phụ: không được báo giá / chẩn đoán / hoàn thành; chỉ tick bước và sửa tiến độ thuộc phần mình', async () => {
  const { repo, steps } = supportRepo();
  const { service } = supportService(repo);
  const leadOnly = (e) => e.status === 403 && e.code === 'LEAD_ONLY';
  await assert.rejects(service.submitQuotation('54', '3', { items: [{ item_type: 'MATERIAL', description_snapshot: 'Dây điện 2.5mm', quantity: 1, unit_price: 50000 }] }), leadOnly);
  await assert.rejects(service.submitDiagnosis('54', '3', { symptoms: 'Không lạnh', findings: 'Hết gas', repair_recommendation: 'Nạp gas', needs_quotation: false }), leadOnly);
  await assert.rejects(service.completeJob('54', '3', { work_performed: 'Đã sửa xong toàn bộ', testing_result: 'Chạy tốt', handover_result: 'Đã bàn giao' }), leadOnly);
  await assert.rejects(service.remindQuotation('54', '3'), leadOnly);

  await assert.rejects(service.updateProcedureStep('54', '3', '11', { status: 'DONE' }), (e) => e.status === 403 && e.code === 'OUTSIDE_SUPPORT_SCOPE');
  await service.updateProcedureStep('54', '3', '12', { status: 'DONE' });
  assert.equal(steps[12].step_status, 'DONE');

  await assert.rejects(service.updateProgress('54', '3', '21', { note: 'Sửa ghi chú của thợ chính' }), (e) => e.status === 403 && e.code === 'NOT_OWN_RECORD');
  await service.updateProgress('54', '3', '22', { note: 'Ghi chú của tôi' });
});

test('Thợ phụ: xuất phát khi thợ chính đã bắt đầu (không báo khách); trả việc chỉ rời đội; báo xong phần việc', async () => {
  const { repo } = supportRepo();
  const fills = [];
  const { service, sent } = supportService(repo, { fills });
  await service.startTravel('54', '3');
  assert.ok(repo.job.travel_started_at);
  assert.equal(sent.filter((n) => n.to === 'requestCustomer').length, 0);

  const done = await service.finishSupportPart('54', '3', { note: 'Đã đi lại dây điện' });
  assert.equal(repo.job.assignment_status, 'ENDED');
  assert.ok(done.job.completed_at);
  assert.deepEqual(sent.at(-1).userIds, ['60']);
  assert.equal(sent.at(-1).type, 'SUPPORT_PART_DONE');

  const again = supportRepo().repo;
  const s2 = supportService(again, { fills });
  const released = await s2.service.releaseJob('54', '3', { reason: 'Bận việc gia đình' });
  assert.equal(again.job.assignment_status, 'CANCELLED');
  assert.equal(again.job.visit.request.request_status, 'IN_PROGRESS', 'đơn giữ nguyên trạng thái');
  assert.deepEqual(fills, [['9', ['2']]]);
  assert.equal(released.release.severity, 'SUPPORT');

  // Thợ phụ check-in khi thợ chính chưa bắt đầu: chỉ ghi đã đến, lượt đến / đơn giữ nguyên; chưa được bắt đầu.
  const early = supportRepo().repo;
  Object.assign(early.job, { travel_started_at: new Date() });
  early.job.visit.visit_status = 'SCHEDULED';
  early.job.visit.request.request_status = 'ASSIGNED';
  const s3 = supportService(early);
  const arrived = await s3.service.arrive('54', '3', { latitude: 21.0285, longitude: 105.8542, location_accuracy: 10 });
  assert.ok(early.job.arrived_at);
  assert.deepEqual([early.job.visit.visit_status, early.job.visit.request.request_status], ['SCHEDULED', 'ASSIGNED']);
  assert.equal(arrived.lateness.tier, 'ok');
  assert.equal(s3.sent.filter((n) => n.to === 'requestCustomer').length, 0);
  await assert.rejects(s3.service.startJob('54', '3'), (e) => e.status === 409 && e.code === 'LEAD_NOT_STARTED');

  // Thợ chính không dùng finish-part.
  const lead = fakeRepo();
  lead.job.visit.visit_status = 'IN_PROGRESS';
  await assert.rejects(supportService(lead).service.finishSupportPart('54', '3', {}), (e) => e.code === 'NOT_SUPPORT_TECHNICIAN');
});

test('Khách không có app (hotline): không báo giá trước khi đi; thợ ghi nhận khách đồng ý tại chỗ bằng ảnh có chữ ký', async () => {
  const gas = { item_type: 'MATERIAL', material_id: '1', description_snapshot: 'Gas R32 bổ sung', quantity: 1, unit_price: 250000 };

  // Báo giá trước khi đi: khách không có app thì chặn, khách có app vẫn gửi được.
  const before = fakeRepo();
  before.hasAppAccount = false;
  let srv = await start(before);
  try {
    const blocked = await srv.call('/3/quotation', { method: 'POST', body: { items: [gas] } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'PRE_VISIT_QUOTE_NEEDS_APP');
    before.hasAppAccount = true;
    assert.equal((await srv.call('/3/quotation', { method: 'POST', body: { items: [gas] } })).status, 201);
  } finally { srv.server.close(); }

  // Tại chỗ: check-in, gửi báo giá phát sinh, rồi ghi nhận khách đồng ý.
  const repo = fakeRepo();
  srv = await start(repo);
  const { call } = srv;
  try {
    repo.job.arrived_at = new Date();
    await call('/3/start', { method: 'PATCH' });
    assert.equal((await call('/3/quotation', { method: 'POST', body: { items: [gas] } })).status, 201);
    assert.equal(repo.job.visit.request.request_status, 'DIAGNOSED_PENDING_QUOTATION');
    const approve = (body, token) => call('/3/quotation/onsite-approval', { method: 'POST', body, token });

    // Khách có app thì phải tự duyệt trên app.
    assert.equal((await approve({ photo_ids: [70] })).body.code, 'CUSTOMER_HAS_APP');
    repo.hasAppAccount = false;
    assert.equal((await approve({ photo_ids: [] })).status, 400, 'bắt buộc có ảnh');
    assert.equal((await approve({ photo_ids: [70], extra: 1 })).status, 400, 'trường lạ');
    assert.equal((await approve({ photo_ids: [71] })).body.code, 'INVALID_PHOTO', 'ảnh không phải của thợ cho việc này');
    assert.equal((await approve({ photo_ids: [70] }, tokens.TECH_B)).status, 404, 'thợ khác không ghi nhận được');

    const ok = await approve({ photo_ids: [70, '70'], note: 'Khách ký trên báo giá giấy' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.code, 'QUOTATION_APPROVED_ON_SITE');
    const q = repo.job.visit.request.quotations[0];
    assert.equal(q.quotation_status, 'APPROVED');
    assert.equal(q.decision_method, 'SIGNATURE');
    assert.equal(q.decision_recorded_by, '54');
    assert.deepEqual(repo.documents, ['70']);
    assert.equal(repo.job.visit.request.request_status, 'READY_FOR_REPAIR');
    assert.deepEqual(repo.history.at(-1), ['DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR']);
    // Đã duyệt rồi thì không ghi nhận lại.
    assert.equal((await approve({ photo_ids: [70] })).body.code, 'INVALID_VISIT_STATE');
  } finally { srv.server.close(); }
});
