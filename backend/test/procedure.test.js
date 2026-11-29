import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { noopNotifier } from '../src/modules/notifications/notifications.notifier.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { createServiceCatalogService } from '../src/modules/service-catalog/service-catalog.service.js';
import { toProcedure } from '../src/modules/customer-requests/customer-requests.mapper.js';
import { noopDispatch } from '../src/modules/dispatch/dispatch.service.js';

const TECH = 'a1'.repeat(32);

// Đơn 9 (việc 3 của thợ 54) có 1 dòng dịch vụ với 3 bước:
//   bước 1 bắt buộc, cần ảnh; bước 2 bắt buộc; bước 3 không bắt buộc.
function fakeRepo() {
  const step = (step_id, step_no, extra = {}) => ({
    step_id, request_id: '9', request_service_id: '1', step_no, title: `Bước mẫu ${step_no}`,
    items: [], require_photo: false, is_required: true,
    step_status: 'PENDING', checked_items: [], note: null, done_at: null, photos: [], ...extra,
  });
  const steps = [
    step('11', 1, { items: ['Ghi nhận tình trạng'], require_photo: true }),
    step('12', 2),
    step('13', 3, { is_required: false }),
  ];
  const req = {
    request_id: '9', request_code: 'REQ-9', request_status: 'IN_PROGRESS',
    items: [{ request_service_id: '1', service_id: '80', service_name_snapshot: 'Vệ sinh máy lạnh', selected_price: '180000', procedure_steps: steps }],
    quotations: [],
  };
  const visit = { visit_id: '5', request_id: '9', visit_number: '1', visit_status: 'SCHEDULED', request: req, progress_updates: [] };
  const job = { assignment_id: '3', visit_id: '5', technician_id: '54', assignment_status: 'ACTIVE', visit };
  // Ảnh 70: của thợ 54 cho lần sửa 5; ảnh 71: của lần sửa khác.
  const photos = [{ attachment_id: '70', visit_id: '5', uploaded_by: '54' }, { attachment_id: '71', visit_id: '6', uploaded_by: '54' }];
  return {
    steps, visit, req,
    async findJob(id) { return String(id) === '3' ? job : null; },
    async updateVisit(_id, f) { Object.assign(visit, f); },
    async updateAssignment(_id, f) { Object.assign(job, f); },
    async endSupportsOfVisit() {},
    async changeRequestStatus({ to }) { req.request_status = to; },
    // Trả bản sao như repo thật (raw: true), không trả tham chiếu đang bị sửa.
    async findProcedureStep(id, requestId) {
      const s = steps.find((x) => x.step_id === String(id) && x.request_id === String(requestId));
      return s ? { ...s } : null;
    },
    async updateProcedureStep(id, f) { Object.assign(steps.find((s) => s.step_id === String(id)), f); },
    async findVisitPhotos(ids, visitId, by) {
      return photos.filter((p) => ids.includes(p.attachment_id) && p.visit_id === String(visitId) && p.uploaded_by === String(by));
    },
    async linkPhotosToStep(ids, stepId) { steps.find((s) => s.step_id === String(stepId)).photos.push(...ids.map((attachment_id) => ({ attachment_id }))); },
    async countStepPhotos(stepId) { return steps.find((s) => s.step_id === String(stepId)).photos.length; },
    async insertProgress({ percent, note }) { visit.progress_updates.push({ progress_percent: percent, note, recorded_at: new Date().toISOString() }); },
  };
}

