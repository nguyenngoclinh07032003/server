-- ==============================================================================
-- HRMSS (SEP490_G81) - DỮ LIỆU MẪU ĐỂ CHẠY THỬ (DEMO DATA, chỉ dùng cho DB local / DB test)
--
-- 100% dữ liệu giả (tên, SĐT 0900..., email @example.test). KHÔNG chạy trên DB VPS/production:
-- file tự dừng (ROLLBACK) nếu DB đã có tài khoản không thuộc bộ mẫu này.
-- Chạy SAU seed_master_data_final.sql (cần role, quyền, danh mục, dịch vụ 79..122, vật tư, voucher).
-- Chạy lại nhiều lần không lỗi, không nhân đôi dữ liệu (khóa cố định + ON CONFLICT DO NOTHING).
--
-- Tài khoản mẫu (mật khẩu chung: Hrmss@2026):
--   admin       ADMIN          NV001      | tech01  TECHNICIAN  HRMSS1024 (máy lạnh, tủ lạnh, điện)
--   manager01   MANAGER        NV002      | tech02  TECHNICIAN  HRMSS2071 (máy giặt, nước nóng, hút mùi)
--   staff01     OFFICE_STAFF   NV003      | tech03  TECHNICIAN  HRMSS3318 (quạt, lọc không khí, máy lạnh)
--   customer01  CUSTOMER  (Nguyễn Văn An)   | customer02  CUSTOMER  (Trần Thị Bình)
--   + 1 khách vãng lai không có tài khoản (gọi hotline).
--
-- 6 đơn mẫu, mỗi đơn một trạng thái app hiển thị:
--   REQ-DEMO-0001  RECEIVED                      chờ thợ nhận (thợ máy lạnh thấy ở "Đơn mở")
--   REQ-DEMO-0002  ASSIGNED                      tech02 đã nhận, đang trên đường đến
--   REQ-DEMO-0003  DIAGNOSED_PENDING_QUOTATION   tech01 đã chẩn đoán, báo giá chờ khách duyệt
--   REQ-DEMO-0004  READY_FOR_REPAIR              khách đã duyệt báo giá, tech01 đang sửa (60%)
--   REQ-DEMO-0005  COMPLETED                     tech03 làm xong, khách đánh giá 5 sao, còn bảo hành
--   REQ-DEMO-0006  CANCELLED_BY_CUSTOMER         khách vãng lai hủy
-- Mốc thời gian tính theo lúc chạy file (giờ UTC như backend), nên dữ liệu luôn "mới".
-- ==============================================================================

BEGIN;
SET LOCAL search_path = hrmss, public;

-- 0. Chặn chạy nhầm lên DB có dữ liệu thật.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hrmss.user_account WHERE username NOT IN
      ('admin', 'manager01', 'staff01', 'tech01', 'tech02', 'tech03', 'customer01', 'customer02')) THEN
    RAISE EXCEPTION 'DB đã có tài khoản thật: không nạp dữ liệu mẫu (seed_demo_data.sql chỉ dành cho DB local/test).';
  END IF;
END $$;

