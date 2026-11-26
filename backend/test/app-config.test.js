import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createApp } from '../src/app.js';
import { createMaterialsService } from '../src/modules/materials/materials.service.js';
import { createPublicMaterialsRoutes } from '../src/modules/materials/materials.routes.js';
import { createAppConfigService, POINTS_EARN_RULE, LATE_MAX_COUNTED_MINUTES } from '../src/modules/app-config/app-config.service.js';
import { pointsForCompletedOrder } from '../src/shared/pricing/formulas.js';
import { assessLateness, TECH_POLICY } from '../src/modules/technician-jobs/technician-jobs.policy.js';
import { errorHandler } from '../src/shared/middlewares/error-handler.js';

// Bảng material giả: có cột nội bộ (created_at) để kiểm tra service không trả ra ngoài.
const ROWS = [
  { material_id: '1', material_name: 'Gas R32', unit_of_measure: 'kg', unit_price: '250000.00', created_at: new Date() },
  { material_id: '5', material_name: 'Ống đồng + bảo ôn', unit_of_measure: 'm', unit_price: '180000.00', created_at: new Date() },
  { material_id: '19', material_name: 'Vật tư mới', unit_of_measure: 'cái', unit_price: null, created_at: new Date() },
];

test('Bảng giá vật tư: chỉ trả id, tên, đơn vị, giá (số), số ngày bảo hành; giá null = chưa niêm yết', async () => {
  const svc = createMaterialsService({ repository: () => ({ async listPublic() { return ROWS; } }) });
  const all = await svc.listPublic({});
  assert.equal(all.total, 3);
  assert.equal(all.currency, 'VND');
  // warranty_days (27/11/2026): số ngày bảo hành linh kiện theo danh mục; null = không bảo hành.
  assert.deepEqual(all.items[0], { material_id: 1, material_name: 'Gas R32', unit_of_measure: 'kg', unit_price: 250000, warranty_days: null });
  assert.equal(all.items[2].unit_price, null);
  assert.ok(all.items.every((m) => !('created_at' in m)));
});

test('Bảng giá vật tư: ?q= tìm không dấu, không phân biệt hoa thường; tham số lạ -> 400', async () => {
  const svc = createMaterialsService({ repository: () => ({ async listPublic() { return ROWS; } }) });
  assert.deepEqual((await svc.listPublic({ q: 'ONG DONG' })).items.map((m) => m.material_id), [5]);
  assert.deepEqual((await svc.listPublic({ q: '  gas ' })).items.map((m) => m.material_id), [1]);
  assert.equal((await svc.listPublic({ q: 'không có' })).total, 0);
  await assert.rejects(svc.listPublic({ q: 'x'.repeat(101) }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(svc.listPublic({ category: 'may-lanh' }), { code: 'VALIDATION_ERROR' });
});

test('GET /customer/materials: không cần đăng nhập, có cache, lỗi tham số trả 400', async () => {
  const app = express();
  const svc = createMaterialsService({ repository: () => ({ async listPublic() { return ROWS; } }) });
  app.use('/api/v1/customer/materials', createPublicMaterialsRoutes(svc));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/api/v1/customer/materials`;
  try {
    const ok = await fetch(`${root}?q=gas`);
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(body.code, 'MATERIALS_RETRIEVED');
    assert.deepEqual(body.data.items.map((m) => m.material_name), ['Gas R32']);
    assert.match(ok.headers.get('cache-control'), /max-age=300/);
    const bad = await fetch(`${root}?limit=5`);
    assert.equal(bad.status, 400);
  } finally { server.close(); }
});

test('Chính sách công khai: lấy đúng phí kiểm tra và bán kính check-in đang cấu hình', () => {
  const cfg = createAppConfigService({ config: { INSPECTION_FEE_VND: 100000, CHECKIN_RADIUS_M: 200 } }).getPublicConfig();
  assert.equal(cfg.booking.inspection_fee_vnd, 100000);
  assert.equal(cfg.booking.max_time_window_hours, 12);
  assert.equal(cfg.check_in.radius_m, 200);
  assert.equal(cfg.check_in.gps_accuracy_cap_m, TECH_POLICY.checkInAccuracyCapM);
  assert.deepEqual(cfg.lateness.tiers.map((t) => [t.tier, t.max_minutes, t.voucher_prefix]),
    [['ok', 10, null], ['soft', 20, null], ['mid', 45, 'TRE20'], ['severe', null, 'TRE50']]);
  assert.deepEqual([cfg.technician.max_active_jobs, cfg.technician.free_release_minutes, cfg.technician.near_slot_minutes], [3, 15, 120]);
  assert.deepEqual(cfg.loyalty.tiers.map((t) => t.min_lifetime_points), [0, 200, 500, 1000]);
  assert.equal(cfg.loyalty.review_bonus_points, 20);
});

test('Chính sách công khai khớp công thức thật (chống lệch khi ai đó sửa công thức)', () => {
  // Quy tắc tích điểm.
  const per = POINTS_EARN_RULE.vnd_per_point;
  assert.equal(pointsForCompletedOrder({ request_type: 'STANDARD', amount_due: per * 7 + per - 1 }), 7);
  assert.equal(pointsForCompletedOrder({ request_type: 'STANDARD', amount_due: 0 }), POINTS_EARN_RULE.min_points_per_order);
  assert.equal(pointsForCompletedOrder({ request_type: 'WARRANTY', amount_due: per * 50 }) > 0, POINTS_EARN_RULE.warranty_orders_earn_points);
  // Số phút trễ tối đa và ranh giới các mức trễ.
  const start = new Date('2026-11-11T01:00:00Z');
  const end = new Date('2026-11-11T03:00:00Z');
  const at = (min) => assessLateness({ scheduledStart: start, scheduledEnd: end }, new Date(end.getTime() + min * 60000));
  assert.equal(at(500).minutesLate, LATE_MAX_COUNTED_MINUTES);
  const tiers = createAppConfigService({ config: {} }).getPublicConfig().lateness.tiers;
  for (const t of tiers.filter((x) => x.max_minutes != null)) {
    assert.equal(at(t.max_minutes).tier, t.tier, `${t.max_minutes} phút phải là mức ${t.tier}`);
  }
  assert.equal(at(46).tier, 'severe');
});

test('GET /config/public qua app thật: không cần token, không lộ biến môi trường bí mật', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/config/public`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.code, 'CONFIG_RETRIEVED');
    assert.equal(typeof body.data.booking.inspection_fee_vnd, 'number');
    const text = JSON.stringify(body).toLowerCase();
    for (const secret of ['jwt', 'secret', 'password', 'db_', 'redis', 'cloudinary', 'payos', 'checksum', 'api_key', 'smtp']) {
      assert.ok(!text.includes(secret), `không được lộ ${secret}`);
    }
  } finally { server.close(); }
});
