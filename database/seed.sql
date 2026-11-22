-- ==============================================================================
-- HRMSS (SEP490_G81) - DỮ LIỆU MẶC ĐỊNH
--
-- Chạy SAU database/schema.sql. Chỉ nạp dữ liệu danh mục hệ thống (vai trò, quyền, menu, chức danh,
-- danh mục, dịch vụ, vật tư); không nạp dữ liệu nghiệp vụ. Chạy lại nhiều lần vẫn an toàn.
-- Dữ liệu mẫu giả lập (tài khoản demo, đơn mẫu) nằm riêng ở database/seed_demo_data.sql.
-- ADMIN đầu tiên: npm run bootstrap:admin --workspace backend
-- ==============================================================================


-- ==============================================================================
-- PHẦN 1: Dữ liệu mặc định (vai trò, quyền, chức danh, danh mục, dịch vụ, vật tư)
-- ==============================================================================

-- ==============================================================================
-- HRMSS (SEP490_G81) - DỮ LIỆU MẶC ĐỊNH (MASTER DATA)
--
-- Chỉ nạp dữ liệu danh mục hệ thống cần có sẵn để app/web chạy được:
--   role, permission, role_permission, position, service_category, service, material.
--   (voucher được nạp trong migration 20261110; hạng thành viên và tỷ lệ thu nhập thợ là hằng số trong backend/src/shared/constants/loyalty.js.)
-- KHÔNG nạp dữ liệu nghiệp vụ: user_account, customer, service_address, service_request,
--   báo giá, thanh toán... Các bảng này sinh ra khi người dùng thao tác chức năng
--   (đăng ký / ADMIN tạo nhân viên / đặt đơn...). ADMIN đầu tiên: npm run bootstrap:admin --workspace backend
--
-- An toàn với DB đang có dữ liệu: mọi INSERT dùng ON CONFLICT DO NOTHING (trùng khóa -> bỏ qua,
-- không ghi đè, không xóa). Danh mục/dịch vụ/vật tư khớp appmobile/src/constants/data.js (dịch vụ dbId 79..122, vật tư 1..18).
-- Chạy SAU toàn bộ database/migrations/*.sql.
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
--    Khớp bảng role_permission trên VPS ngày 17/11/2026: không cấp các quyền nhóm đã gỡ trên web.
INSERT INTO hrmss.role_permission (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM (VALUES
  ('CUSTOMER', 'profile.read.own'), ('CUSTOMER', 'profile.update.own'),
  ('CUSTOMER', 'request.read.own'), ('CUSTOMER', 'request.create.own'),
  ('TECHNICIAN', 'profile.read.own'), ('TECHNICIAN', 'profile.update.own'), ('TECHNICIAN', 'location.update.own'),
  ('TECHNICIAN', 'request.read.assigned'),
  ('OFFICE_STAFF', 'profile.read.own'),
  ('MANAGER', 'profile.read.own'), ('MANAGER', 'profile.update.own'), ('MANAGER', 'user.read.all'),
  ('MANAGER', 'location.read.all'),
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
(7, 'Máy lọc không khí',      'Vệ sinh màng lọc và bảo dưỡng máy lọc không khí gia đình', 'loc-khong-khi', 'wind', TRUE),
-- App xếp "Kiểm tra sự cố điện" và "Sửa tivi" vào nhóm chung ("all"); DB bắt buộc dịch vụ có danh mục.
(8, 'Điện & thiết bị khác',   'Kiểm tra, xử lý sự cố điện trong nhà và sửa chữa tivi', 'all', 'zap', TRUE)
ON CONFLICT DO NOTHING;

-- 6. Dịch vụ: đúng mã service_id mà app dùng (dbId trong appmobile/src/constants/data.js, 79..122).
-- App gom nhiều thẻ dịch vụ về chung một mã DB (vd. 3 loại sạc gas -> 81), nên DB có 15 dịch vụ.
-- Giá = giá thấp nhất app hiển thị cho nhóm đó. Chỉ chèn khi danh mục tương ứng tồn tại.
INSERT INTO hrmss.service (service_id, category_id, service_name, description, base_price, is_active)
SELECT v.service_id, v.category_id, v.service_name, v.description, v.base_price, TRUE
FROM (VALUES
  (79,  1, 'Sửa chữa điều hòa / máy lạnh',          'Mã App: sc-ml | Kiểm tra, chẩn đoán tại nhà | BH 60 ngày',                                250000.00),
  (80,  1, 'Vệ sinh máy lạnh từ 1-2.5 HP',          'Mã App: vs-ml-1, vs-ml-chuyen-sau, td-ml | BH 60 ngày',                                   180000.00),
  (81,  1, 'Sạc gas máy lạnh (R32 / R410A / R22)',  'Mã App: gas-410-1hp, gas-410-2hp, gas-r22-1hp, gas-r22-2hp | BH 60 ngày',                 400000.00),
  (82,  1, 'Vệ sinh máy lạnh âm trần / tủ đứng',    'Mã App: vs-ml-am-tran, vs-ml-tu-dung | Giá cũ: 600.000đ | BH 60 ngày',                    480000.00),
  (84,  3, 'Sửa chữa tủ lạnh',                      'Mã App: sc-tl | Kiểm tra, chẩn đoán tại nhà | BH 60 ngày',                                250000.00),
  (86,  3, 'Vệ sinh tủ lạnh',                       'Mã App: vs-tl-300, vs-tl-side, vs-tl-tren300 | Giá cũ: 250.000đ | BH 60 ngày',            200000.00),
  (89,  2, 'Sửa chữa máy giặt',                     'Mã App: sc-mg | Kiểm tra, chẩn đoán tại nhà | BH 60 ngày',                                250000.00),
  (91,  2, 'Vệ sinh máy giặt',                      'Mã App: vs-mg-tren, vs-mg-truoc, vs-mg-quan-ao, td-mg | Giá cũ: 350.000đ | BH 60 ngày',   300000.00),
  (98,  5, 'Vệ sinh máy hút mùi',                   'Mã App: vs-hut-mui | BH 60 ngày',                                                          200000.00),
  (103, 6, 'Vệ sinh quạt điều hòa / quạt đứng',     'Mã App: vs-quat-dh, vs-quat-dung | BH 60 ngày',                                           100000.00),
  (109, 7, 'Vệ sinh máy lọc không khí',             'Mã App: vs-loc-kk | BH 60 ngày',                                                           120000.00),
  (111, 4, 'Sửa chữa bình nóng lạnh',               'Mã App: sc-bnn | Kiểm tra, chẩn đoán tại nhà | BH 60 ngày',                               250000.00),
  (112, 4, 'Vệ sinh bình nước nóng / bồn nước',     'Mã App: vs-bnn, vs-nlmt-300, vs-nlmt-tren300, vs-bon-2500, vs-bon-duoi | BH 60 ngày',     200000.00),
  (116, 8, 'Kiểm tra, xử lý sự cố điện',            'Mã App: sc-dien | BH 60 ngày',                                                             150000.00),
  (122, 8, 'Sửa chữa tivi',                         'Mã App: sc-tv | BH 60 ngày',                                                               300000.00)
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

-- Giá niêm yết (appmobile MATERIALS.price). Chỉ điền khi chưa có giá, không ghi đè giá văn phòng đã sửa.
UPDATE hrmss.material m SET unit_price = v.price, updated_at = statement_timestamp() AT TIME ZONE 'UTC'
FROM (VALUES
( 1, 250000),
( 2, 280000),
( 3, 220000),
( 4, 350000),
( 5, 180000),
( 6, 20000),
( 7, 220000),
( 8, 180000),
( 9, 450000),
(10, 350000),
(11, 120000),
(12, 160000),
(13, 280000),
(14, 150000),
(15, 190000),
(16, 450000),
(17, 60000),
(18, 120000)
) AS v(material_id, price)
WHERE m.material_id = v.material_id AND m.unit_price IS NULL;

-- 7b. Mẫu voucher (PHẦN voucher của schema.sql). Phải có trong seed: re-seed từng để bảng voucher rỗng
--     -> app không đổi điểm được, không phát được voucher bồi thường / xin lỗi. Trùng mã/prefix thì bỏ qua.
INSERT INTO hrmss.voucher (voucher_source, voucher_code, code_prefix, label, discount_amount, discount_percent, max_discount_amount, min_order_amount, point_cost) VALUES
  ('PUBLIC',            'THO20',   NULL,       'Giảm 20.000đ cho đơn từ 150.000đ',                    20000, NULL, NULL,   150000, NULL),
  ('PUBLIC',            'HRMSS10', NULL,       'Giảm 10% tối đa 50.000đ',                             NULL,  10,   50000,  0,      NULL),
  ('REDEEM',            NULL,      'DIEM20K',  'Giảm 20.000đ (đổi điểm)',                             20000, NULL, NULL,   0,      100),
  ('REDEEM',            NULL,      'DIEM50K',  'Giảm 50.000đ (đổi điểm)',                             50000, NULL, NULL,   0,      250),
  ('REDEEM',            NULL,      'DIEM15',   'Giảm 15% tối đa 100.000đ (đổi điểm)',                 NULL,  15,   100000, 0,      500),
  ('LATE_COMPENSATION', NULL,      'TRE20',    'Bồi thường thợ đến muộn · giảm 20% tối đa 100.000đ',  NULL,  20,   100000, 0,      NULL),
  ('LATE_COMPENSATION', NULL,      'TRE50',    'Bồi thường thợ đến muộn · giảm 50% NC tối đa 200.000đ', NULL, 50,  200000, 0,      NULL),
  ('APOLOGY',           NULL,      'XINLOI',   'Xin lỗi đổi thợ · giảm 30.000đ',                      30000, NULL, NULL,   0,      NULL),
  ('APOLOGY',           NULL,      'XINLOI20', 'Xin lỗi đổi thợ · giảm 20.000đ',                      20000, NULL, NULL,   0,      NULL)
ON CONFLICT DO NOTHING;

-- 8. Bộ đếm id: đẩy lên ít nhất bằng id lớn nhất (không bao giờ kéo lùi) để bản ghi tạo từ app không trùng id.
DO $$
DECLARE t record; seq text; mx bigint;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('role', 'role_id'), ('permission', 'permission_id'), ('position', 'position_id'),
    ('service_category', 'category_id'), ('service', 'service_id'), ('material', 'material_id'),
    ('voucher', 'voucher_id')) AS x(tbl, col)
  LOOP
    seq := pg_get_serial_sequence(format('hrmss.%I', t.tbl), t.col);
    CONTINUE WHEN seq IS NULL;
    EXECUTE format('SELECT max(%I) FROM hrmss.%I', t.col, t.tbl) INTO mx;
    IF mx IS NOT NULL THEN
      EXECUTE format('SELECT setval(%L, GREATEST(%s, (SELECT last_value FROM %s)))', seq, mx, seq);
    END IF;
  END LOOP;
END $$;

-- 9. Quy trình thực hiện mẫu cho MỌI dịch vụ đang có (schema PHẦN 19). Loại quy trình suy từ TÊN dịch vụ
--    (không theo service_id: danh mục dịch vụ trên VPS khác file seed này):
--    GAS = nạp/sạc gas, INSPECT = kiểm tra/chẩn đoán, INSTALL = lắp đặt, ELECTRIC = sự cố điện / đường dây,
--    AC_CLEAN = vệ sinh/bảo dưỡng điều hòa - máy lạnh, CLEAN = vệ sinh/bảo dưỡng khác, còn lại REPAIR.
--    Mỗi dịch vụ 3-4 bước: chỉ bước đầu (hiện trạng) và bước cuối (kết quả) cần ảnh / số đo; bước giữa gom phần thi công,
--    thợ làm xong mới tick (hạn chế bỏ dở việc để thao tác điện thoại).
--    Đã có bước (service_id, step_no) thì giữ nguyên (không ghi đè chỉnh sửa). Dịch vụ thêm sau này chưa có quy trình -> chạy lại mục này.
WITH kind AS (
  SELECT s.service_id, CASE
    WHEN s.service_name ILIKE '%gas%' THEN 'GAS'
    WHEN s.service_name ILIKE 'Kiểm tra, chẩn đoán%' THEN 'INSPECT'
    WHEN s.service_name ILIKE 'Lắp đặt%' THEN 'INSTALL'
    WHEN s.service_name ILIKE 'Kiểm tra, xử lý sự cố điện%' OR s.service_name ILIKE '%đường dây điện%' THEN 'ELECTRIC'
    WHEN (s.service_name ILIKE 'Vệ sinh%' OR s.service_name ILIKE 'Bảo dưỡng%' OR s.service_name ILIKE 'Thay lõi%')
         AND (s.service_name ILIKE '%điều hòa%' OR s.service_name ILIKE '%máy lạnh%')
         AND s.service_name NOT ILIKE '%quạt%' THEN 'AC_CLEAN'
    WHEN s.service_name ILIKE 'Vệ sinh%' OR s.service_name ILIKE 'Bảo dưỡng%' OR s.service_name ILIKE 'Thay lõi%' THEN 'CLEAN'
    ELSE 'REPAIR'
  END AS kind
  FROM hrmss.service s
), steps(kind, step_no, title, items, measures, require_photo, is_required) AS (VALUES
  ('INSPECT', 1, 'Kiểm tra tổng quan thiết bị', '["Ghi nhận triệu chứng khách mô tả", "Chạy thử thiết bị"]',
    '[]', TRUE, TRUE),
  ('INSPECT', 2, 'Đo kiểm và xác định nguyên nhân', '["Kiểm tra linh kiện liên quan", "Xác định nguyên nhân"]',
    '[]', FALSE, TRUE),
  ('INSPECT', 3, 'Tư vấn phương án', '["Giải thích nguyên nhân cho khách", "Gửi báo giá trên app nếu cần sửa"]',
    '[]', FALSE, TRUE),

  ('INSTALL', 1, 'Khảo sát vị trí lắp đặt', '["Kiểm tra vị trí, nguồn điện / nước", "Thống nhất vị trí với khách"]',
    '[]', TRUE, TRUE),
  ('INSTALL', 2, 'Lắp đặt và đấu nối', '["Lắp, cố định thiết bị", "Đấu nối điện / nước đúng kỹ thuật"]',
    '[]', FALSE, TRUE),
  ('INSTALL', 3, 'Chạy thử và bàn giao', '["Chạy thử, kiểm tra rò rỉ và an toàn điện", "Hướng dẫn khách sử dụng", "Dọn dẹp khu vực"]',
    '[]', TRUE, TRUE),

  ('AC_CLEAN', 1, 'Kiểm tra trước vệ sinh', '["Ghi nhận tình trạng máy", "Chạy thử trước khi vệ sinh"]',
    '[]', TRUE, TRUE),
  ('AC_CLEAN', 2, 'Vệ sinh dàn lạnh và dàn nóng', '["Vệ sinh lưới lọc, lá tản nhiệt, máng nước", "Xịt rửa dàn nóng"]',
    '[]', FALSE, TRUE),
  ('AC_CLEAN', 3, 'Chạy thử và đo chỉ số', '["Chạy lạnh 10 phút", "Kiểm tra thoát nước"]',
    '[{"key": "nhiet_do_gio", "label": "Nhiệt độ gió", "unit": "°C"}, {"key": "dong_dien", "label": "Dòng điện", "unit": "A"}]', TRUE, TRUE),
  ('AC_CLEAN', 4, 'Bàn giao', '["Dọn dẹp khu vực", "Khách xác nhận hoàn thành"]',
    '[]', FALSE, TRUE),

  ('CLEAN', 1, 'Kiểm tra trước vệ sinh', '["Ghi nhận tình trạng thiết bị", "Chạy thử trước khi tháo"]',
    '[]', TRUE, TRUE),
  ('CLEAN', 2, 'Vệ sinh và lắp lại', '["Tháo, vệ sinh các bộ phận", "Lắp lại đúng vị trí"]',
    '[]', FALSE, TRUE),
  ('CLEAN', 3, 'Chạy thử và bàn giao', '["Chạy thử, kiểm tra rò rỉ, tiếng ồn", "Dọn dẹp khu vực", "Khách xác nhận hoàn thành"]',
    '[]', TRUE, TRUE),

  ('REPAIR', 1, 'Kiểm tra và chẩn đoán lỗi', '["Ghi nhận triệu chứng", "Xác định nguyên nhân"]',
    '[]', TRUE, TRUE),
  ('REPAIR', 2, 'Sửa chữa / thay linh kiện', '["Thực hiện theo báo giá khách đã duyệt", "Giữ lại linh kiện cũ cho khách xem"]',
    '[]', FALSE, TRUE),
  ('REPAIR', 3, 'Chạy thử và bàn giao', '["Chạy thử đủ chế độ", "Hướng dẫn khách sử dụng", "Dọn dẹp khu vực"]',
    '[]', TRUE, TRUE),

  ('GAS', 1, 'Kiểm tra áp suất gas và rò rỉ', '["Đo áp suất gas hiện tại", "Kiểm tra rò rỉ tại các mối nối"]',
    '[{"key": "ap_suat_gas_truoc", "label": "Áp suất gas trước khi nạp", "unit": "psi"}]', TRUE, TRUE),
  ('GAS', 2, 'Xử lý điểm rò rỉ', '["Hàn / siết lại mối nối bị rò"]',
    '[]', FALSE, FALSE),
  ('GAS', 3, 'Nạp gas và chạy thử', '["Nạp gas đúng loại, đúng lượng", "Chạy lạnh 15 phút"]',
    '[{"key": "ap_suat_gas", "label": "Áp suất gas sau khi nạp", "unit": "psi"}, {"key": "dong_dien", "label": "Dòng điện", "unit": "A"}, {"key": "nhiet_do_gio", "label": "Nhiệt độ gió", "unit": "°C"}]', TRUE, TRUE),
  ('GAS', 4, 'Bàn giao', '["Dọn dẹp khu vực", "Khách xác nhận hoàn thành"]',
    '[]', FALSE, TRUE),

  ('ELECTRIC', 1, 'Kiểm tra, xác định sự cố', '["Ngắt nguồn khu vực cần kiểm tra", "Xác định điểm sự cố"]',
    '[{"key": "dien_ap", "label": "Điện áp", "unit": "V"}]', TRUE, TRUE),
  ('ELECTRIC', 2, 'Xử lý sự cố', '["Thay dây, CB, ổ cắm hỏng", "Đấu nối lại đúng kỹ thuật"]',
    '[]', FALSE, TRUE),
  ('ELECTRIC', 3, 'Kiểm tra an toàn và bàn giao', '["Đóng nguồn, đo lại điện áp", "Dọn dẹp khu vực", "Khách xác nhận hoàn thành"]',
    '[{"key": "dien_ap", "label": "Điện áp", "unit": "V"}]', FALSE, TRUE)
)
INSERT INTO hrmss.service_procedure_step (service_id, step_no, title, items, measures, require_photo, is_required)
SELECT k.service_id, s.step_no, s.title, s.items::jsonb, s.measures::jsonb, s.require_photo, s.is_required
FROM kind k
JOIN steps s ON s.kind = k.kind
ON CONFLICT (service_id, step_no) DO NOTHING;

COMMIT;


-- ==============================================================================
-- PHẦN 2: 20261114_rbac_dynamic_menu - Chạy lại sau seed: gắn đủ quyền mặc định và quyền của menu (idempotent)
-- ==============================================================================

-- RBAC theo quyền (permission) + menu động cho sidebar web.
-- Nguồn dữ liệu: bản xuất DB VPS ngày 09/11/2026 (database/_permission__202611092237.sql,
-- role_permission_202611092237.sql, menu_202611092235.sql) và ma trận DEFAULT_GRANTS /
-- NEW_PERMISSION_DESCRIPTIONS trong backend/src/shared/constants/permissions.js (test/permissions-catalog.test.js
-- bắt hai bên phải khớp). Quyền được gắn theo MÃ (permission_code, role_code), không theo số id, vì id mỗi DB khác nhau.
-- Chạy lại nhiều lần không lỗi; chỉ thêm, không xóa/ghi đè (VPS đã có thì mọi lệnh bỏ qua).
-- Full setup chạy file này 2 lần: theo thứ tự migration, và lại sau seed_master_data_final.sql để gắn đủ
-- quyền gốc (user.read.all, role.read...) mà seed mới chèn.
BEGIN;

-- 1. Bảng menu (khớp model Menu trong backend/src/db/sequelize.models.js)
CREATE TABLE IF NOT EXISTS hrmss.menu (
    menu_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (menu_id >= 0),
    menu_key VARCHAR(50) NOT NULL UNIQUE,
    parent_id BIGINT REFERENCES hrmss.menu(menu_id) ON DELETE CASCADE,
    type VARCHAR(20) NOT NULL DEFAULT 'item' CHECK (type IN ('item', 'heading', 'separator')),
    title VARCHAR(100),
    path VARCHAR(255),
    icon VARCHAR(100),
    badge VARCHAR(30),
    badge_variant VARCHAR(20) NOT NULL DEFAULT 'primary',
    permission_id BIGINT REFERENCES hrmss.permission(permission_id) ON DELETE SET NULL,
    sort_order SMALLINT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_external BOOLEAN NOT NULL DEFAULT FALSE,
    is_collapse BOOLEAN NOT NULL DEFAULT FALSE,
    collapse_title VARCHAR(50),
    expand_title VARCHAR(50),
    created_by BIGINT REFERENCES hrmss.user_account(user_id) ON DELETE SET NULL,
    updated_by BIGINT REFERENCES hrmss.user_account(user_id) ON DELETE SET NULL,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);
DROP TRIGGER IF EXISTS trg_menu_updated_at ON hrmss.menu;
CREATE TRIGGER trg_menu_updated_at BEFORE UPDATE ON hrmss.menu
    FOR EACH ROW EXECUTE FUNCTION hrmss.hrmss_set_updated_at();

-- 2. Mã quyền mới mà route đang dùng. permission_id = đúng id trên DB VPS (21..31) để khớp dữ liệu đã có;
--    visit.update.assigned (VPS id 18, nhưng 18 đã là quyền khác trong seed repo) -> 32. Trùng mã hoặc id -> bỏ qua.
INSERT INTO hrmss.permission (permission_code, description, permission_id) VALUES
('account.read', 'Read internal account list and detail (/admin/accounts)', 21),
('account.delete', 'Hard delete accounts', 22),
('user.manage', 'Edit accounts, change status, reset passwords (/users)', 23),
('position.manage', 'Manage job positions', 24),
('role.manage', 'Create, rename and delete roles', 25),
('menu.manage', 'Manage the dynamic sidebar menu', 26),
('service.manage', 'Manage services', 27),
('category.manage', 'Manage service categories', 28),
('specialty.read', 'List technicians matching a service', 29),
('address.manage.own', 'Manage own service addresses', 30),
('attachment.upload', 'Upload and view own request/job photos', 31),
('visit.update.assigned', 'Update own assigned work', 32)
ON CONFLICT DO NOTHING;

-- 2b. customer.read (11/2026): xem danh sách/chi tiết tài khoản KHÁCH HÀNG qua /admin/accounts
--     cho ADMIN, MANAGER, OFFICE_STAFF. Không ghi id cứng: id lấy từ bộ đếm (đã đẩy lên ở PHẦN 1).
INSERT INTO hrmss.permission (permission_code, description) VALUES
('customer.read', 'Read customer account list and detail (/admin/accounts, customers only)')
ON CONFLICT DO NOTHING;

-- 2c. service.read / category.read (11/2026): chỉ xem dịch vụ và danh mục (bản quản trị, gồm mục đã ẩn)
--     cho mọi nhân viên (ADMIN, MANAGER, OFFICE_STAFF, TECHNICIAN). Tạo/sửa vẫn cần *.manage.
INSERT INTO hrmss.permission (permission_code, description) VALUES
('service.read', 'Read service list and detail, including hidden services (no create/update)'),
('category.read', 'Read service category list and detail, including hidden categories (no create/update)')
ON CONFLICT DO NOTHING;

-- 2d. customer.create (11/2026): ADMIN, MANAGER, OFFICE_STAFF tạo tài khoản KHÁCH HÀNG hộ khách
--     (POST /admin/accounts/customers). Id lấy từ bộ đếm.
INSERT INTO hrmss.permission (permission_code, description) VALUES
('customer.create', 'Create customer accounts on behalf of customers (/admin/accounts/customers)')
ON CONFLICT DO NOTHING;

-- 2e. request.read.all: việc văn phòng không gồm giao / đổi thợ (cấp ở mục 4). Có trên VPS. Id lấy từ bộ đếm.
INSERT INTO hrmss.permission (permission_code, description) VALUES
('request.read.all', 'Read all service requests (menu visibility)')
ON CONFLICT DO NOTHING;

-- 2f. Chấm công / vi phạm / cấu hình lương (19/11/2026). Có trên VPS. Id lấy từ bộ đếm.
INSERT INTO hrmss.permission (permission_code, description) VALUES
('attendance.clock.own', 'Check in to own shifts, view own attendance and violations'),
('attendance.read.all', 'View the attendance board of all staff'),
('attendance.manage', 'Record shifts on behalf of staff, mark days off, remove shifts'),
('attendance.review', 'Approve or reject recorded shifts'),
('attendance.config.manage', 'Manage the office shift catalog'),
('violation.read', 'View violations of all staff'),
('violation.manage', 'Create, edit and delete violations'),
('salary.config.read', 'View salary configuration and attendance periods'),
('salary.config.manage', 'Manage salary configuration and attendance periods')
ON CONFLICT DO NOTHING;

-- 3. Vai trò gốc (DB mới: migration chạy trước seed). Trùng với seed_master_data_final.sql -> bỏ qua.
INSERT INTO hrmss.role (role_id, role_code, role_name, description, is_internal) VALUES
(1, 'CUSTOMER',     'Khách hàng',          'Khách hàng sử dụng ứng dụng di động để đặt và theo dõi dịch vụ sửa chữa', FALSE),
(2, 'TECHNICIAN',   'Kỹ thuật viên',       'Thợ sửa chữa tiếp nhận và thực hiện công việc tại nhà khách hàng', TRUE),
(3, 'OFFICE_STAFF', 'Nhân viên văn phòng', 'Nhân viên tiếp nhận hotline, điều phối đơn, báo giá và quản lý thanh toán', TRUE),
(4, 'MANAGER',      'Quản lý vận hành',    'Giám sát điều phối, theo dõi tiến độ công việc, công nợ và báo cáo', TRUE),
(5, 'ADMIN',        'Quản trị viên',       'Quản trị hệ thống, danh mục, tài khoản nhân viên và cấu hình', TRUE)
ON CONFLICT DO NOTHING;

-- 4. Ma trận mặc định role -> quyền (= DEFAULT_GRANTS = bảng role_permission trên VPS ngày 17/11/2026).
--    Chỉ thêm, không gỡ: chạy lại trên DB đã chỉnh quyền qua web thì không cấp lại quyền đã gỡ ngoài danh sách này.
INSERT INTO hrmss.role_permission (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM (VALUES
  ('ADMIN', 'account.read'),
  ('ADMIN', 'customer.read'),
  ('MANAGER', 'customer.read'),
  ('OFFICE_STAFF', 'customer.read'),
  ('ADMIN', 'account.delete'),
  ('ADMIN', 'user.read.all'),
  ('MANAGER', 'user.read.all'),
  ('ADMIN', 'user.create'),
  ('ADMIN', 'user.update'),
  ('ADMIN', 'user.manage'),
  ('ADMIN', 'user.role.assign'),
  ('ADMIN', 'position.manage'),
  ('ADMIN', 'role.read'),
  ('MANAGER', 'role.read'),
  ('ADMIN', 'permission.read'),
  ('MANAGER', 'permission.read'),
  ('ADMIN', 'role.manage'),
  ('MANAGER', 'role.manage'),
  ('ADMIN', 'role.permission.manage'),
  ('MANAGER', 'role.permission.manage'),
  ('ADMIN', 'menu.manage'),
  ('MANAGER', 'menu.manage'),
  ('ADMIN', 'service.manage'),
  ('MANAGER', 'service.manage'),
  ('ADMIN', 'category.manage'),
  ('MANAGER', 'category.manage'),
  ('ADMIN', 'service.read'),
  ('MANAGER', 'service.read'),
  ('OFFICE_STAFF', 'service.read'),
  ('TECHNICIAN', 'service.read'),
  ('ADMIN', 'category.read'),
  ('MANAGER', 'category.read'),
  ('OFFICE_STAFF', 'category.read'),
  ('TECHNICIAN', 'category.read'),
  ('ADMIN', 'customer.create'),
  ('MANAGER', 'customer.create'),
  ('ADMIN', 'specialty.read'),
  ('MANAGER', 'specialty.read'),
  ('ADMIN', 'specialty.manage'),
  ('MANAGER', 'specialty.manage'),
  ('CUSTOMER', 'request.read.own'),
  ('ADMIN', 'request.read.own'),
  ('MANAGER', 'request.read.own'),
  ('OFFICE_STAFF', 'request.read.own'),
  ('CUSTOMER', 'request.create.own'),
  ('ADMIN', 'request.create.own'),
  ('MANAGER', 'request.create.own'),
  ('OFFICE_STAFF', 'request.create.own'),
  ('CUSTOMER', 'address.manage.own'),
  ('TECHNICIAN', 'request.read.assigned'),
  ('MANAGER', 'request.read.assigned'),
  ('OFFICE_STAFF', 'request.read.assigned'),
  ('TECHNICIAN', 'visit.update.assigned'),
  ('TECHNICIAN', 'location.update.own'),
  ('CUSTOMER', 'attachment.upload'),
  ('TECHNICIAN', 'attachment.upload'),
  ('MANAGER', 'request.manage'),
  ('MANAGER', 'request.read.all'),
  ('OFFICE_STAFF', 'request.read.all'),
  ('MANAGER', 'report.read'),
  ('MANAGER', 'attendance.clock.own'),
  ('OFFICE_STAFF', 'attendance.clock.own'),
  ('TECHNICIAN', 'attendance.clock.own'),
  ('ADMIN', 'attendance.read.all'),
  ('MANAGER', 'attendance.read.all'),
  ('ADMIN', 'attendance.manage'),
  ('MANAGER', 'attendance.manage'),
  ('ADMIN', 'attendance.review'),
  ('MANAGER', 'attendance.review'),
  ('ADMIN', 'attendance.config.manage'),
  ('MANAGER', 'attendance.config.manage'),
  ('ADMIN', 'violation.read'),
  ('MANAGER', 'violation.read'),
  ('ADMIN', 'violation.manage'),
  ('MANAGER', 'violation.manage'),
  ('ADMIN', 'salary.config.read'),
  ('MANAGER', 'salary.config.read'),
  ('ADMIN', 'salary.config.manage'),
  ('MANAGER', 'salary.config.manage')
) AS g(role_code, permission_code)
JOIN hrmss.role r ON r.role_code = g.role_code
JOIN hrmss.permission p ON p.permission_code = g.permission_code
ON CONFLICT DO NOTHING;


-- 4b. Chức vụ thuộc role (19/11/2026). Chỉ gắn chức vụ chưa có role, bỏ qua nếu đã có nhân sự role khác giữ chức vụ đó.
UPDATE hrmss."position" p
SET role_id = r.role_id
FROM (VALUES (1, 'TECHNICIAN'), (2, 'TECHNICIAN'), (3, 'TECHNICIAN'),
             (4, 'OFFICE_STAFF'), (6, 'OFFICE_STAFF'),
             (7, 'MANAGER'), (8, 'ADMIN')) AS m(position_id, role_code)
JOIN hrmss.role r ON r.role_code = m.role_code
WHERE p.position_id = m.position_id
  AND p.role_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM hrmss.user_information ui
    JOIN hrmss.user_account ua ON ua.user_id = ui.user_id
    WHERE ui.position_id = p.position_id AND ua.role_id <> r.role_id);

-- 4c. Ca mẫu văn phòng (sửa / thêm trên web sau). Đã có mã -> bỏ qua.
INSERT INTO hrmss.work_shift (shift_code, shift_name, start_time, end_time, sort_order) VALUES
('S', 'Ca sáng', '08:00', '12:00', 10),
('C', 'Ca chiều', '13:30', '17:30', 20)
ON CONFLICT DO NOTHING;

-- 4d. Tự động phân công thợ: BẬT (giống hành vi khi chưa có dòng cấu hình). Đã có -> giữ nguyên.
INSERT INTO hrmss.system_setting (setting_key, setting_value, description)
VALUES ('dispatch.auto_assign_enabled', 'true'::jsonb, 'Tự động bắn đơn cho thợ. false = đơn chờ văn phòng gán tay')
ON CONFLICT DO NOTHING;

-- 5. Menu sidebar mặc định (đúng 8 dòng đang chạy trên VPS)
INSERT INTO hrmss.menu (menu_key, type, title, path, icon, permission_id, sort_order, is_active)
SELECT m.menu_key, m.type, m.title, m.path, m.icon, p.permission_id, m.sort_order, m.is_active
FROM (VALUES
  ('management', 'heading', 'Quản lý', NULL, NULL, NULL, 10, true),
  ('employees', 'item', 'Quản lý nhân viên', '/admin/employees', 'briefcase-business', 'user.read.all', 20, true),
  ('customers', 'item', 'Quản lý khách hàng', '/admin/customers', 'contact', 'customer.read', 30, true),
  ('services', 'item', 'Quản lý dịch vụ', '/admin/services', 'wrench', 'service.read', 40, true),
  ('service-categories', 'item', 'Quản lý loại dịch vụ', '/admin/service-categories', 'folder-tree', 'category.read', 50, true),
  ('system', 'heading', 'Hệ thống', NULL, NULL, NULL, 60, true),
  ('roles', 'item', 'Vai trò & quyền', '/admin/roles', 'shield-check', 'role.read', 70, false),
  ('menus', 'item', 'Quản lý menu', '/admin/menus', 'list-tree', 'menu.manage', 80, false)
) AS m(menu_key, type, title, path, icon, permission_code, sort_order, is_active)
LEFT JOIN hrmss.permission p ON p.permission_code = m.permission_code
-- Đã có dòng menu: chỉ điền quyền khi còn trống (DB mới: lần chạy trước seed chưa có quyền gốc), không ghi đè chỉnh sửa trên web.
ON CONFLICT (menu_key) DO UPDATE SET permission_id = COALESCE(hrmss.menu.permission_id, EXCLUDED.permission_id);

-- 5b. Menu các trang mới (19/11/2026): Lịch ca thợ, Báo cáo, Lương, Chấm công.
--     Đã có menu_key, HOẶC đã có mục trỏ tới cùng trang (thêm tay với key khác) -> bỏ qua, không tạo trùng.
--     Sidebar ẩn / hiện theo quyền thật của trang (backend menu.policy.js).
INSERT INTO hrmss.menu (menu_key, type, title, path, icon, permission_id, sort_order, is_active)
SELECT m.menu_key, m.type, m.title, m.path, m.icon, p.permission_id, m.sort_order, true
FROM (VALUES
  ('schedule', 'item', 'Lịch ca thợ', '/admin/schedule', 'calendar-days', 'request.read.all', 82),
  ('reports', 'item', 'Báo cáo', '/admin/reports', 'chart-column', 'report.read', 85),
  ('salary_heading', 'heading', 'Lương', NULL, NULL, NULL, 151),
  ('salary_config', 'item', 'Cấu hình lương', '/salaries/config', 'banknote', 'salary.config.read', 152),
  ('attendance_heading', 'heading', 'Chấm công', NULL, NULL, NULL, 153),
  ('work_shifts', 'item', 'Ca làm việc', '/attendance/shifts', 'clock', 'attendance.config.manage', 154),
  ('attendance_board', 'item', 'Bảng chấm công', '/attendance', 'calendar-check', 'attendance.read.all', 155),
  ('violations', 'item', 'Vi phạm', '/violations', 'triangle-alert', 'violation.read', 156)
) AS m(menu_key, type, title, path, icon, permission_code, sort_order)
LEFT JOIN hrmss.permission p ON p.permission_code = m.permission_code
WHERE m.path IS NULL OR NOT EXISTS (SELECT 1 FROM hrmss.menu x WHERE x.path = m.path)
ON CONFLICT (menu_key) DO NOTHING;

-- 6. Mục "Quản lý khách hàng" chuyển từ account.read sang customer.read (MANAGER, OFFICE_STAFF cũng thấy).
--    Chỉ đổi khi mục vẫn còn quyền mặc định cũ; ADMIN đã chỉnh quyền khác trên web thì giữ nguyên.
UPDATE hrmss.menu m SET permission_id = c.permission_id
FROM hrmss.permission c, hrmss.permission a
WHERE m.menu_key = 'customers' AND c.permission_code = 'customer.read'
  AND a.permission_code = 'account.read' AND m.permission_id = a.permission_id;

-- 7. Mục "Quản lý dịch vụ" / "Quản lý loại dịch vụ" chuyển từ *.manage sang *.read (nhân viên chỉ xem cũng thấy).
--    Chỉ đổi khi mục vẫn còn quyền mặc định cũ; ADMIN đã chỉnh quyền khác trên web thì giữ nguyên.
UPDATE hrmss.menu m SET permission_id = r.permission_id
FROM (VALUES ('services', 'service.read', 'service.manage'),
             ('service-categories', 'category.read', 'category.manage')) AS x(menu_key, read_code, manage_code)
JOIN hrmss.permission r ON r.permission_code = x.read_code
JOIN hrmss.permission o ON o.permission_code = x.manage_code
WHERE m.menu_key = x.menu_key AND m.permission_id = o.permission_id;

-- 10. Tài khoản "Hệ thống" đứng tên thao tác tự động (biên bản nghiệm thu tự động khi khách trả đủ qua payOS).
--    LOCKED + mật khẩu không hợp lệ -> không đăng nhập được. Có rồi thì bỏ qua (schema.sql PHẦN 30 cũng tạo trên DB cũ).
INSERT INTO hrmss.user_account (role_id, username, email, password_hash, account_status)
SELECT role_id, 'system', 'system@hrmss.local', '!', 'LOCKED' FROM hrmss.role WHERE role_code = 'OFFICE_STAFF'
ON CONFLICT DO NOTHING;
INSERT INTO hrmss.user_information (user_id, full_name)
SELECT user_id, 'Hệ thống (tự động)' FROM hrmss.user_account WHERE username = 'system'
ON CONFLICT DO NOTHING;

COMMIT;