-- 1. Tài khoản (user_id cố định 1..8)
INSERT INTO hrmss.user_account (user_id, role_id, username, email, password_hash, account_status, employee_code, email_verified)
SELECT v.user_id, r.role_id, v.username, v.email, 'scrypt$v1$32768$8$3$ec87b126da1c0572d62fc79baa2e30f7$cc319de8bdba33837a55c176811b468ca601ce979e298501789861978188840a50281533f1e021885a1e47cea26a9511af827489ed588ec618604c283574f1da', 'ACTIVE', v.employee_code, TRUE
FROM (VALUES
  (1, 'ADMIN',        'admin',      'admin@example.test',      'NV001'),
  (2, 'MANAGER',      'manager01',  'manager01@example.test',  'NV002'),
  (3, 'OFFICE_STAFF', 'staff01',    'staff01@example.test',    'NV003'),
  (4, 'TECHNICIAN',   'tech01',     'tech01@example.test',     'HRMSS1024'),
  (5, 'TECHNICIAN',   'tech02',     'tech02@example.test',     'HRMSS2071'),
  (6, 'TECHNICIAN',   'tech03',     'tech03@example.test',     'HRMSS3318'),
  (7, 'CUSTOMER',     'customer01', 'customer01@example.test', NULL),
  (8, 'CUSTOMER',     'customer02', 'customer02@example.test', NULL)
) AS v(user_id, role_code, username, email, employee_code)
JOIN hrmss.role r ON r.role_code = v.role_code
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.user_information (user_id, full_name, phone, address, position_id, department, hire_date, employment_status, work_area) VALUES
(1, 'Quản trị Hệ thống',  '0900000001', 'Hà Nội',             8,    'Kỹ thuật hệ thống', DATE '2026-01-05', 'active', NULL),
(2, 'Phạm Minh Quân',     '0900000002', 'Hà Nội',             7,    'Vận hành',          DATE '2026-01-05', 'active', NULL),
(3, 'Vũ Thu Hà',          '0900000003', 'Hà Nội',             5,    'Điều phối',         DATE '2026-02-01', 'active', NULL),
(4, 'Hoàng Văn Thọ',      '0900000004', 'Cầu Giấy, Hà Nội',   1,    'Kỹ thuật',          DATE '2026-02-10', 'active', 'Cầu Giấy, Đống Đa, Ba Đình'),
(5, 'Đặng Quang Minh',    '0900000005', 'Thanh Xuân, Hà Nội', 2,    'Kỹ thuật',          DATE '2026-03-01', 'active', 'Thanh Xuân, Hoàng Mai, Hai Bà Trưng'),
(6, 'Lê Quốc Cường',      '0900000006', 'Nam Từ Liêm, Hà Nội',1,    'Kỹ thuật',          DATE '2026-03-15', 'active', 'Nam Từ Liêm, Bắc Từ Liêm, Cầu Giấy'),
(7, 'Nguyễn Văn An',      '0900000007', NULL,                 NULL, NULL,                NULL,              'active', NULL),
(8, 'Trần Thị Bình',      '0900000008', NULL,                 NULL, NULL,                NULL,              'active', NULL)
ON CONFLICT DO NOTHING;

-- 2. Khách hàng + sổ địa chỉ (khách 3 = vãng lai, không có tài khoản)
INSERT INTO hrmss.customer (customer_id, user_id, customer_name, phone, email) VALUES
(1, 7,    'Nguyễn Văn An', '0900000007', 'customer01@example.test'),
(2, 8,    'Trần Thị Bình', '0900000008', 'customer02@example.test'),
(3, NULL, 'Lý Thị Cúc',    '0900000009', NULL)
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.service_address (address_id, customer_id, address_text, contact_name, contact_phone, is_default) VALUES
(1, 1, 'Số 12 ngõ 45 Trần Duy Hưng, Trung Hòa, Cầu Giấy, Hà Nội',  'Nguyễn Văn An', '0900000007', TRUE),
(2, 1, 'Tầng 8, tòa A, 99 Láng Hạ, Đống Đa, Hà Nội',               'Nguyễn Văn An', '0900000007', FALSE),
(3, 2, 'Số 3 Nguyễn Trãi, Thượng Đình, Thanh Xuân, Hà Nội',        'Trần Thị Bình', '0900000008', TRUE),
(4, 3, 'Số 20 Phạm Hùng, Mỹ Đình, Nam Từ Liêm, Hà Nội',            'Lý Thị Cúc',    '0900000009', TRUE)
ON CONFLICT DO NOTHING;

-- 3. Chuyên môn thợ (MANAGER gán) + vị trí GPS của thợ đang đi đơn
INSERT INTO hrmss.technician_specialty (technician_id, category_id, maintained_by) VALUES
(4, 1, 2), (4, 3, 2), (4, 8, 2),
(5, 2, 2), (5, 4, 2), (5, 5, 2),
(6, 6, 2), (6, 7, 2), (6, 1, 2)
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.user_location_state (user_id, location_sharing_enabled, latitude, longitude, location_accuracy,
  location_recorded_at, location_received_at, location_session_expires_at)
