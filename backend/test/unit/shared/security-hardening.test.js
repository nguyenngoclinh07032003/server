// Kiểm thử hồi quy cho các lỗ hổng đã vá (đợt rà bảo mật 13/11):
// 1) sanitizeRichText bị lách bằng thẻ lồng nhau; 2) chợ việc lộ SĐT / số nhà khách; 3) khách huỷ đơn khi thợ đã xuất phát;
// 4) cổng xác thực email "fail-open".
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeRichText } from '../../../src/shared/utils/security.js';
import { createTechnicianJobsService } from '../../../src/modules/technician-jobs/technician-jobs.service.js';
import { createCustomerRequestsService } from '../../../src/modules/customer-requests/customer-requests.service.js';
import { noopDispatch } from '../../../src/modules/dispatch/dispatch.service.js';
import { noopNotifier } from '../../../src/modules/notifications/notifications.notifier.js';

const noTx = async (work) => work({});
const hasDangerousTag = (s) => /<\s*\/?\s*(script|iframe|svg|object|embed)\b/i.test(s);

test('sanitizeRichText: thẻ lồng nhau không ghép lại được thành <script>', () => {
  const attacks = [
    '<scr<script></script>ipt>alert(1)</scr<script></script>ipt>',
    '<scr<scr<script></script>ipt>ipt>alert(1)',
    `${'<scr'.repeat(40)}<script></script>${'ipt>'.repeat(40)}alert(1)`,
    '<<script>script>alert(1)<</script>/script>',
    '<iframe src="https://evil.example"></iframe>',
    '<svg onload=alert(1)>',
    '<img src=x onerror="alert(1)">',
  ];
  for (const a of attacks) {
    const out = sanitizeRichText(a);
    assert.equal(hasDangerousTag(out), false, `còn thẻ nguy hiểm: ${JSON.stringify(a)} -> ${JSON.stringify(out)}`);
    assert.equal(/on\w+\s*=/i.test(out), false, `còn event handler: ${JSON.stringify(out)}`);
  }
  // Văn bản thường giữ nguyên.
  assert.equal(sanitizeRichText('Máy lạnh kêu to, 2 > 1, giá < 500k'), 'Máy lạnh kêu to, 2 > 1, giá < 500k');
});

test('Chợ việc: thợ chưa nhận việc chỉ thấy SĐT che và khu vực (không số nhà)', async () => {
  const repo = {
    async listOpenRequests() {
      return [{
        request_id: '9', request_code: 'REQ-9', request_status: 'RECEIVED', problem_description: 'Máy lạnh chảy nước',
        preferred_time: null, service_address_snapshot: '12 ngõ 34 Láng Hạ, Phường Láng, Hà Nội',
        contact_name_snapshot: 'Khách Một', contact_phone_snapshot: '0912345678', created_at: new Date(), items: [],
      }];
    },
  };
  const service = createTechnicianJobsService({ dispatch: noopDispatch, transaction: noTx, repository: () => repo, notifier: noopNotifier });
  const [item] = (await service.listOpenRequests(null)).items;
  assert.equal(item.contact_phone, '091****678');
  assert.equal(item.address_text, 'Phường Láng, Hà Nội');
  assert.ok(!item.address_text.includes('12 ngõ'), 'không lộ số nhà');
});

function cancelService({ travelStartedAt = null, visitStatus = 'SCHEDULED' } = {}) {
  const cancelled = [];
  const repo = {
    async findOrCreateCustomer() { return { customer_id: '1' }; },
    async findRequestById(id) {
      return { request_id: String(id), request_code: `R${id}`, customer_id: '1', request_status: 'ASSIGNED', preferred_time: null, items: [], visits: [], status_history: [], quotations: [] };
    },
    async cancelRequest({ requestId }) { cancelled.push(String(requestId)); },
  };
  const dispatch = () => ({
    async activeAssignment() { return { assignment_id: '5', travel_started_at: travelStartedAt, visit: { visit_status: visitStatus } }; },
    async releaseForCancel() {},
    async onRequestCancelled() {},
  });
  const service = createCustomerRequestsService({
    dispatch, transaction: noTx, repository: () => repo, notifier: noopNotifier,
    billing: () => ({ async bookingPricing() { return { amounts: null, voucher: null, pricing_pending: true }; }, async consumeWalletVoucher() {}, async releaseWalletVoucher() { return false; } }),
  });
  return { service, cancelled };
}

