// Bảo hành linh kiện (23/11/2026, Cách 2 — bảng material_warranty): số ngày chụp lúc báo giá, kích hoạt khi nghiệm thu PASSED,
// văn phòng đổi linh kiện mới (bảo hành phần còn lại) hoặc hủy. Chỉ hiển thị, không đổi luật gửi bảo hành BH-.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  materialWarrantyDays, replacementWindow, materialWarrantyStatus, toMaterialWarranty, partWarrantyCode,
} from '../../../src/modules/material-warranties/material-warranties.policy.js';
import { createMaterialWarrantiesService } from '../../../src/modules/material-warranties/material-warranties.service.js';
import { quotationItemInputSchema } from '../../../src/modules/technician-jobs/technician-jobs.validator.js';
import { createOfficeRecordsService } from '../../../src/modules/office-records/office-records.service.js';
import { toCustomerRequestDetail } from '../../../src/modules/customer-requests/customer-requests.mapper.js';

const now = new Date('2026-11-23T03:00:00Z'); // 10:00 ngày 23/11 giờ VN

test('Mã bảo hành linh kiện mua ngoài tự sinh: BHLK-<mã đơn>, từ linh kiện thứ 2 thêm -n; trả ra trong warranty_code', () => {
  assert.equal(partWarrantyCode('REQ-7', 1), 'BHLK-REQ-7');
  assert.equal(partWarrantyCode('REQ-7', 2), 'BHLK-REQ-7-2');
  assert.equal(toMaterialWarranty({ material_warranty_id: 1, warranty_days: 30, warranty_status: 'PENDING', warranty_code: 'BHLK-REQ-7' }, now).warranty_code, 'BHLK-REQ-7');
  assert.equal(toMaterialWarranty({ material_warranty_id: 2, warranty_days: 30, warranty_status: 'PENDING' }, now).warranty_code, null, 'vật tư HRMSS');
});

test('Số ngày bảo hành linh kiện: vật tư HRMSS lấy từ danh mục, mua ngoài lấy số thợ nhập; không có -> null', () => {
  assert.equal(materialWarrantyDays({ external_purchase: false }, { warranty_days: 180 }), 180);
  assert.equal(materialWarrantyDays({ external_purchase: false, warranty_days: 999 }, { warranty_days: null }), null, 'vật tư tiêu hao');
  assert.equal(materialWarrantyDays({ external_purchase: false }, null), null, 'không gắn vật tư danh mục');
  assert.equal(materialWarrantyDays({ external_purchase: true, warranty_days: 365 }, { warranty_days: 30 }), 365);
  assert.equal(materialWarrantyDays({ external_purchase: true }, null), null);
});

test('Báo giá: số ngày / mã hãng chỉ cho linh kiện mua ngoài; mã hãng cần số ngày; serial chỉ cho MATERIAL / OTHER', () => {
  const base = { item_type: 'MATERIAL', description_snapshot: 'Tụ đề 35uF', quantity: 1, unit_price: 150000 };
  assert.equal(quotationItemInputSchema.safeParse({ ...base, external_purchase: true, warranty_days: 180,
    external_warranty_code: 'HANG-123', serial_number: 'SN-1' }).success, true);
  assert.equal(quotationItemInputSchema.safeParse({ ...base, material_id: 3, serial_number: 'SN-2' }).success, true);
  assert.equal(quotationItemInputSchema.safeParse({ ...base, warranty_days: 180 }).success, false, 'vật tư HRMSS lấy theo danh mục');
  assert.equal(quotationItemInputSchema.safeParse({ ...base, external_purchase: true, external_warranty_code: 'X' }).success, false);
  assert.equal(quotationItemInputSchema.safeParse({ ...base, item_type: 'LABOR', serial_number: 'SN' }).success, false);
});