VALUES (5, TRUE, 21.0012000, 105.8155000, 12.50,
  (statement_timestamp() AT TIME ZONE 'UTC') - interval '1 minute',
  (statement_timestamp() AT TIME ZONE 'UTC') - interval '1 minute',
  (statement_timestamp() AT TIME ZONE 'UTC') + interval '2 hours')
ON CONFLICT DO NOTHING;

-- 4. Đơn hàng (giờ hẹn làm tròn theo giờ; cột timestamp lưu giờ UTC như backend)
INSERT INTO hrmss.service_request (request_id, request_code, customer_id, created_by, problem_description,
  service_address_snapshot, contact_name_snapshot, contact_phone_snapshot,
  preferred_time, preferred_time_end, request_status, site_condition, preferred_payment_method,
  goods_amount, combo_discount_amount, combo_label, estimated_total, customer_tier_code, warranty_days, opened_to_technicians_at,
  warranty_start_date, warranty_end_date, created_at)
SELECT v.request_id, v.request_code, v.customer_id, v.created_by, v.problem,
  a.address_text, a.contact_name, a.contact_phone,
  date_trunc('hour', now_utc) + v.start_in, date_trunc('hour', now_utc) + v.start_in + interval '2 hours',
  v.status, v.site, v.payment, v.goods, c.amount, c.label, v.goods - c.amount, 'member', 60, o.opened,
  v.w_start, v.w_end, now_utc + v.created_in
FROM (SELECT statement_timestamp() AT TIME ZONE 'UTC' AS now_utc) n
CROSS JOIN (VALUES
  (1, 'REQ-DEMO-0001', 1, 7, 1, 'Máy lạnh phòng khách chảy nước, kém lạnh',   interval '1 day',    'RECEIVED',                    'chung-cu',  'CASH',          360000.00, TRUE,  interval '-30 minutes', NULL::date, NULL::date),
  (2, 'REQ-DEMO-0002', 2, 8, 3, 'Máy giặt cửa trước có mùi hôi',              interval '1 hour',   'ASSIGNED',                    'nha-pho',   'BANK_TRANSFER', 300000.00, TRUE,  interval '-3 hours',    NULL, NULL),
  (3, 'REQ-DEMO-0003', 1, 7, 1, 'Điều hòa phòng ngủ không lạnh, có tiếng kêu', interval '-2 hours', 'DIAGNOSED_PENDING_QUOTATION', 'chung-cu',  'CASH',          250000.00, TRUE,  interval '-1 day',      NULL, NULL),
  (4, 'REQ-DEMO-0004', 2, 8, 3, 'Tủ lạnh ngăn mát không lạnh',                interval '-3 hours', 'READY_FOR_REPAIR',            'nha-pho',   'VNPAY',         250000.00, TRUE,  interval '-1 day',      NULL, NULL),
  (5, 'REQ-DEMO-0005', 1, 7, 2, 'Vệ sinh 2 quạt điều hòa',                    interval '-5 days',  'COMPLETED',                   'van-phong', 'CASH',          200000.00, TRUE,  interval '-6 days',
     (now() AT TIME ZONE 'UTC')::date - 5, (now() AT TIME ZONE 'UTC')::date + 55),
  (6, 'REQ-DEMO-0006', 3, 3, 4, 'Khách gọi hotline: vệ sinh máy hút mùi',     interval '2 days',   'CANCELLED_BY_CUSTOMER',       'nha-pho',   'CASH',          200000.00, FALSE, interval '-2 days',     NULL, NULL)
) AS v(request_id, request_code, customer_id, created_by, address_id, problem, start_in, status, site, payment, goods, is_open, created_in, w_start, w_end)
JOIN hrmss.service_address a ON a.address_id = v.address_id
CROSS JOIN LATERAL (SELECT CASE WHEN v.is_open THEN n.now_utc + v.created_in ELSE NULL END AS opened) o
-- Combo theo công thức app (2 máy: -5% tối đa 50k): đơn 1 = 2 × 180k, đơn 5 = 2 × 100k.
CROSS JOIN LATERAL (SELECT CASE v.request_id WHEN 1 THEN 18000 WHEN 5 THEN 10000 ELSE 0 END AS amount,
  CASE WHEN v.request_id IN (1, 5) THEN 'Combo 2 thiết bị (-5%)' END AS label) c
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.service_request_service (request_service_id, request_id, service_id, service_name_snapshot, selected_price, list_price_snapshot, quantity, notes)
SELECT v.id, v.request_id, s.service_id, s.service_name, s.base_price, s.base_price, v.qty, v.notes
FROM (VALUES
  (1, 1, 80,  2, 'Phòng khách và phòng ngủ'),
  (2, 2, 91,  1, NULL),
  (3, 3, 79,  1, NULL),
  (4, 4, 84,  1, NULL),
  (5, 5, 103, 2, NULL),
  (6, 6, 98,  1, NULL)
) AS v(id, request_id, service_id, qty, notes)
JOIN hrmss.service s ON s.service_id = v.service_id
ON CONFLICT DO NOTHING;

