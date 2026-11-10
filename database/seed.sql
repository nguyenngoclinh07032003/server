-- ==============================================================================
-- HRMSS (SEP490_G81) - DỮ LIỆU MẶC ĐỊNH
--
-- Chạy SAU database/schema.sql. Chỉ nạp dữ liệu danh mục hệ thống (vai trò, quyền, chức danh,
-- danh mục, dịch vụ, vật tư); không nạp dữ liệu nghiệp vụ. Mọi INSERT dùng ON CONFLICT DO NOTHING.
-- ADMIN đầu tiên: npm run bootstrap:admin --workspace backend
-- ==============================================================================


-- ==============================================================================
-- PHẦN 1: Dữ liệu mặc định
-- ==============================================================================

-- ==============================================================================
-- HRMSS (SEP490_G81) - DỮ LIỆU MẶC ĐỊNH (MASTER DATA)
--
-- Chỉ nạp dữ liệu danh mục hệ thống cần có sẵn để app/web chạy được:
--   role, permission, role_permission, position, service_category, service, material.
--   (loyalty_tier, voucher, commission_policy được nạp trong migration 20261110.)
-- KHÔNG nạp dữ liệu nghiệp vụ: user_account, customer, service_address, service_request,
--   báo giá, thanh toán... Các bảng này sinh ra khi người dùng thao tác chức năng
--   (đăng ký / ADMIN tạo nhân viên / đặt đơn...). ADMIN đầu tiên: npm run bootstrap:admin --workspace backend
--
-- An toàn với DB đang có dữ liệu: mọi INSERT dùng ON CONFLICT DO NOTHING (trùng khóa -> bỏ qua,
-- không ghi đè, không xóa). Danh mục/dịch vụ/vật tư khớp appmobile/src/data.js (dbId 1..28, vật tư 1..18).
-- Chạy SAU database/schema.sql.
-- ==============================================================================

BEGIN;
SET LOCAL search_path = hrmss, public;

-- 1. Vai trò
INSERT INTO hrmss.role (role_id, role_code, role_name, description, is_internal) VALUES
(1, 'CUSTOMER',     'Khách hàng',          'Khách hàng sử dụng ứng dụng di động để đặt và theo dõi dịch vụ sửa chữa', FALSE),
(2, 'TECHNICIAN',   'Kỹ thuật viên',       'Thợ sửa chữa tiếp nhận và thực hiện công việc tại nhà khách hàng', TRUE),
(3, 'OFFICE_STAFF', 'Nhân viên văn phòng', 'Nhân viên tiếp nhận hotline, điều phối đơn, báo giá và quản lý thanh toán', TRUE),
(4, 'MANAGER',      'Quản lý vận hành',    'Giám sát điều phối, theo dõi tiến độ công việc, công nợ và báo cáo', TRUE),
(5, 'ADMIN',        'Quản trị viên',       'Quản trị hệ thống, danh mục, tài khoản nhân viên và cấu hình', TRUE)
ON CONFLICT DO NOTHING;

-- 2. Quyền
INSERT INTO hrmss.permission (permission_id, permission_code, description) VALUES
(1,  'profile.read.own',        'Read own profile'),
(2,  'profile.update.own',      'Update own profile, excluding credentials/status/role'),
(3,  'user.read.all',           'Read all accounts, excluding secrets'),
(4,  'user.create',             'Create staff accounts'),
(5,  'user.update',             'Manage account status and account fields'),
(6,  'user.role.assign',        'Assign existing roles'),
(7,  'role.read',               'Read roles'),
(8,  'permission.read',         'Read permission catalog'),
(9,  'role.permission.manage',  'Change role grants'),
(10, 'location.update.own',     'Publish own position subject to consent and shift checks'),
(11, 'location.read.all',       'View technician positions'),
(12, 'specialty.manage',        'Manage technician specialties'),
(13, 'shift.manage',            'Manage shifts'),
(14, 'schedule.manage',         'Manage schedules and assignments'),
(15, 'request.read.own',        'Read own customer requests'),
(16, 'request.create.own',      'Submit own customer requests'),
(17, 'request.update.assigned', 'Update work for assigned visits'),
(18, 'request.read.assigned',   'Read details for assigned visits'),
(19, 'request.manage',          'Manage all service requests'),
(20, 'report.read',             'Read operational and financial reports')
ON CONFLICT DO NOTHING;