test('Trạng thái hiển thị theo ngày VN; đổi mới chỉ khi ACTIVE còn hạn và giữ nguyên ngày hết hạn', () => {
  const row = (over) => ({ material_warranty_id: 1, warranty_days: 180, warranty_status: 'ACTIVE',
    warranty_start_date: '2026-06-01', warranty_end_date: '2026-11-28', replaces_id: null, ...over });
  assert.equal(materialWarrantyStatus(row({ warranty_status: 'PENDING', warranty_start_date: null, warranty_end_date: null }), now), 'PENDING');
  assert.equal(materialWarrantyStatus(row({ warranty_end_date: '2027-01-01' }), now), 'VALID');
  assert.equal(materialWarrantyStatus(row({ warranty_start_date: '2026-11-24', warranty_end_date: '2027-05-23' }), now), 'PENDING',
    'đã nghiệm thu nhưng chưa tới ngày hiệu lực');
  assert.equal(materialWarrantyStatus(row(), now), 'EXPIRING_SOON');
  assert.equal(materialWarrantyStatus(row({ warranty_end_date: '2026-11-22' }), now), 'OUT_OF_WARRANTY');
  assert.equal(materialWarrantyStatus(row({ warranty_status: 'VOID' }), now), 'VOID');

  assert.deepEqual(replacementWindow(row(), now), { warranty_start_date: '2026-11-23', warranty_end_date: '2026-11-28' });
  assert.equal(replacementWindow(row({ warranty_end_date: '2026-11-22' }), now), null, 'hết hạn');
  assert.equal(replacementWindow(row({ warranty_status: 'PENDING' }), now), null, 'chưa nghiệm thu');

  const card = toMaterialWarranty(row(), now);
  assert.deepEqual([card.remaining_days, card.replaces_id, card.starts_at], [5, null, '2026-06-01']);
});

function warrantyRepo(rows) {
  const state = { rows: rows.map((r) => ({ ...r })) };
  return {
    state,
    async findById(id, requestId) {
      return state.rows.find((r) => String(r.material_warranty_id) === String(id) && String(r.request_id) === String(requestId)) ?? null;
    },
    async update(id, fields) { const r = state.rows.find((x) => x.material_warranty_id === id); Object.assign(r, fields); return { ...r }; },
    async insert(fields) { const r = { material_warranty_id: state.rows.length + 1, ...fields }; state.rows.push(r); return { ...r }; },
  };
}

test('Văn phòng đổi linh kiện mới: dòng cũ REPLACED, dòng mới ACTIVE nối replaces_id; hủy -> VOID; dòng đã đóng -> 409', async () => {
  const farEnd = '2099-12-31';
  const repo = warrantyRepo([{ material_warranty_id: 1, request_id: 7, quotation_item_id: 70, material_id: 3, warranty_days: 180,
    warranty_status: 'ACTIVE', warranty_start_date: '2026-06-01', warranty_end_date: farEnd, external_warranty_code: 'HANG-1',
    warranty_code: 'BHLK-REQ-7' }]);
  const service = createMaterialWarrantiesService({ transaction: (w) => w({}), repository: () => repo });

  const out = await service.replace(4, '7', '1', { reason: 'Tụ phồng sau 2 tuần', serial_number: 'SN-NEW' });
  assert.equal(out.replaced.status, 'REPLACED');
  assert.equal(out.material_warranty.replaces_id, 1);
  assert.equal(out.material_warranty.expires_at, farEnd, 'bảo hành phần còn lại');
  assert.deepEqual([out.material_warranty.serial_number, out.material_warranty.external_warranty_code], ['SN-NEW', 'HANG-1']);
  assert.equal(repo.state.rows[1].quotation_item_id, 70);
  assert.equal(out.material_warranty.warranty_code, 'BHLK-REQ-7', 'linh kiện thay mới giữ mã bảo hành');
  assert.equal(repo.state.rows[0].status_changed_by, 4);

  await assert.rejects(service.replace(4, '7', '1', { reason: 'Đổi lần nữa' }), { code: 'MATERIAL_WARRANTY_NOT_ACTIVE' });
  await assert.rejects(service.replace(4, '8', '2', { reason: 'Sai đơn rồi' }), { code: 'MATERIAL_WARRANTY_NOT_FOUND' });
  await assert.rejects(service.void(4, '7', '2', { reason: 'x' }), { code: 'VALIDATION_ERROR' });

  const voided = await service.void(4, '7', '2', { reason: 'Khách tự thay linh kiện khác' });
  assert.equal(voided.material_warranty.status, 'VOID');
  await assert.rejects(service.void(4, '7', '2', { reason: 'Hủy lần hai' }), { code: 'MATERIAL_WARRANTY_CLOSED' });
});