-- Lịch sử trạng thái (mỗi đơn đi qua các bước app hiển thị)
INSERT INTO hrmss.request_status_history (history_id, request_id, changed_by, previous_status, new_status, reason, changed_at)
SELECT v.id, v.request_id, v.changed_by, v.prev, v.next, v.reason, (statement_timestamp() AT TIME ZONE 'UTC') + v.at
FROM (VALUES
  (1,  1, 7, NULL,                          'RECEIVED',                    'Khách đặt đơn trên app',        interval '-30 minutes'),
  (2,  2, 8, NULL,                          'RECEIVED',                    'Khách đặt đơn trên app',        interval '-3 hours'),
  (3,  2, 5, 'RECEIVED',                    'ASSIGNED',                    'Thợ nhận đơn',                  interval '-2 hours'),
  (4,  3, 7, NULL,                          'RECEIVED',                    'Khách đặt đơn trên app',        interval '-1 day'),
  (5,  3, 3, 'RECEIVED',                    'ASSIGNED',                    'Điều phối giao thợ',            interval '-20 hours'),
  (6,  3, 4, 'ASSIGNED',                    'IN_PROGRESS',                 'Thợ bắt đầu kiểm tra',          interval '-2 hours'),
  (7,  3, 4, 'IN_PROGRESS',                 'DIAGNOSED_PENDING_QUOTATION', 'Thợ gửi báo giá',               interval '-90 minutes'),
  (8,  4, 8, NULL,                          'RECEIVED',                    'Khách đặt đơn trên app',        interval '-1 day'),
  (9,  4, 4, 'RECEIVED',                    'ASSIGNED',                    'Thợ nhận đơn',                  interval '-20 hours'),
  (10, 4, 4, 'ASSIGNED',                    'IN_PROGRESS',                 'Thợ bắt đầu kiểm tra',          interval '-3 hours'),
  (11, 4, 4, 'IN_PROGRESS',                 'DIAGNOSED_PENDING_QUOTATION', 'Thợ gửi báo giá',               interval '-160 minutes'),
  (12, 4, 8, 'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR',            'Khách duyệt báo giá trên app',  interval '-150 minutes'),
  (13, 5, 7, NULL,                          'RECEIVED',                    'Khách đặt đơn trên app',        interval '-6 days'),
  (14, 5, 6, 'RECEIVED',                    'ASSIGNED',                    'Thợ nhận đơn',                  interval '-6 days'),
  (15, 5, 6, 'ASSIGNED',                    'IN_PROGRESS',                 'Thợ bắt đầu làm',               interval '-5 days'),
  (16, 5, 3, 'IN_PROGRESS',                 'COMPLETED',                   'Văn phòng xác nhận hoàn thành', interval '-5 days'),
  (17, 6, 3, NULL,                          'RECEIVED',                    'Nhân viên tạo đơn từ hotline',  interval '-2 days'),
  (18, 6, 3, 'RECEIVED',                    'CANCELLED_BY_CUSTOMER',       'Khách báo đổi lịch, hủy đơn',   interval '-1 day')
) AS v(id, request_id, changed_by, prev, next, reason, at)
ON CONFLICT DO NOTHING;

-- 5. Lượt đến nhà + phân công thợ
INSERT INTO hrmss.repair_visit (visit_id, request_id, visit_number, scheduled_start, scheduled_end, visit_status,
  work_performed, testing_result, handover_result, technical_completed_at, safety_checklist)