async function start(repo, extra = {}) {
  const sessionService = {
    async authenticate(t) {
      if (t === TECH) return { user_id: '54', role: { role_code: 'TECHNICIAN' } };
      throw Object.assign(new Error('x'), { status: 401, code: 'UNAUTHENTICATED' });
    },
  };
  const technicianJobsService = createTechnicianJobsService({ dispatch: noopDispatch,
    transaction: (w) => w({}), repository: () => repo, notifier: noopNotifier,
    billing: () => ({ async recordCashByTechnician() { return { amount: 0 }; }, async settleAfterWork() { return 'PENDING_PAYMENT'; } }),
    ...extra,
  });
  const server = createApp({ sessionService, technicianJobsService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1/technician/jobs`;
  const call = async (path, { method = 'GET', body } = {}) => {
    const r = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TECH}` }, body: body && JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}

test('Procedure: thợ tick từng bước, % tự tính, complete bị chặn khi còn bước bắt buộc', async () => {
  const repo = fakeRepo();
  const { server, call } = await start(repo);
  try {
    const initial = await call('/3/procedure');
    assert.equal(initial.status, 200);
    assert.equal(initial.body.data.procedure.total_steps, 3);
    assert.equal(initial.body.data.procedure.progress_percent, 0);
    assert.equal(initial.body.data.procedure.current_step.step_no, 1);

    // Chưa check-in thì chưa được tick.
    assert.equal((await call('/3/procedure/12', { method: 'PATCH', body: { status: 'DONE' } })).body.code, 'INVALID_VISIT_STATE');
    repo.visit.visit_status = 'IN_PROGRESS';

    assert.equal((await call('/3/procedure/99', { method: 'PATCH', body: { status: 'DONE' } })).status, 404);
    assert.equal((await call('/3/procedure/11', { method: 'PATCH', body: { status: 'SKIPPED', note: 'x' } })).body.code, 'STEP_REQUIRED');
    assert.equal((await call('/3/procedure/13', { method: 'PATCH', body: { status: 'SKIPPED' } })).status, 400);
    assert.equal((await call('/3/procedure/11', { method: 'PATCH', body: { status: 'DONE', checked_items: ['Không có'] } })).status, 400);
    assert.equal((await call('/3/procedure/11', { method: 'PATCH', body: { status: 'DONE', measurements: { ap_suat: 1 } } })).status, 400);
    assert.equal((await call('/3/procedure/11', { method: 'PATCH', body: { status: 'DONE' } })).body.code, 'PHOTO_REQUIRED');
    assert.equal((await call('/3/procedure/11', { method: 'PATCH', body: { status: 'DONE', photo_ids: [71] } })).body.code, 'INVALID_PHOTO');

    const done1 = await call('/3/procedure/11', {
      method: 'PATCH', body: { status: 'DONE', checked_items: ['Ghi nhận tình trạng'], photo_ids: [70] },
    });
    assert.equal(done1.status, 200);
    const proc = done1.body.data.job.procedure;
    assert.equal(proc.progress_percent, 33);
    assert.equal(proc.current_step.step_no, 2);
    assert.deepEqual(proc.services[0].steps[0].photo_ids, [70]);
    assert.equal('measures' in proc.services[0].steps[0], false);
    assert.equal('measurements' in proc.services[0].steps[0], false);
    // Màn theo dõi cũ của khách đọc repair_progress_update: có 1 dòng với % mới.
    assert.equal(repo.visit.progress_updates.length, 1);
    assert.equal(repo.visit.progress_updates[0].progress_percent, 33);

    // Bước 2 còn PENDING -> không cho nộp biên bản; errors chỉ ra bước còn thiếu.
    const blocked = await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Vệ sinh xong' } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'PROCEDURE_INCOMPLETE');
    assert.deepEqual(blocked.body.errors.map((e) => e.field), ['procedure.12']);

    assert.equal((await call('/3/procedure/12', { method: 'PATCH', body: { status: 'DONE' } })).status, 200);
    // Bước 3 không bắt buộc, vẫn PENDING -> hoàn thành được.
    const completed = await call('/3/complete', { method: 'PATCH', body: { work_performed: 'Vệ sinh xong' } });
    assert.equal(completed.status, 200);
    assert.equal(repo.req.request_status, 'PENDING_PAYMENT');
  } finally {
    server.close();
  }
});

test('Procedure: đổi trạng thái bước phát request:updated (phòng đơn + văn phòng); sửa ghi chú / lỗi thì không phát', async () => {
  const repo = fakeRepo();
  const emitted = [];
  const realtime = {
    toRequest(requestId, event, payload) { emitted.push({ to: `request:${requestId}`, event, payload }); },
    toOffice(event, payload) { emitted.push({ to: 'office', event, payload }); },
    toUser() {},
    leaveRequest() {},
  };
  const { server, call } = await start(repo, { realtime });
  try {
    repo.visit.visit_status = 'IN_PROGRESS';
    assert.equal((await call('/3/procedure/99', { method: 'PATCH', body: { status: 'DONE' } })).status, 404);
    assert.equal(emitted.length, 0);

    assert.equal((await call('/3/procedure/12', { method: 'PATCH', body: { status: 'DONE' } })).status, 200);
    const event = { request_id: 9, type: 'PROCEDURE_STEP_UPDATED' };
    assert.deepEqual(emitted, [
      { to: 'request:9', event: 'request:updated', payload: event },
      { to: 'office', event: 'request:updated', payload: event },
    ]);

    // Bước đã DONE, chỉ sửa ghi chú -> trạng thái không đổi, không phát thêm.
    assert.equal((await call('/3/procedure/12', { method: 'PATCH', body: { status: 'DONE', note: 'Đã kiểm tra lại' } })).status, 200);
    assert.equal(emitted.length, 2);
  } finally {
    server.close();
  }
});

test('Procedure: toProcedure trả null cho đơn không có quy trình và nhóm bước theo dòng dịch vụ', () => {
  assert.equal(toProcedure([{ request_service_id: '1', service_name_snapshot: 'Bảo hành', procedure_steps: [] }]), null);
  assert.equal(toProcedure(undefined), null);
  const p = toProcedure([
    { request_service_id: '1', service_id: '80', service_name_snapshot: 'A', procedure_steps: [
      { step_id: '2', step_no: 2, title: 'B2', step_status: 'PENDING' },
      { step_id: '1', step_no: 1, title: 'B1', step_status: 'DONE' },
    ] },
    { request_service_id: '2', service_id: '91', service_name_snapshot: 'C', procedure_steps: [
      { step_id: '3', step_no: 1, title: 'C1', step_status: 'SKIPPED' },
    ] },
  ]);
  assert.equal(p.total_steps, 3);
  assert.equal(p.done_steps, 2);
  assert.equal(p.progress_percent, 67);
  assert.deepEqual(p.services[0].steps.map((s) => s.step_no), [1, 2]);
  assert.deepEqual(p.current_step, { step_id: 2, service_name: 'A', step_no: 2, title: 'B2' });
  assert.equal('photo_ids' in p.services[0].steps[0], false);
});

test('Procedure: GET quy trình mẫu công khai, dịch vụ ẩn/không tồn tại trả 404', async () => {
  const service = createServiceCatalogService({
    repository: () => ({
      async findPublicServiceById(id) { return String(id) === '80' ? { service_id: '80' } : null; },
      async listProcedureSteps() {
      return [{ step_no: 1, title: 'Kiểm tra', items: ['a'], require_photo: true, is_required: true }];
      },
    }),
  });
  const result = await service.getPublicProcedure('80');
  assert.equal(result.service_id, 80);
  assert.deepEqual(result.steps, [{ step_no: 1, title: 'Kiểm tra', items: ['a'], require_photo: true, is_required: true }]);
  await assert.rejects(service.getPublicProcedure('81'), (e) => e.status === 404 && e.code === 'SERVICE_NOT_FOUND');
});

test('Procedure theo đội thợ: thợ phụ chỉ thấy danh mục được giao; thợ chính không thấy phần đang giao thợ phụ', async () => {
  const { toTechnicianJob } = await import('../src/modules/technician-jobs/technician-jobs.mapper.js');
  const step = (id) => ({ step_id: id, step_no: 1, title: `Bước ${id}`, items: [], require_photo: false, is_required: true, step_status: 'PENDING' });
  const item = (id, category) => ({ request_service_id: id, service_id: `${id}0`, service_name_snapshot: `DV ${id}`, selected_price: '1',
    service: category ? { category_id: category } : null, procedure_steps: [step(`${id}1`)] });
  const job = (extra) => ({ assignment_id: '1', assignment_status: 'ACTIVE',
    visit: { request: { items: [item('1', '10'), item('2', '20'), item('3', null)] } }, ...extra });
  const names = (row) => toTechnicianJob(row).procedure?.services.map((s) => s.service_name) ?? [];

  assert.deepEqual(names(job({ assignment_role: 'SUPPORT', support_category_ids: ['20'] })), ['DV 2']);
  assert.deepEqual(names(job({ assignment_role: 'LEAD', team_support_category_ids: ['20'] })), ['DV 1', 'DV 3']);
  assert.deepEqual(names(job({ assignment_role: 'LEAD' })), ['DV 1', 'DV 2', 'DV 3'], 'không có thợ phụ -> thấy hết');
  assert.equal(toTechnicianJob(job({ assignment_role: 'SUPPORT', support_category_ids: ['99'] })).procedure, null);
  // Danh sách dịch vụ (giá) của job vẫn đủ, chỉ quy trình bị lọc.
  assert.equal(toTechnicianJob(job({ assignment_role: 'SUPPORT', support_category_ids: ['20'] })).services.length, 3);
});