test('Biên bản PASSED kích hoạt bảo hành linh kiện (kể cả dịch vụ không có bảo hành), ngày bắt đầu = ngày nghiệm thu VN', async () => {
  const calls = [];
  const updates = [];
  const repo = {
    async findRequest() {
      return { request_id: 5, request_code: 'REQ-5', request_status: 'COMPLETED', request_type: 'STANDARD', warranty_days: null };
    },
    async finishedAt() { return new Date('2026-11-21T03:00:00Z'); },
    async updateRequest(id, fields) { updates.push([id, fields]); },
    async activateMaterialWarranties(id, startYmd) { calls.push([id, startYmd]); return 2; },
    async insertAcceptance(f) { return { acceptance_id: calls.length + 1, ...f }; },
  };
  const service = createOfficeRecordsService({ transaction: (w) => w({}), repository: () => repo });

  const failed = await service.createAcceptance(3, 5, { acceptance_outcome: 'FAILED', customer_confirmation_method: 'PAPER' });
  assert.equal(failed.material_warranties_started, 0);
  assert.equal(calls.length, 0, 'FAILED không kích hoạt');

  const ok = await service.createAcceptance(3, 5, {
    acceptance_outcome: 'PASSED', customer_confirmation_method: 'PAPER', acceptance_date: '2026-11-21T20:00:00Z' });
  // Dịch vụ không có bảo hành: vẫn có GĐ1 (3 ngày tái khám), KHÔNG có GĐ2, và linh kiện vẫn kích hoạt từ 22/11.
  // Đặc tả 01/12/2026: dịch vụ không bảo hành -> không ghi ngày bảo hành dịch vụ; linh kiện vẫn kích hoạt.
  assert.equal(ok.warranty_started, null);
  assert.equal(ok.membership_support_started, null);
  assert.equal(ok.material_warranties_started, 2);
  assert.equal(updates.length, 0);
  assert.deepEqual(calls, [[5, '2026-11-22']], '03:00 ngày 22/11 giờ VN -> hiệu lực ngay 22/11');
});

test('Chi tiết đơn: mỗi dòng báo giá kèm warranties (cũ trước)', () => {
  const detail = toCustomerRequestDetail({
    request_id: 1, request_code: 'REQ-1', request_type: 'STANDARD', request_status: 'COMPLETED',
    items: [], visits: [], status_history: [],
    quotations: [{ quotation_id: 1, total_amount: 0, items: [{
      quotation_item_id: 9, item_type: 'MATERIAL', description_snapshot: 'Tụ', quantity: 1, unit_price: 1,
      warranties: [
        { material_warranty_id: 12, warranty_days: 180, warranty_status: 'PENDING', replaces_id: 11 },
        { material_warranty_id: 11, warranty_days: 180, warranty_status: 'VOID', status_reason: 'Nhập sai' },
      ],
    }, { quotation_item_id: 10, item_type: 'LABOR', description_snapshot: 'Công', quantity: 1, unit_price: 1 }] }],
  });
  const [withWarranty, labor] = detail.quotations[0].items;
  assert.deepEqual(withWarranty.warranties.map((w) => [w.material_warranty_id, w.status]), [[11, 'VOID'], [12, 'PENDING']]);
  assert.deepEqual(labor.warranties, []);
});