SELECT v.visit_id, v.request_id, 1, r.preferred_time, r.preferred_time_end, v.status,
  v.work, v.testing, v.handover, CASE WHEN v.status = 'WORK_COMPLETED' THEN r.preferred_time_end END, v.checklist::jsonb
FROM (VALUES
  (1, 2, 'SCHEDULED',      NULL, NULL, NULL, '[]'),
  (2, 3, 'IN_PROGRESS',    NULL, NULL, NULL, '[]'),
  (3, 4, 'IN_PROGRESS',    NULL, NULL, NULL, '[]'),
  (4, 5, 'WORK_COMPLETED', 'Tháo, rửa lưới lọc và bơm nước 2 quạt điều hòa', 'Chạy thử 15 phút, gió mát đều', 'Khách kiểm tra và nhận bàn giao',
     '["Ngắt điện trước khi tháo máy","Kiểm tra rò điện sau khi lắp","Dọn sạch khu vực làm việc"]')
) AS v(visit_id, request_id, status, work, testing, handover, checklist)
JOIN hrmss.service_request r ON r.request_id = v.request_id
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.technician_assignment (assignment_id, visit_id, technician_id, assigned_by, assignment_source,
  assigned_at, assignment_status, ended_at, started_at, completed_at, travel_started_at, arrived_at,
  check_in_latitude, check_in_longitude, check_in_accuracy, completion_note)
SELECT v.id, v.visit_id, v.tech, v.by_user, v.source,
  n + v.assigned, v.status, n + v.ended, n + v.started, n + v.completed, n + v.travel, n + v.arrived,
  v.lat, v.lng, v.acc, v.note
FROM (SELECT statement_timestamp() AT TIME ZONE 'UTC' AS n) t
CROSS JOIN (VALUES
  (1, 1, 5, 5, 'SELF_ACCEPT', interval '-2 hours',  'ACTIVE', NULL::interval,    NULL::interval,      NULL::interval,      interval '-10 minutes', NULL::interval,      NULL::numeric, NULL::numeric, NULL::numeric, NULL),
  (2, 2, 4, 3, 'MANAGER',     interval '-20 hours', 'ACTIVE', NULL,              interval '-2 hours', NULL,                interval '-150 minutes', interval '-2 hours', 21.0090000, 105.8000000, 8.00, NULL),
  (3, 3, 4, 4, 'SELF_ACCEPT', interval '-20 hours', 'ACTIVE', NULL,              interval '-3 hours', NULL,                interval '-210 minutes', interval '-3 hours', 21.0005000, 105.8150000, 10.00, NULL),
  (4, 4, 6, 6, 'SELF_ACCEPT', interval '-6 days',   'ENDED',  interval '-5 days', interval '-122 hours', interval '-5 days', interval '-123 hours', interval '-122 hours', 21.0180000, 105.8070000, 9.00, 'Hoàn thành, khách hài lòng')
) AS v(id, visit_id, tech, by_user, source, assigned, status, ended, started, completed, travel, arrived, lat, lng, acc, note)
ON CONFLICT DO NOTHING;

-- 6. Chẩn đoán, báo giá, vật tư, tiến độ
INSERT INTO hrmss.diagnosis (diagnosis_id, visit_id, recorded_by, symptoms, findings, repair_recommendation, recorded_at)
VALUES
(1, 2, 4, 'Không lạnh, cục nóng kêu to', 'Thiếu gas R32, tụ block yếu', 'Nạp gas R32 và thay tụ block',
   (statement_timestamp() AT TIME ZONE 'UTC') - interval '100 minutes'),
(2, 3, 4, 'Ngăn mát không lạnh', 'Rơ-le khởi động hỏng', 'Thay rơ-le khởi động',
   (statement_timestamp() AT TIME ZONE 'UTC') - interval '170 minutes')
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.quotation (quotation_id, quotation_code, request_id, created_by, quotation_type, quotation_status, total_amount,
  sent_at, customer_decision, decided_at, decision_method, decision_recorded_by)
VALUES
(1, 'QT-DEMO-0001', 3, 4, 'INITIAL', 'SENT', 1100000.00,
   (statement_timestamp() AT TIME ZONE 'UTC') - interval '90 minutes', NULL, NULL, NULL, NULL),
