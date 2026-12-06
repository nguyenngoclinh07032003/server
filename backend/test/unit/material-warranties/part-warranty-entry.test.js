// Bảo hành linh kiện (27/11/2026): trước đây vật tư HRMSS không có chỗ nhập số ngày bảo hành (bảng material không có API
// ghi) và linh kiện mua ngoài thợ bỏ trống số ngày thì không có bảo hành. Nay:
//   1. Văn phòng / quản lý đặt số ngày bảo hành cho vật tư (PATCH /office/materials/:id/warranty).
//   2. Văn phòng nhập bảo hành linh kiện mua ngoài sau khi thợ gắn ảnh hóa đơn (PUT /office/requests/:id/quotation-items/:itemId/warranty).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMaterialsService } from '../../../src/modules/materials/materials.service.js';
import { createMaterialWarrantiesService } from '../../../src/modules/material-warranties/material-warranties.service.js';
import { toCustomerRequestDetail } from '../../../src/modules/customer-requests/customer-requests.mapper.js';

test('Vật tư: đặt số ngày bảo hành 1..3650 hoặc null (không bảo hành); danh sách trả warranty_days', async () => {
  const rows = [
    { material_id: 1, material_name: 'Gas R32', unit_of_measure: 'kg', unit_price: '150000', warranty_days: null },
    { material_id: 2, material_name: 'Tụ đề 35uF', unit_of_measure: 'cái', unit_price: '120000', warranty_days: null },
  ];
  const updates = [];
  const service = createMaterialsService({ repository: () => ({
    async listPublic() { return rows.map((r) => ({ ...r })); },
    async findById(id) { return rows.find((r) => String(r.material_id) === String(id)) ?? null; },
    async updateWarrantyDays(id, days) { updates.push([id, days]); rows.find((r) => String(r.material_id) === String(id)).warranty_days = days; },
  }) });

  const out = await service.setWarrantyDays(5, '2', { warranty_days: '180' });
  assert.deepEqual(out.material, { material_id: 2, material_name: 'Tụ đề 35uF', unit_of_measure: 'cái', unit_price: 120000, warranty_days: 180 });
  assert.equal((await service.setWarrantyDays(5, '2', { warranty_days: null })).material.warranty_days, null, 'vật tư tiêu hao');
  assert.deepEqual(updates, [['2', 180], ['2', null]]);

  for (const bad of [{ warranty_days: 0 }, { warranty_days: 3651 }, { warranty_days: 1.5 }, {}, { warranty_days: 30, x: 1 }]) {
    await assert.rejects(service.setWarrantyDays(5, '2', bad), { code: 'VALIDATION_ERROR' }, JSON.stringify(bad));
  }
  await assert.rejects(service.setWarrantyDays(5, 'abc', { warranty_days: 30 }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(service.setWarrantyDays(5, '99', { warranty_days: 30 }), { code: 'MATERIAL_NOT_FOUND' });

  await service.setWarrantyDays(5, '1', { warranty_days: 30 });
  const list = await service.listForOffice({ q: 'gas' });
  assert.deepEqual(list.items.map((m) => [m.material_name, m.warranty_days]), [['Gas R32', 30]]);
});

// Repo giả của bảng material_warranty + dòng báo giá.
function partRepo({ item, passedAt = null, open = null, used = 1 }) {
  const state = { inserted: [], updated: [], codes: used };
  return {
    state,
    async findQuotationItem(itemId, requestId) {
      return item && String(itemId) === '70' && String(requestId) === '7' ? { ...item } : null;
    },
    async firstPassedAcceptanceAt() { return passedAt; },
    async findOpenByItem() { return open ? { ...open } : null; },
    async nextPartCodes(requestId, count) {
      return Array.from({ length: count }, () => { state.codes += 1; return `BHLK-REQ-7-${state.codes}`; });
    },
    async update(id, fields) { state.updated.push(fields); return { ...open, ...fields }; },
    async insert(fields) { state.inserted.push(fields); return { material_warranty_id: 90, ...fields }; },
  };
}
const external = { quotation_item_id: 70, material_id: null, item_type: 'MATERIAL', is_external_purchase: true,
  receipt_attachment_id: 500, quotation_status: 'APPROVED' };
const make = (repo) => createMaterialWarrantiesService({ transaction: (w) => w({}), repository: () => repo });

test('Nhập bảo hành linh kiện mua ngoài: chỉ dòng mua ngoài, đã có ảnh hóa đơn, báo giá đã duyệt', async () => {
  const set = (item) => make(partRepo({ item })).setExternalWarranty(4, '7', '70', { warranty_days: 365 });
  await assert.rejects(set(null), { code: 'QUOTATION_ITEM_NOT_FOUND' });
  await assert.rejects(set({ ...external, is_external_purchase: false, material_id: 3 }), { code: 'NOT_EXTERNAL_PURCHASE' });
  await assert.rejects(set({ ...external, receipt_attachment_id: null }), { code: 'RECEIPT_REQUIRED' });
  await assert.rejects(set({ ...external, quotation_status: 'SENT' }), { code: 'QUOTATION_NOT_APPROVED' });
  await assert.rejects(make(partRepo({ item: external })).setExternalWarranty(4, '7', '70', { warranty_days: 0 }),
    { code: 'VALIDATION_ERROR' });
});

test('Thợ bỏ trống số ngày: văn phòng nhập -> tạo bảo hành, tự sinh mã BHLK; chưa nghiệm thu PENDING, đã nghiệm thu ACTIVE ngay', async () => {
  const pending = partRepo({ item: external });
  const a = await make(pending).setExternalWarranty(4, '7', '70', { warranty_days: 365, external_warranty_code: 'HANG-9' });
  assert.equal(a.created, true);
  assert.deepEqual([a.material_warranty.status, a.material_warranty.warranty_code, a.material_warranty.warranty_days,
    a.material_warranty.external_warranty_code], ['PENDING', 'BHLK-REQ-7-2', 365, 'HANG-9']);
  assert.equal(pending.state.inserted[0].status_changed_by, 4);

  // Nghiệm thu 20:00 UTC 21/11 = 03:00 22/11 giờ VN -> bảo hành từ 22/11 (như lúc nghiệm thu kích hoạt).
  const accepted = partRepo({ item: external, passedAt: new Date('2026-11-21T20:00:00Z') });
  const b = await make(accepted).setExternalWarranty(4, '7', '70', { warranty_days: 365 });
  assert.deepEqual([accepted.state.inserted[0].warranty_status, b.material_warranty.starts_at, b.material_warranty.expires_at],
    ['ACTIVE', '2026-11-22', '2027-11-22']);
});

test('Đã có bảo hành (thợ nhập lúc báo giá): sửa số ngày; PENDING + đã nghiệm thu thì kích hoạt; ACTIVE giữ ngày bắt đầu; dòng thay mới không sửa', async () => {
  const open = { material_warranty_id: 81, request_id: 7, quotation_item_id: 70, warranty_status: 'PENDING', warranty_days: 30,
    warranty_code: null, external_warranty_code: 'HANG-1', serial_number: 'SN-1', replaces_id: null };

  const p = partRepo({ item: external, open });
  const r1 = await make(p).setExternalWarranty(4, '7', '70', { warranty_days: 90 });
  assert.equal(r1.created, false);
  assert.deepEqual([p.state.updated[0].warranty_days, p.state.updated[0].warranty_code, p.state.updated[0].warranty_status],
    [90, 'BHLK-REQ-7-2', undefined], 'chưa nghiệm thu: vẫn PENDING, sinh mã còn thiếu');
  assert.equal('serial_number' in p.state.updated[0], false, 'không gửi serial -> giữ nguyên');

  const act = partRepo({ item: external, open, passedAt: new Date('2026-11-21T20:00:00Z') });
  await make(act).setExternalWarranty(4, '7', '70', { warranty_days: 90, serial_number: null });
  assert.deepEqual([act.state.updated[0].warranty_status, act.state.updated[0].warranty_start_date, act.state.updated[0].warranty_end_date,
    act.state.updated[0].serial_number], ['ACTIVE', '2026-11-22', '2027-02-20', null]);

  const active = partRepo({ item: external, open: { ...open, warranty_status: 'ACTIVE', warranty_code: 'BHLK-REQ-7',
    warranty_start_date: '2026-11-23', warranty_end_date: '2026-12-23' }, passedAt: new Date('2026-11-21T20:00:00Z') });
  const r3 = await make(active).setExternalWarranty(4, '7', '70', { warranty_days: 180 });
  assert.deepEqual([active.state.updated[0].warranty_end_date, active.state.updated[0].warranty_code, active.state.updated[0].warranty_start_date],
    ['2027-05-22', 'BHLK-REQ-7', undefined]);
  assert.equal(r3.material_warranty.warranty_code, 'BHLK-REQ-7', 'giữ mã cũ');

  await assert.rejects(make(partRepo({ item: external, open: { ...open, warranty_status: 'ACTIVE', replaces_id: 80 } }))
    .setExternalWarranty(4, '7', '70', { warranty_days: 30 }), { code: 'MATERIAL_WARRANTY_REPLACEMENT' });
});

test('Chi tiết đơn: warranty_entry_required = mua ngoài + có ảnh hóa đơn + báo giá đã duyệt + chưa có bảo hành đang mở', () => {
  const line = (over) => ({ quotation_item_id: 70, item_type: 'MATERIAL', description_snapshot: 'Bo mạch', quantity: 1, unit_price: 1,
    is_external_purchase: true, receipt_attachment_id: 500, warranties: [], ...over });
  const detail = (status, items) => toCustomerRequestDetail({ request_id: 1, request_code: 'REQ-1', request_type: 'STANDARD',
    request_status: 'COMPLETED', items: [], visits: [], status_history: [],
    quotations: [{ quotation_id: 1, quotation_status: status, total_amount: 0, items }] }).quotations[0].items;

  const [need, done, noReceipt, warehouse, voided] = detail('APPROVED', [
    line(),
    line({ quotation_item_id: 71, warranties: [{ material_warranty_id: 1, warranty_days: 30, warranty_status: 'PENDING' }] }),
    line({ quotation_item_id: 72, receipt_attachment_id: null }),
    line({ quotation_item_id: 73, is_external_purchase: false, receipt_attachment_id: null }),
    line({ quotation_item_id: 74, warranties: [{ material_warranty_id: 2, warranty_days: 30, warranty_status: 'VOID', status_reason: 'Nhập sai' }] }),
  ]);
  assert.deepEqual([need, done, noReceipt, warehouse, voided].map((i) => i.warranty_entry_required), [true, false, false, false, true]);
  assert.equal(detail('SENT', [line()])[0].warranty_entry_required, false, 'khách chưa duyệt');
  assert.equal(detail('APPROVED', [line({ warranties: undefined })])[0].warranty_entry_required, null, 'không tải bảo hành');
});
