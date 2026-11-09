// Ghép thành database/hrmss_full_setup_final.sql:
//   1. Phần CẤU TRÚC của hrmss_v2.sql (bỏ khối dữ liệu mẫu "11. DỮ LIỆU KHỞI TẠO" trở đi)
//   2. Mọi file database/migrations/*.sql (theo tên)
//   3. seed_master_data_final.sql (dữ liệu mặc định: vai trò, quyền, chức danh, danh mục, dịch vụ, vật tư)
// Kết quả chạy được trên DB TRỐNG lẫn DB ĐANG CÓ DỮ LIỆU: cái gì đã có thì bỏ qua, không xóa dữ liệu.
// Chạy lại sau mỗi lần sửa file nguồn:  node database/build_full_setup.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');

// Cắt hrmss_v2.sql tại khối seed: chỉ giữ CREATE SCHEMA/FUNCTION/TABLE + trigger updated_at.
const SEED_MARKER = '-- 11. DỮ LIỆU KHỞI TẠO';
const v2 = read('hrmss_v2.sql');
const cut = v2.indexOf(SEED_MARKER);
if (cut < 0) throw new Error(`Không thấy "${SEED_MARKER}" trong hrmss_v2.sql`);
const v2Schema = v2.slice(0, cut).replace(/(\n-- =+\s*)+$/, '').trimEnd();

const migrations = fs.readdirSync(path.join(dir, 'migrations'))
  .filter((f) => /^\d{8}_.+\.sql$/.test(f)).sort()
  .map((f) => [`migrations/${f}`, 'Migration', read(`migrations/${f}`)]);
const parts = [
  ['hrmss_v2.sql', 'Cấu trúc baseline v2 (chỉ phần CREATE, không dữ liệu mẫu)', v2Schema],
  ...migrations,
  ['seed_master_data_final.sql', 'Dữ liệu mặc định (vai trò, quyền, chức danh, danh mục, dịch vụ, vật tư)', read('seed_master_data_final.sql')],
  // Chạy lại sau seed: DB mới chưa có quyền gốc (user.read.all, role.read...) khi migration chạy lần đầu.
  ['migrations/20261114_rbac_dynamic_menu.sql', 'Chạy lại sau seed: gắn đủ quyền mặc định và quyền của menu (idempotent)', read('migrations/20261114_rbac_dynamic_menu.sql')],
  ['seed_demo_data.sql', 'Dữ liệu MẪU giả lập (tài khoản 5 role, khách, 6 đơn); tự dừng nếu DB đã có tài khoản thật', read('seed_demo_data.sql')],
];
const bar = '-- ' + '='.repeat(78);
const out = [
  bar,
  '-- HRMSS (SEP490_G81) - SCRIPT DATABASE HOÀN CHỈNH 42 BẢNG (PostgreSQL >= 15)',
  '--',
  '-- Chạy được trên DB TRỐNG lẫn DB ĐANG CÓ DỮ LIỆU (VPS):',
  '--   * Bảng/cột/ràng buộc đã có -> bỏ qua (IF NOT EXISTS); chạy lại nhiều lần vẫn an toàn.',
  '--   * Dữ liệu mặc định trùng khóa -> bỏ qua (ON CONFLICT DO NOTHING), không ghi đè.',
  '--   * CÓ XÓA 8 bảng + 4 cột app không còn dùng (KHỐI 20261114, 20261115; DB trống thì không có gì để xóa):',
  '--       request_message, customer_favorite_service, user_device_token, commission_policy, loyalty_tier,',
  '--       technician_reputation, technician_reputation_event, customer_device;',
  '--       service_request.device_id, technician_assignment.customer_qr_verified_at,',
  '--       user_location_state.is_online, user_location_state.online_changed_at.',
  '--     Dữ liệu trong các bảng/cột này MẤT HẲN -> bắt buộc sao lưu trước khi chạy trên VPS.',
  '--   * Khối cuối (seed_demo_data.sql) nạp DỮ LIỆU MẪU GIẢ để chạy thử trên DB local:',
  '--     tài khoản admin / manager01 / staff01 / tech01..03 / customer01..02, mật khẩu chung Hrmss@2026,',
  '--     3 khách, 4 địa chỉ, 6 đơn ở 6 trạng thái, báo giá, đánh giá, điểm, voucher, thông báo.',
  '--     DB đã có tài khoản thật (VPS) -> khối này tự báo lỗi và ROLLBACK, các khối trước vẫn giữ nguyên.',
  '--     Trên VPS: chạy từng file migration thay vì file này.',
  '--',
  '-- DB đang có dữ liệu: SAO LƯU trước khi chạy',
  '--   docker exec hrmss-postgres pg_dump -U postgres -d hrmss -n hrmss -F c -f /tmp/hrmss_backup.dump',
  '--',
  '-- Cách chạy:  psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f database/hrmss_full_setup_final.sql',
  '--             (VPS) docker exec -i hrmss-postgres psql -U postgres -d hrmss -v ON_ERROR_STOP=1 < database/hrmss_full_setup_final.sql',
  '--             hoặc DBeaver: mở file -> Execute SQL Script (Alt + X).',
  '-- DB mới: tạo ADMIN đầu tiên bằng  npm run bootstrap:admin --workspace backend',
  '--',
  '-- 42 BẢNG SAU KHI CHẠY  ([APP] = app mobile Khách/Thợ dùng -> backend phải có API; [WEB] = chỉ web văn phòng)',
  '--   Tài khoản  [APP] role, user_account, user_information        [WEB] permission, role_permission, position',
  '--   Khách hàng [APP] customer, service_address, voucher, customer_voucher, loyalty_point_transaction',
  '--   Danh mục   [APP] service_category, service, service_image, material, technician_specialty',
  '--   Đơn hàng   [APP] service_request, service_request_service, request_status_history, repair_visit,',
  '--                    technician_assignment, diagnosis, material_usage, repair_progress_update, attachment,',
  '--                    customer_review, open_request_decline',
  '--   Thợ        [APP] user_location_state                         [WEB] technician_shift, schedule_change_history',
  '--   Tiền       [APP] quotation, quotation_item, payment, online_payment_transaction (VietQR)',
  '--              [WEB] repair_result_review, acceptance_record, invoice_record,',
  '--                    collection_handover, collection_handover_item, receivable_follow_up',
  '--   Thông báo  [APP] notification                                [WEB] menu (sidebar động theo quyền)',
  '--   => App: 30 bảng, chỉ web: 12 bảng.',
  '--',
  '-- File GHÉP TỰ ĐỘNG bằng `node database/build_full_setup.mjs`. Sửa file nguồn rồi chạy lại script,',
  '-- KHÔNG sửa trực tiếp file này. Nguồn:',
  ...parts.map(([f, d], i) => `--   ${i + 1}. database/${f}  -- ${d}`),
  bar,
];
parts.forEach(([f, d, sql], i) => {
  out.push('', '', bar, `-- KHỐI ${i + 1}/${parts.length}: database/${f}`, `-- ${d}`, bar, '', sql.trimEnd(), '');
});
out.push('', bar, '-- KIỂM TRA SAU KHI CHẠY (mong đợi 42 bảng)', bar,
  "SELECT count(*) AS so_bang FROM information_schema.tables WHERE table_schema = 'hrmss' AND table_type = 'BASE TABLE';");
fs.writeFileSync(path.join(dir, 'hrmss_full_setup_final.sql'), out.join('\n') + '\n');
console.log(`Đã ghép ${parts.length} phần -> database/hrmss_full_setup_final.sql`);
parts.forEach(([f], i) => console.log(`  ${i + 1}. ${f}`));