(2, 'QT-DEMO-0002', 4, 4, 'INITIAL', 'APPROVED', 370000.00,
   (statement_timestamp() AT TIME ZONE 'UTC') - interval '160 minutes', 'APPROVED',
   (statement_timestamp() AT TIME ZONE 'UTC') - interval '150 minutes', 'APP', 8)
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.quotation_item (quotation_item_id, quotation_id, request_service_id, material_id, item_type, description_snapshot, quantity, unit_price) VALUES
(1, 1, 3,    NULL, 'SERVICE',  'Sửa chữa điều hòa / máy lạnh', 1, 250000.00),
(2, 1, NULL, 1,    'MATERIAL', 'Gas R32',                      1, 250000.00),
(3, 1, NULL, 4,    'MATERIAL', 'Tụ điện block máy lạnh',       1, 350000.00),
(4, 1, NULL, NULL, 'LABOR',    'Công thay tụ block',           1, 250000.00),
(5, 2, 4,    NULL, 'SERVICE',  'Sửa chữa tủ lạnh',             1, 250000.00),
(6, 2, NULL, 11,   'MATERIAL', 'Rơ-le khởi động tủ lạnh',      1, 120000.00)
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.material_usage (usage_id, visit_id, material_id, recorded_by, used_quantity, notes, recorded_at) VALUES
(1, 3, 11, 4, 1, 'Thay rơ-le mới', (statement_timestamp() AT TIME ZONE 'UTC') - interval '1 hour'),
(2, 4, 17, 6, 1, NULL,             (statement_timestamp() AT TIME ZONE 'UTC') - interval '5 days 1 hour')
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.repair_progress_update (progress_id, visit_id, assignment_id, recorded_by, progress_percent, note, recorded_at) VALUES
(1, 3, 3, 4, 30, 'Đã tháo rơ-le cũ',                 (statement_timestamp() AT TIME ZONE 'UTC') - interval '2 hours'),
(2, 3, 3, 4, 60, 'Đã lắp rơ-le mới, đang chạy thử', (statement_timestamp() AT TIME ZONE 'UTC') - interval '1 hour'),
(3, 4, 4, 6, 100, 'Hoàn thành vệ sinh 2 quạt',     (statement_timestamp() AT TIME ZONE 'UTC') - interval '5 days')
ON CONFLICT DO NOTHING;

-- 7. Đánh giá + điểm + voucher
INSERT INTO hrmss.customer_review (review_id, request_id, customer_id, technician_id, rating, review_text,
  punctuality_rating, attitude_rating, expertise_rating)
VALUES (1, 5, 1, 6, 5, 'Thợ đúng giờ, làm sạch sẽ, nhiệt tình', 5, 5, 5)
ON CONFLICT DO NOTHING;

-- Sổ điểm chỉ được thêm; trigger trg_point_txn_apply tự cộng/trừ customer.points.
INSERT INTO hrmss.customer_voucher (customer_voucher_id, customer_id, voucher_id, voucher_code, voucher_status, issued_at, expires_at)
SELECT 1, 1, v.voucher_id, 'DIEM20KDEMO01', 'AVAILABLE',
  (statement_timestamp() AT TIME ZONE 'UTC') - interval '4 days',
  (statement_timestamp() AT TIME ZONE 'UTC') + interval '26 days'
FROM hrmss.voucher v WHERE v.code_prefix = 'DIEM20K'
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.customer_voucher (customer_voucher_id, customer_id, voucher_id, voucher_code, voucher_status, source_request_id, issued_at, expires_at)
SELECT 2, 2, v.voucher_id, 'TRE20DEMO02', 'AVAILABLE', 2,
  (statement_timestamp() AT TIME ZONE 'UTC') - interval '1 hour',
  (statement_timestamp() AT TIME ZONE 'UTC') + interval '30 days'
FROM hrmss.voucher v WHERE v.code_prefix = 'TRE20'
ON CONFLICT DO NOTHING;