-- 3. Gán quyền theo MÃ (không phụ thuộc id) — gồm cả quyền MANAGER của migration 20261106.
INSERT INTO hrmss.role_permission (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM (VALUES
  ('CUSTOMER', 'profile.read.own'), ('CUSTOMER', 'profile.update.own'),
  ('CUSTOMER', 'request.read.own'), ('CUSTOMER', 'request.create.own'),
  ('TECHNICIAN', 'profile.read.own'), ('TECHNICIAN', 'profile.update.own'), ('TECHNICIAN', 'location.update.own'),
  ('TECHNICIAN', 'request.update.assigned'), ('TECHNICIAN', 'request.read.assigned'),
  ('OFFICE_STAFF', 'profile.read.own'), ('OFFICE_STAFF', 'profile.update.own'),
  ('OFFICE_STAFF', 'request.manage'), ('OFFICE_STAFF', 'report.read'),
  ('MANAGER', 'profile.read.own'), ('MANAGER', 'profile.update.own'), ('MANAGER', 'user.read.all'),
  ('MANAGER', 'user.create'), ('MANAGER', 'user.update'), ('MANAGER', 'user.role.assign'),
  ('MANAGER', 'location.read.all'), ('MANAGER', 'shift.manage'), ('MANAGER', 'schedule.manage'),
  ('MANAGER', 'request.manage'), ('MANAGER', 'report.read'),
  ('ADMIN', 'profile.read.own'), ('ADMIN', 'profile.update.own'), ('ADMIN', 'user.read.all'),
  ('ADMIN', 'user.create'), ('ADMIN', 'user.update'), ('ADMIN', 'user.role.assign'),
  ('ADMIN', 'role.read'), ('ADMIN', 'permission.read'), ('ADMIN', 'role.permission.manage'),
  ('ADMIN', 'specialty.manage')
) AS g(role_code, permission_code)
JOIN hrmss.role r ON r.role_code = g.role_code
JOIN hrmss.permission p ON p.permission_code = g.permission_code
ON CONFLICT DO NOTHING;

-- 4. Chức danh
INSERT INTO hrmss."position" (position_id, name, description, default_salary, is_active) VALUES
(1, 'Kỹ thuật viên Điện lạnh',        'Chuyên viên kỹ thuật sửa chữa bảo dưỡng điều hòa, tủ lạnh, máy làm mát', 9500000.00, TRUE),
(2, 'Kỹ thuật viên Thiết bị gia dụng', 'Chuyên viên sửa chữa máy giặt, máy sấy, lò vi sóng, bếp từ', 9000000.00, TRUE),
(3, 'Kỹ thuật viên Cấp thoát nước',    'Chuyên viên sửa chữa đường ống nước nóng lạnh, thiết bị vệ sinh', 8500000.00, TRUE),
(4, 'Nhân viên Trực tổng đài & CSKH',  'Tiếp nhận yêu cầu dịch vụ qua Hotline/Zalo và hỗ trợ khách hàng', 7500000.00, TRUE),
(5, 'Điều phối viên dịch vụ',          'Theo dõi lịch hẹn, phân công và sắp xếp thợ đến nhà khách hàng', 8000000.00, TRUE),
(6, 'Kế toán dịch vụ & Công nợ',       'Đối soát thanh toán, theo dõi hóa đơn và công nợ khách hàng', 8500000.00, TRUE),
(7, 'Trưởng phòng Vận hành',           'Quản lý toàn bộ tiến độ công việc, chất lượng dịch vụ và nhân sự thợ', 15000000.00, TRUE),
(8, 'Quản trị viên Hệ thống',          'Quản trị kỹ thuật, phân quyền và giám sát hệ thống HRMSS', 16000000.00, TRUE)
ON CONFLICT DO NOTHING;

-- 5. Danh mục dịch vụ (appmobile CATEGORIES; type_icon = mã icon của app, icon = tên icon Lucide)
INSERT INTO hrmss.service_category (category_id, category_name, description, type_icon, icon, is_active) VALUES
(1, 'Máy lạnh',               'Vệ sinh, sạc gas, sửa chữa và bảo dưỡng định kỳ máy lạnh treo tường, âm trần, tủ đứng', 'may-lanh', 'air-vent', TRUE),
(2, 'Máy giặt/sấy',           'Vệ sinh lồng giặt cửa trên, cửa trước, sửa chữa và bảo dưỡng máy giặt quần áo', 'may-giat', 'washing-machine', TRUE),
(3, 'Tủ lạnh',                'Vệ sinh, khử khuẩn và sửa chữa tủ lạnh gia đình, tủ lạnh side-by-side', 'tu-lanh', 'refrigerator', TRUE),
(4, 'Máy nước nóng/Bồn nước', 'Vệ sinh bình nước nóng, bình năng lượng mặt trời và bồn nước sinh hoạt', 'nuoc-nong', 'heater', TRUE),
(5, 'Máy hút mùi/khói',       'Vệ sinh lưới lọc mỡ và bảo dưỡng máy hút mùi nhà bếp', 'hut-mui', 'cooking-pot', TRUE),
(6, 'Quạt điều hòa/nước',     'Vệ sinh quạt điều hòa hơi nước, quạt đứng và quạt treo tường', 'quat', 'fan', TRUE),
(7, 'Máy lọc không khí',      'Vệ sinh màng lọc và bảo dưỡng máy lọc không khí gia đình', 'loc-khong-khi', 'wind', TRUE)
ON CONFLICT DO NOTHING;

-- 6. Dịch vụ (appmobile SERVICES + REPAIR_SERVICES + LIFETIME_SERVICES, dbId 1..28).
-- Chỉ chèn khi danh mục tương ứng tồn tại (DB cũ có thể khác danh mục).
INSERT INTO hrmss.service (service_id, category_id, service_name, description, base_price, is_active)
SELECT v.service_id, v.category_id, v.service_name, v.description, v.base_price, TRUE
FROM (VALUES
  (1,  1, 'Vệ sinh máy lạnh từ 1-2.5 HP',                    'Mã App: vs-ml-1 | Giá cũ: 200.000đ | BH 60 ngày',            180000.00),
  (2,  1, 'Vệ sinh Máy lạnh Âm Trần',                        'Mã App: vs-ml-am-tran | Giá cũ: 600.000đ | BH 60 ngày',      480000.00),
  (3,  1, 'Sạc gas R410 - R32 (Inverter) máy lạnh 1HP...',   'Mã App: gas-410-1hp | BH 60 ngày',                           850000.00),
  (4,  1, 'Vệ sinh Máy lạnh Tủ Đứng',                        'Mã App: vs-ml-tu-dung | Giá cũ: 600.000đ | BH 60 ngày',      480000.00),
  (5,  1, 'Sạc gas R410 - R32 (Inverter) máy lạnh 2H...',    'Mã App: gas-410-2hp | BH 60 ngày',                           1150000.00),
  (6,  1, 'Sạc gas R22 (Mono) máy lạnh 1-1.5 HP',            'Mã App: gas-r22-1hp | BH 60 ngày',                           700000.00),
  (7,  1, 'Vệ sinh chuyên sâu máy lạnh treo tường 1-2,5 HP', 'Mã App: vs-ml-chuyen-sau | Giá cũ: 750.000đ | BH 60 ngày',   600000.00),
  (8,  1, 'Sạc gas R22 (Mono) máy lạnh 2HP-2.5HP',           'Mã App: gas-r22-2hp | BH 60 ngày',                           850000.00),
  (9,  2, 'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trên',               'Mã App: vs-mg-tren | Giá cũ: 420.000đ | BH 60 ngày',         357000.00),
  (10, 2, 'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trước',              'Mã App: vs-mg-truoc | Giá cũ: 650.000đ | BH 60 ngày',        552500.00),
  (11, 2, 'Dịch Vụ Vệ Sinh Máy Giặt Quần Áo',                'Mã App: vs-mg-quan-ao | Giá cũ: 420.000đ | BH 60 ngày',      357000.00),
  (12, 3, 'Vệ sinh Tủ lạnh ≤ 300 lít',                       'Mã App: vs-tl-300 | Giá cũ: 275.000đ | BH 60 ngày',          247500.00),
  (13, 3, 'Vệ sinh Tủ lạnh side-by-side',                    'Mã App: vs-tl-side | Giá cũ: 500.000đ | BH 60 ngày',         450000.00),
  (14, 3, 'Vệ sinh Tủ lạnh > 300 lít',                       'Mã App: vs-tl-tren300 | Giá cũ: 350.000đ | BH 60 ngày',      315000.00),
  (15, 4, 'Vệ sinh Bình nước nóng',                          'Mã App: vs-bnn | BH 60 ngày',                                250000.00),
  (16, 4, 'Vệ sinh Bình năng lượng mặt trời ≤ 300 lít',      'Mã App: vs-nlmt-300 | BH 60 ngày',                           700000.00),
  (17, 4, 'Vệ sinh Bình năng lượng mặt trời > 300 lít',      'Mã App: vs-nlmt-tren300 | BH 60 ngày',                       900000.00),
  (18, 4, 'Vệ sinh bồn nước từ 2500 đến 5000 lít',           'Mã App: vs-bon-2500 | Giá cũ: 750.000đ | BH 60 ngày',        525000.00),
  (19, 4, 'Vệ sinh bồn nước dưới 2500 lít',                  'Mã App: vs-bon-duoi | Giá cũ: 550.000đ | BH 60 ngày',        385000.00),
  (20, 5, 'Vệ sinh Máy hút mùi',                             'Mã App: vs-hut-mui | BH 60 ngày',                            350000.00),
  (21, 6, 'Vệ sinh Quạt điều hòa',                           'Mã App: vs-quat-dh | Giá cũ: 200.000đ | BH 60 ngày',         180000.00),
  (22, 6, 'Vệ sinh Quạt đứng/treo tường',                    'Mã App: vs-quat-dung | BH 60 ngày',                          150000.00),
  (23, 7, 'Vệ sinh Máy lọc không khí',                       'Mã App: vs-loc-kk | BH 60 ngày',                             250000.00),
  (24, 1, 'Kiểm tra / sửa máy lạnh không lạnh',              'Mã App: sc-ml | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày', 200000.00),
  (25, 2, 'Kiểm tra / sửa máy giặt không vắt',               'Mã App: sc-mg | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày', 200000.00),
  (26, 3, 'Kiểm tra / sửa tủ lạnh kém lạnh',                 'Mã App: sc-tl | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày', 200000.00),
  (27, 1, 'Gói bảo dưỡng trọn đời máy lạnh treo tường',      'Mã App: td-ml | Gói bảo dưỡng định kỳ | BH 60 ngày',         1200000.00),
  (28, 2, 'Gói bảo dưỡng trọn đời máy giặt',                 'Mã App: td-mg | Gói bảo dưỡng định kỳ | BH 60 ngày',         900000.00)
) AS v(service_id, category_id, service_name, description, base_price)
WHERE EXISTS (SELECT 1 FROM hrmss.service_category c WHERE c.category_id = v.category_id)
ON CONFLICT DO NOTHING;

-- 7. Vật tư (appmobile MATERIALS, id 1..18)
INSERT INTO hrmss.material (material_id, material_name, unit_of_measure) VALUES
(1,  'Gas R32',                       'kg'),
(2,  'Gas R410A',                     'kg'),
(3,  'Gas R22',                       'kg'),
(4,  'Tụ điện block máy lạnh',        'cái'),
(5,  'Ống đồng + bảo ôn',             'm'),
(6,  'Ống thoát nước',                'm'),
(7,  'Van xả máy giặt',               'cái'),
(8,  'Dây curoa máy giặt',            'sợi'),
(9,  'Bơm xả máy giặt cửa trước',     'cái'),
(10, 'Gioăng cửa tủ lạnh',            'bộ'),
(11, 'Rơ-le khởi động tủ lạnh',       'cái'),
(12, 'Cảm biến nhiệt tủ lạnh',        'cái'),
(13, 'Thanh nhiệt bình nóng lạnh',    'cái'),
(14, 'Thanh magie chống cặn',         'cái'),
(15, 'Lưới lọc máy hút mùi',          'tấm'),
(16, 'Màng lọc HEPA',                 'tấm'),
(17, 'Dung dịch vệ sinh chuyên dụng', 'chai'),
(18, 'Dây điện + CB',                 'bộ')
ON CONFLICT DO NOTHING;

-- 8. Bộ đếm id: đẩy lên ít nhất bằng id lớn nhất (không bao giờ kéo lùi) để bản ghi tạo từ app không trùng id.
DO $$
DECLARE t record; seq text; mx bigint;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('role', 'role_id'), ('permission', 'permission_id'), ('position', 'position_id'),
    ('service_category', 'category_id'), ('service', 'service_id'), ('material', 'material_id'),
    ('voucher', 'voucher_id'), ('commission_policy', 'policy_id')) AS x(tbl, col)
  LOOP
    seq := pg_get_serial_sequence(format('hrmss.%I', t.tbl), t.col);
    CONTINUE WHEN seq IS NULL;
    EXECUTE format('SELECT max(%I) FROM hrmss.%I', t.col, t.tbl) INTO mx;
    IF mx IS NOT NULL THEN
      EXECUTE format('SELECT setval(%L, GREATEST(%s, (SELECT last_value FROM %s)))', seq, mx, seq);
    END IF;
  END LOOP;