test('Huỷ đơn: thợ đã xuất phát (kể cả đơn không có giờ hẹn) thì khách không tự huỷ', async () => {
  const onWay = cancelService({ travelStartedAt: new Date() });
  await assert.rejects(onWay.service.cancelRequest('7', '5', { reason: 'Đổi ý không sửa nữa' }), (e) => e.status === 409 && e.code === 'CANCEL_TOO_LATE');
  assert.deepEqual(onWay.cancelled, []);

  const working = cancelService({ visitStatus: 'IN_PROGRESS' });
  await assert.rejects(working.service.cancelRequest('7', '5', { reason: 'Đổi ý không sửa nữa' }), (e) => e.code === 'CANCEL_TOO_LATE');
});

test('Ngoài bảo hành: chưa có báo giá khách duyệt thì không nộp biên bản được (tránh sửa có phí thành 0đ)', async () => {
  const mkJob = (quotations) => ({
    assignment_id: '500', technician_id: '30', assignment_status: 'ACTIVE', visit_id: '100', completed_at: null,
    visit: {
      visit_id: '100', request_id: '1', visit_status: 'IN_PROGRESS',
      request: { request_id: '1', request_code: 'BH-1', request_status: 'IN_PROGRESS', request_type: 'WARRANTY',
        out_of_warranty_at: new Date(), quotations, items: [] },
    },
  });
  const completed = [];
  const repoFor = (job) => ({
    async findJob() { return structuredClone(job); },
    async updateVisit() { completed.push('visit'); },
    async updateAssignment() {},
    async changeRequestStatus() {},
  });
  const svc = (job) => createTechnicianJobsService({
    dispatch: noopDispatch, transaction: noTx, repository: () => repoFor(job), notifier: noopNotifier,
    billing: () => ({ async settleAfterWork() { return 'PENDING_PAYMENT'; }, async recordCashByTechnician() { return { amount: 0 }; } }),
  });
  const body = { work_performed: 'Thay tụ quạt, chạy thử ổn định' };
  await assert.rejects(svc(mkJob([])).completeJob('30', '500', body), (e) => e.status === 409 && e.code === 'QUOTATION_REQUIRED');
  await assert.rejects(svc(mkJob([{ quotation_status: 'SENT', items: [] }])).completeJob('30', '500', body), (e) => e.code === 'QUOTATION_REQUIRED');
  assert.deepEqual(completed, [], 'không ghi biên bản khi bị chặn');
});

test('Cổng xác thực email: lỗi đọc DB thì ném lỗi (fail-closed, không nuốt thành 403 sai)', async () => {
  const { createCustomerRequestsRepository } = await import('../../../src/modules/customer-requests/customer-requests.repository.js');
  const { createSequelize } = await import('../../../src/config/sequelize.js');
  // Repository lấy model từ context.sequelize: dùng instance riêng (không kết nối) và thay query,
  // để test không chạm DB thật (trước đây chạy qua DB thật nên kết quả phụ thuộc dữ liệu / tunnel).
  const stubbed = (query) => Object.assign(createSequelize('postgres://u:p@127.0.0.1:1/none'), { query });
  const repo = createCustomerRequestsRepository({ sequelize: stubbed(async () => { throw new Error('db down'); }) });
  await assert.rejects(() => repo.isCustomerEmailVerified('1'), /db down/);
  const repo2 = createCustomerRequestsRepository({ sequelize: stubbed(async () => [[]]) });
  assert.equal(await repo2.isCustomerEmailVerified('1'), false);
  const repo3 = createCustomerRequestsRepository({ sequelize: stubbed(async () => [[{ email_verified: true }]]) });
  assert.equal(await repo3.isCustomerEmailVerified('1'), true, 'đọc được và đã xác thực -> true');
});