INSERT INTO hrmss.loyalty_point_transaction (point_transaction_id, customer_id, reason_type, points_delta, title, request_id, customer_voucher_id, created_by, created_at)
SELECT v.id, v.customer_id, v.reason, v.delta, v.title, v.request_id, v.cv,  v.by_user, (statement_timestamp() AT TIME ZONE 'UTC') + v.at
FROM (VALUES
  (1, 1, 'ADJUSTMENT', 150,  'Điểm chào mừng thành viên mới (dữ liệu mẫu)', NULL::bigint, NULL::bigint, 2, interval '-10 days'),
  (2, 1, 'REVIEW',     20,   'Đánh giá đơn REQ-DEMO-0005',                   5,            NULL,         7, interval '-5 days'),
  (3, 1, 'REDEEM',     -100, 'Đổi voucher giảm 20.000đ',                     NULL,         1,            7, interval '-4 days'),
  (4, 2, 'ADJUSTMENT', 50,   'Điểm chào mừng thành viên mới (dữ liệu mẫu)', NULL,         NULL,         2, interval '-3 days')
) AS v(id, customer_id, reason, delta, title, request_id, cv, by_user, at)
WHERE NOT EXISTS (SELECT 1 FROM hrmss.loyalty_point_transaction p WHERE p.point_transaction_id = v.id);

-- 8. Thông báo trong app
INSERT INTO hrmss.notification (notification_id, recipient_id, notification_type, title, body, icon, request_id, is_read, read_at, created_at)
SELECT v.id, v.recipient, v.type, v.title, v.body, v.icon, v.request_id, v.read_at IS NOT NULL,
  n + v.read_at, n + v.at
FROM (SELECT statement_timestamp() AT TIME ZONE 'UTC' AS n) t
CROSS JOIN (VALUES
  (1, 7, 'QUOTATION_SENT',   'Có báo giá mới',               'Đơn REQ-DEMO-0003: báo giá 1.100.000đ đang chờ bạn duyệt.', 'file-text',  3::bigint, NULL::interval,        interval '-90 minutes'),
  (2, 7, 'REQUEST_COMPLETED','Đơn đã hoàn thành',            'Đơn REQ-DEMO-0005 đã hoàn thành. Đánh giá để nhận 20 điểm.', 'check',      5,         interval '-4 days',   interval '-5 days'),
  (3, 8, 'TECHNICIAN_ON_WAY','Thợ đang đến',                 'Thợ Đặng Quang Minh đang trên đường đến.',                 'truck',      2,         NULL,                 interval '-10 minutes'),
  (4, 8, 'VOUCHER_ISSUED',   'Bạn nhận được voucher',        'Voucher TRE20DEMO02 bồi thường thợ đến muộn.',             'ticket',     2,         NULL,                 interval '-1 hour'),
  (5, 4, 'QUOTATION_APPROVED','Khách đã duyệt báo giá',      'Đơn REQ-DEMO-0004 đã được duyệt, bắt đầu sửa chữa.',       'check',      4,         interval '-140 minutes', interval '-150 minutes'),
  (6, 4, 'NEW_OPEN_REQUEST', 'Có đơn mới gần bạn',           'Đơn REQ-DEMO-0001: vệ sinh máy lạnh tại Cầu Giấy.',        'bell',       1,         NULL,                 interval '-30 minutes')
) AS v(id, recipient, type, title, body, icon, request_id, read_at, at)
ON CONFLICT DO NOTHING;

-- 9. Bộ đếm id: đẩy lên ít nhất bằng id lớn nhất để bản ghi tạo từ app/web không trùng khóa.
DO $$
DECLARE c record; seq text; mx bigint;
BEGIN
  FOR c IN SELECT table_name, column_name FROM information_schema.columns
           WHERE table_schema = 'hrmss' AND is_identity = 'YES'
  LOOP
    seq := pg_get_serial_sequence(format('hrmss.%I', c.table_name), c.column_name);
    CONTINUE WHEN seq IS NULL;
    EXECUTE format('SELECT max(%I) FROM hrmss.%I', c.column_name, c.table_name) INTO mx;
    IF mx IS NOT NULL THEN
      EXECUTE format('SELECT setval(%L, GREATEST(%s, (SELECT last_value FROM %s)))', seq, mx, seq);
    END IF;
  END LOOP;
END $$;

COMMIT;