END $$;

COMMIT;


-- ==============================================================================
-- PHẦN 2: Quyền RBAC theo API hiện tại
-- ==============================================================================
-- Thay cho migration 20261114_rbac_dynamic_menu.sql (đã chạy tay trên VPS, file không còn trong repo).
-- Danh sách quyền và ma trận cấp quyền là bản sao của backend/src/shared/constants/permissions.js
-- (PERMISSIONS, NEW_PERMISSION_DESCRIPTIONS, DEFAULT_GRANTS); test/permissions-catalog.test.js đối chiếu.
--   * Mã quyền: ON CONFLICT DO NOTHING, chạy lại an toàn.
--   * Ma trận cấp quyền: CHỈ áp khi DB chưa có tài khoản nào (DB mới). DB đang chạy (VPS) giữ nguyên
--     phân quyền mà ADMIN đã chỉnh qua PUT /roles/:id/permissions, không cấp lại quyền đã bị thu hồi.
BEGIN;

INSERT INTO hrmss.permission (permission_code, description) VALUES
  ('account.read', 'Read internal account list and detail (/admin/accounts)'),
  ('account.delete', 'Hard delete accounts'),
  ('user.manage', 'Edit accounts, change status, reset passwords (/users)'),
  ('position.manage', 'Manage job positions'),
  ('role.manage', 'Create, rename and delete roles'),
  ('menu.manage', 'Manage the dynamic sidebar menu'),
  ('service.manage', 'Manage services'),
  ('category.manage', 'Manage service categories'),
  ('specialty.read', 'List technicians matching a service'),
  ('address.manage.own', 'Manage own service addresses'),
  ('visit.update.assigned', 'Update own assigned work'),
  ('attachment.upload', 'Upload and view own request/job photos')
