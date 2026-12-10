import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { TestDatabase } from '../testing/database.js';
import { createTechnicianJobsService } from '../src/modules/technician-jobs/technician-jobs.service.js';
import { createCustomerRequestsService } from '../src/modules/customer-requests/customer-requests.service.js';
import { createOfficeRequestsService } from '../src/modules/office-requests/office-requests.service.js';
import { createMaterialWarrantiesService } from '../src/modules/material-warranties/material-warranties.service.js';
import { createMaterialWarrantyRepository } from '../src/modules/material-warranties/material-warranties.repository.js';
import { withTransaction } from '../src/db/transaction.js';
import { vnYmd } from '../src/shared/utils/vn-date.js';

const enabled = Boolean(process.env.PG_TEST_DATABASE_URL) && /^hrmss_test_[a-f0-9]{16}$/.test(process.env.DB_NAME ?? '');

test('Bảo hành linh kiện từ payload app đến PostgreSQL và DTO khách/văn phòng', { skip: !enabled }, async () => {
  const db = new TestDatabase({ connectionString: process.env.PG_TEST_DATABASE_URL });
  await db.connect();
  const tag = 'pw' + randomBytes(4).toString('hex');
  const one = async (sql, bind = []) => (await db.query(sql, bind)).rows[0];
  try {
    const user = async (role, name) => (await one(`INSERT INTO hrmss.user_account (role_id, username, email, password_hash)
      SELECT role_id, $1::text, $1::text || '@example.com', 'x' FROM hrmss.role WHERE role_code = $2 RETURNING user_id::text`,
    [`${tag}_${name}`, role])).user_id;
    const manager = await user('MANAGER', 'manager');
    const customerUser = await user('CUSTOMER', 'customer');
    const technician = await user('TECHNICIAN', 'technician');
    const customer = await one(`INSERT INTO hrmss.customer (user_id, customer_name, phone)
      VALUES ($1, 'Khách kiểm thử', '0900000000') RETURNING customer_id::text`, [customerUser]);
    const requestCode = tag.toUpperCase();
    const request = await one(`INSERT INTO hrmss.service_request (request_code, customer_id, created_by,
      service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status)
      VALUES ($1, $2, $3, '1 Phố Test, Hà Nội', 'Khách kiểm thử', '0900000000', 'IN_PROGRESS') RETURNING request_id::text`,
    [requestCode, customer.customer_id, customerUser]);
    const visit = await one(`INSERT INTO hrmss.repair_visit (request_id, visit_number, visit_status)
      VALUES ($1, 1, 'IN_PROGRESS') RETURNING visit_id::text`, [request.request_id]);
    const job = await one(`INSERT INTO hrmss.technician_assignment (visit_id, technician_id, assigned_by, assignment_source,
      assignment_status, started_at) VALUES ($1, $2, $3, 'MANAGER', 'ACTIVE', statement_timestamp() AT TIME ZONE 'UTC')
      RETURNING assignment_id::text`, [visit.visit_id, technician, manager]);
    const stock = await one(`INSERT INTO hrmss.material (material_name, unit_of_measure, warranty_days)
      VALUES ($1, 'cái', 90) RETURNING material_id::text`, [tag]);
    const items = [
      { item_type: 'MATERIAL', external_purchase: true, description_snapshot: 'Tụ mua ngoài', quantity: 1,
        unit_price: 150000, warranty_days: 180, external_warranty_code: 'HANG-1', serial_number: 'SN-1' },
      { item_type: 'MATERIAL', external_purchase: true, description_snapshot: 'Bo mạch mua ngoài', quantity: 1,
        unit_price: 250000, warranty_days: 365 },
      { item_type: 'MATERIAL', external_purchase: true, description_snapshot: 'Vật tư tiêu hao', quantity: 1, unit_price: 10000 },
      { item_type: 'MATERIAL', material_id: stock.material_id, description_snapshot: 'Linh kiện HRMSS', quantity: 1, unit_price: 100000 },
    ];
    const technicians = createTechnicianJobsService();
    await technicians.submitQuotation(technician, job.assignment_id, { items });
    const getDetail = async () => (await createCustomerRequestsService().getRequestDetail(customerUser, request.request_id)).request;
    let detail = await getDetail();
    const quotation = detail.quotations[0];
    const byName = (name) => quotation.items.find((item) => item.description_snapshot === name);
    const external = byName('Tụ mua ngoài').warranties[0];
    assert.equal(external.warranty_code, `BHLK-${requestCode}`);
    assert.equal(external.external_warranty_code, 'HANG-1');
    assert.equal(external.serial_number, 'SN-1');
    assert.equal(external.status, 'PENDING');
    assert.equal(byName('Bo mạch mua ngoài').warranties[0].warranty_code, `BHLK-${requestCode}-2`);
    assert.deepEqual(byName('Vật tư tiêu hao').warranties, []);
    const internal = byName('Linh kiện HRMSS').warranties[0];
    assert.equal(internal.warranty_days, 90);
    // Từ 10/12/2026 vật tư kho cũng được cấp mã BHLK (đánh số tiếp theo thứ tự dòng báo giá).
    assert.equal(internal.warranty_code, `BHLK-${requestCode}-3`);
    const office = (await createOfficeRequestsService().getRequest(request.request_id)).request;
    assert.deepEqual(office.quotations[0].items.map((item) => item.warranties), quotation.items.map((item) => item.warranties));

    await db.query("UPDATE hrmss.quotation SET quotation_status = 'APPROVED', customer_decision = 'APPROVED' WHERE quotation_id = $1", [quotation.quotation_id]);
    const activated = await withTransaction((tx) => createMaterialWarrantyRepository(tx).activateForRequest(request.request_id, vnYmd(new Date())));
    assert.equal(activated, 3);
    const replacements = createMaterialWarrantiesService();
    const replaced = await replacements.replace(manager, request.request_id, external.material_warranty_id, { reason: 'Đổi linh kiện kiểm thử' });
    assert.equal(replaced.material_warranty.warranty_code, external.warranty_code);
    assert.equal(replaced.replaced.status, 'REPLACED');
    assert.equal(replaced.material_warranty.status, 'VALID');
    const stockReplaced = await replacements.replace(manager, request.request_id, internal.material_warranty_id, { reason: 'Đổi vật tư HRMSS' });
    assert.equal(stockReplaced.material_warranty.warranty_code, internal.warranty_code);

    // Dữ liệu cũ chưa có mã vẫn đọc và thay thế được.
    await db.query('UPDATE hrmss.material_warranty SET warranty_code = NULL WHERE material_warranty_id = $1', [replaced.material_warranty.material_warranty_id]);
    const legacy = await replacements.replace(manager, request.request_id, replaced.material_warranty.material_warranty_id, { reason: 'Kiểm thử dữ liệu cũ' });
    assert.equal(legacy.material_warranty.warranty_code, null);
    detail = await getDetail();
    assert.ok(detail.quotations[0].items.some((item) => item.warranties.some((w) => w.warranty_code === null)));

    // Báo giá bị sửa lại xóa dòng PENDING (mã -2): mã tiếp theo vẫn đi sau số lớn nhất (-3), không cấp lại -3.
    await db.query('DELETE FROM hrmss.material_warranty WHERE request_id = $1 AND warranty_code = $2', [request.request_id, `BHLK-${requestCode}-2`]);
    const [next] = await withTransaction((tx) => createMaterialWarrantyRepository(tx).nextPartCodes(request.request_id, 1));
    assert.equal(next, `BHLK-${requestCode}-4`);
  } finally {
    await db.end();
  }
});
