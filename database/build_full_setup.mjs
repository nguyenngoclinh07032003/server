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
];
const bar = '-- ' + '='.repeat(78);
const out = [
  bar,
  '-- HRMSS (SEP490_G81) - SCRIPT DATABASE HOÀN CHỈNH 48 BẢNG (PostgreSQL >= 15)',
  '--',
  '-- Chạy được trên DB TRỐNG lẫn DB ĐANG CÓ DỮ LIỆU (VPS):',
  '--   * Bảng/cột/ràng buộc đã có -> bỏ qua (IF NOT EXISTS); chạy lại nhiều lần vẫn an toàn.',
  '--   * Dữ liệu mặc định trùng khóa -> bỏ qua (ON CONFLICT DO NOTHING), không ghi đè, không xóa dòng nào.',
  '--   * KHÔNG nạp dữ liệu nghiệp vụ (tài khoản, khách hàng, đơn hàng, báo giá, thanh toán...):',
  '--     các bảng này sinh ra khi người dùng thao tác chức năng trên app/web.',
  '--',
  '-- DB đang có dữ liệu: SAO LƯU trước khi chạy',
  '--   docker exec hrmss-postgres pg_dump -U postgres -d hrmss -n hrmss -F c -f /tmp/hrmss_backup.dump',
  '--',
  '-- Cách chạy:  psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f database/hrmss_full_setup_final.sql',
  '--             (VPS) docker exec -i hrmss-postgres psql -U postgres -d hrmss -v ON_ERROR_STOP=1 < database/hrmss_full_setup_final.sql',
  '--             hoặc DBeaver: mở file -> Execute SQL Script (Alt + X).',
  '-- DB mới: tạo ADMIN đầu tiên bằng  npm run bootstrap:admin --workspace backend',
  '--',
  '-- File GHÉP TỰ ĐỘNG bằng `node database/build_full_setup.mjs`. Sửa file nguồn rồi chạy lại script,',
  '-- KHÔNG sửa trực tiếp file này. Nguồn:',
  ...parts.map(([f, d], i) => `--   ${i + 1}. database/${f}  -- ${d}`),
  bar,
];
parts.forEach(([f, d, sql], i) => {
  out.push('', '', bar, `-- KHỐI ${i + 1}/${parts.length}: database/${f}`, `-- ${d}`, bar, '', sql.trimEnd(), '');
});
out.push('', bar, '-- KIỂM TRA SAU KHI CHẠY (mong đợi 48 bảng)', bar,
  "SELECT count(*) AS so_bang FROM information_schema.tables WHERE table_schema = 'hrmss' AND table_type = 'BASE TABLE';");
fs.writeFileSync(path.join(dir, 'hrmss_full_setup_final.sql'), out.join('\n') + '\n');
console.log(`Đã ghép ${parts.length} phần -> database/hrmss_full_setup_final.sql`);
parts.forEach(([f], i) => console.log(`  ${i + 1}. ${f}`));