ON CONFLICT (permission_code) DO NOTHING;

INSERT INTO hrmss.role_permission (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM (VALUES
  ('ADMIN', 'account.read'), ('ADMIN', 'account.delete'), ('ADMIN', 'user.read.all'), ('MANAGER', 'user.read.all'),
  ('ADMIN', 'user.create'), ('MANAGER', 'user.create'), ('ADMIN', 'user.update'), ('MANAGER', 'user.update'),
  ('ADMIN', 'user.manage'), ('ADMIN', 'user.role.assign'), ('MANAGER', 'user.role.assign'), ('ADMIN', 'position.manage'),
  ('ADMIN', 'role.read'), ('MANAGER', 'role.read'), ('OFFICE_STAFF', 'role.read'), ('TECHNICIAN', 'role.read'),
  ('ADMIN', 'permission.read'), ('MANAGER', 'permission.read'), ('OFFICE_STAFF', 'permission.read'), ('TECHNICIAN', 'permission.read'),
  ('ADMIN', 'role.manage'), ('ADMIN', 'role.permission.manage'), ('ADMIN', 'menu.manage'), ('ADMIN', 'service.manage'),
  ('MANAGER', 'service.manage'), ('ADMIN', 'category.manage'), ('MANAGER', 'category.manage'), ('ADMIN', 'specialty.read'),
  ('MANAGER', 'specialty.read'), ('OFFICE_STAFF', 'specialty.read'), ('ADMIN', 'specialty.manage'), ('CUSTOMER', 'request.read.own'),
  ('ADMIN', 'request.read.own'), ('CUSTOMER', 'request.create.own'), ('ADMIN', 'request.create.own'), ('CUSTOMER', 'address.manage.own'),
  ('TECHNICIAN', 'request.read.assigned'), ('TECHNICIAN', 'visit.update.assigned'), ('TECHNICIAN', 'location.update.own'), ('CUSTOMER', 'attachment.upload'),
  ('TECHNICIAN', 'attachment.upload')
) AS g(role_code, permission_code)
JOIN hrmss.role r ON r.role_code = g.role_code
JOIN hrmss.permission p ON p.permission_code = g.permission_code
WHERE NOT EXISTS (SELECT 1 FROM hrmss.user_account)
ON CONFLICT DO NOTHING;

COMMIT;
