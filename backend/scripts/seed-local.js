// Seed dữ liệu test cục bộ (chỉ Development/Test). Chạy lại nhiều lần an toàn: upsert theo khóa duy nhất.
// Mật khẩu chung lấy từ SEED_PASSWORD (mặc định Hrmss@2026); chỉ dùng cho DB local.
import pg from 'pg';
import { env } from '../src/config/env.js';
import { hashPassword } from '../src/shared/utils/password.js';

const PASSWORD = process.env.SEED_PASSWORD || 'Hrmss@2026';

const ACCOUNTS = [
  { username: 'seed_admin', role: 'ADMIN', status: 'ACTIVE', code: 'SEED-ADM-01', name: 'Quản trị Seed', position: 'Quản trị viên hệ thống' },
  { username: 'seed_manager', role: 'MANAGER', status: 'ACTIVE', code: 'SEED-MGR-01', name: 'Quản lý Seed', position: 'Quản lý kỹ thuật' },
  { username: 'seed_staff', role: 'OFFICE_STAFF', status: 'ACTIVE', code: 'SEED-STF-01', name: 'Nhân viên Seed', position: 'Nhân viên điều phối' },
  { username: 'seed_tech1', role: 'TECHNICIAN', status: 'ACTIVE', code: 'SEED-TEC-01', name: 'Kỹ thuật viên Một', position: 'Thợ sửa chữa', categories: [1, 2] },
  { username: 'seed_tech2', role: 'TECHNICIAN', status: 'ACTIVE', code: 'SEED-TEC-02', name: 'Kỹ thuật viên Hai', position: 'Thợ lắp đặt', categories: [3, 4, 5] },
  { username: 'seed_tech_locked', role: 'TECHNICIAN', status: 'LOCKED', code: 'SEED-TEC-03', name: 'Kỹ thuật viên Bị Khóa', position: 'Thợ bảo hành' },
  { username: 'seed_customer', role: 'CUSTOMER', status: 'ACTIVE', name: 'Khách hàng Seed' },
  { username: 'seed_customer2', role: 'CUSTOMER', status: 'ACTIVE', name: 'Khách hàng Seed Hai' },
  { username: 'seed_customer_inactive', role: 'CUSTOMER', status: 'INACTIVE', name: 'Khách hàng Ngưng Hoạt Động' },
  { username: 'seed_customer_locked', role: 'CUSTOMER', status: 'LOCKED', name: 'Khách hàng Bị Khóa' },
];

// Danh mục/dịch vụ ngừng hoạt động để test bộ lọc is_active và API công khai.
const INACTIVE_CATEGORY = { name: 'Dịch vụ ngừng kinh doanh (seed)', description: 'Danh mục ngừng hoạt động dùng để test' };
const INACTIVE_SERVICES = [
  { category: INACTIVE_CATEGORY.name, name: 'Sửa đầu đĩa DVD (seed)', price: 120000 },
  { category: 'Máy lạnh', name: 'Sửa điều hòa cửa sổ đời cũ (seed)', price: 200000 },
];

if (!['development', 'test'].includes(env.NODE_ENV)) {
  console.error('Seed only allowed in Development/Test.');
  process.exit(1);
}
if (PASSWORD.length < 8 || PASSWORD.length > 64) {
  console.error('SEED_PASSWORD phải dài 8–64 ký tự.');
  process.exit(1);
}

const client = new pg.Client({ host: env.DB_HOST, port: env.DB_PORT, user: env.DB_USER,
  password: env.DB_PASSWORD, database: env.DB_NAME, options: '-c timezone=UTC -c search_path=hrmss' });

try {
  await client.connect();
  await client.query('BEGIN');
  const passwordHash = await hashPassword(PASSWORD);
  const ids = {};

  for (const [i, a] of ACCOUNTS.entries()) {
    const { rows } = await client.query(
      `INSERT INTO user_account (role_id, username, email, password_hash, account_status, employee_code)
       VALUES ((SELECT role_id FROM role WHERE role_code = $1), $2, $3, $4, $5, $6)
       ON CONFLICT (username) DO UPDATE SET role_id = EXCLUDED.role_id, email = EXCLUDED.email,
         password_hash = EXCLUDED.password_hash, account_status = EXCLUDED.account_status,
         employee_code = EXCLUDED.employee_code, updated_at = statement_timestamp() AT TIME ZONE 'UTC'
       RETURNING user_id`,
      [a.role, a.username, `${a.username}@hrmss.local`, passwordHash, a.status, a.code ?? null]);
    const userId = rows[0].user_id;
    ids[a.username] = userId;
    const staff = a.role !== 'CUSTOMER';
    const n = String(i + 1).padStart(2, '0');
    await client.query(
      `INSERT INTO user_information (user_id, full_name, phone, address, position_id, department, hire_date,
         id_card_number, date_of_birth, bank_account, bank_name)
       VALUES ($1, $2, $3, $4, (SELECT position_id FROM position WHERE name = $5), $6, $7, $8, $9, $10, $11)
       ON CONFLICT (user_id) DO UPDATE SET full_name = EXCLUDED.full_name, phone = EXCLUDED.phone,
         address = EXCLUDED.address, position_id = EXCLUDED.position_id, department = EXCLUDED.department,
         hire_date = EXCLUDED.hire_date, id_card_number = EXCLUDED.id_card_number,
         date_of_birth = EXCLUDED.date_of_birth, bank_account = EXCLUDED.bank_account, bank_name = EXCLUDED.bank_name,
         updated_at = statement_timestamp() AT TIME ZONE 'UTC'`,
      [userId, a.name, `09000000${n}`, `${n} Nguyễn Huệ, Quận 1, TP.HCM`, a.position ?? null,
        staff ? 'Kỹ thuật' : null, staff ? '2025-01-15' : null, `0790950000${n}`, '1998-05-20',
        `10000000${n}`, 'Vietcombank']);
  }

  // Chuyên môn kỹ thuật viên, do seed_manager quản lý.
  for (const a of ACCOUNTS.filter(x => x.categories)) {
    await client.query('DELETE FROM technician_specialty WHERE technician_id = $1', [ids[a.username]]);
    for (const categoryId of a.categories) {
      await client.query(
        `INSERT INTO technician_specialty (technician_id, category_id, maintained_by)
         SELECT $1, category_id, $3 FROM service_category WHERE category_id = $2`,
        [ids[a.username], categoryId, ids.seed_manager]);
    }
  }

  // Vị trí: seed_tech1 đang chia sẻ, các tài khoản khác tắt chia sẻ.
  for (const a of ACCOUNTS) {
    const sharing = a.username === 'seed_tech1';
    await client.query(
      `INSERT INTO user_location_state (user_id, location_sharing_enabled, latitude, longitude, location_accuracy,
         location_recorded_at, location_received_at, location_session_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7)
       ON CONFLICT (user_id) DO UPDATE SET location_sharing_enabled = EXCLUDED.location_sharing_enabled,
         latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, location_accuracy = EXCLUDED.location_accuracy,
         location_recorded_at = EXCLUDED.location_recorded_at, location_received_at = EXCLUDED.location_received_at,
         location_session_expires_at = EXCLUDED.location_session_expires_at,
         updated_at = statement_timestamp() AT TIME ZONE 'UTC'`,
      sharing
        ? [ids[a.username], true, 10.7769, 106.7009, 15, new Date().toISOString(), new Date(Date.now() + 8 * 3600e3).toISOString()]
        : [ids[a.username], false, null, null, null, null, null]);
  }

  await client.query(
    `INSERT INTO service_category (category_name, description, is_active) VALUES ($1, $2, false)
     ON CONFLICT ((lower(btrim(category_name)))) DO UPDATE SET is_active = false`,
    [INACTIVE_CATEGORY.name, INACTIVE_CATEGORY.description]);
  for (const s of INACTIVE_SERVICES) {
    await client.query(
      `INSERT INTO service (category_id, service_name, description, base_price, is_active)
       VALUES ((SELECT category_id FROM service_category WHERE category_name = $1), $2, 'Dịch vụ ngừng hoạt động dùng để test', $3, false)
       ON CONFLICT (category_id, (lower(btrim(service_name)))) DO UPDATE SET is_active = false, base_price = EXCLUDED.base_price`,
      [s.category, s.name, s.price]);
  }

  await client.query('COMMIT');
  console.log(`Seed xong. Mật khẩu chung: ${process.env.SEED_PASSWORD ? '(SEED_PASSWORD)' : PASSWORD}`);
  console.table(ACCOUNTS.map(a => ({ user_id: Number(ids[a.username]), username: a.username, role: a.role, status: a.status })));
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  console.error(error.code || error.message, error.detail || '');
  process.exitCode = 1;
} finally {
  await client.end();
}
