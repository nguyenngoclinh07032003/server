-- ==============================================================================
-- KỊCH BẢN ĐỒNG BỘ 100% DỮ LIỆU DỊCH VỤ, DANH MỤC, VẬT TƯ & ĐƠN HÀNG TỪ APPMOBILE VÀO POSTGRESQL
-- Tệp nguồn đối chiếu: appmobile/src/data.js -> Schema: hrmss (PostgreSQL 16)
-- Hướng dẫn sử dụng: Copy toàn bộ nội dung file này vào DBeaver (SQL Editor) và nhấn Alt + X (Execute SQL Script)
-- ==============================================================================

BEGIN;

SET search_path TO hrmss, public;

-- ==============================================================================
-- PHẦN 1: XÓA DỮ LIỆU CÁC BẢNG CÓ QUAN HỆ KHÓA NGOẠI (FK) VỚI SERVICE / CATEGORY / MATERIAL
-- (Thứ tự xóa chuẩn từ bảng con lá -> bảng trung gian -> bảng danh mục gốc)
-- ==============================================================================

DELETE FROM hrmss.attachment;
DELETE FROM hrmss.collection_handover_item;
DELETE FROM hrmss.collection_handover;
DELETE FROM hrmss.online_payment_transaction;
DELETE FROM hrmss.payment;
DELETE FROM hrmss.receivable_follow_up;
DELETE FROM hrmss.invoice_record;
DELETE FROM hrmss.acceptance_record;
DELETE FROM hrmss.customer_review;
DELETE FROM hrmss.repair_result_review;
DELETE FROM hrmss.quotation_item;
DELETE FROM hrmss.quotation;
DELETE FROM hrmss.material_usage;
DELETE FROM hrmss.diagnosis;
DELETE FROM hrmss.schedule_change_history;
DELETE FROM hrmss.technician_assignment;
DELETE FROM hrmss.repair_visit;
DELETE FROM hrmss.request_status_history;
DELETE FROM hrmss.service_request_service;
DELETE FROM hrmss.service_request;
DELETE FROM hrmss.technician_specialty;
DELETE FROM hrmss.material;
DELETE FROM hrmss.service;
DELETE FROM hrmss.service_category;

-- ==============================================================================
-- PHẦN 2: INSERT 7 DANH MỤC DỊCH VỤ Y HỆT APPMOBILE (CATEGORIES - appmobile/src/data.js)
-- ==============================================================================

-- type_icon = mã icon của app (trùng "Mã App" trong mô tả); icon = tên icon Lucide.
-- Cột có từ migration 20261112_service_category_lucide_icon.sql; chạy migration trước file này.
INSERT INTO hrmss.service_category (category_id, category_name, description, type_icon, icon, is_active) VALUES
(1, 'Máy lạnh', 'Mã App: may-lanh | Vệ sinh, sạc gas, sửa chữa và bảo dưỡng định kỳ máy lạnh treo tường, âm trần, tủ đứng', 'may-lanh', 'air-vent', TRUE),
(2, 'Máy giặt/sấy', 'Mã App: may-giat | Vệ sinh lồng giặt cửa trên, cửa trước, sửa chữa và bảo dưỡng máy giặt quần áo', 'may-giat', 'washing-machine', TRUE),
(3, 'Tủ lạnh', 'Mã App: tu-lanh | Vệ sinh, khử khuẩn và sửa chữa tủ lạnh gia đình, tủ lạnh side-by-side', 'tu-lanh', 'refrigerator', TRUE),
(4, 'Máy nước nóng/Bồn nước', 'Mã App: nuoc-nong | Vệ sinh bình nước nóng, bình năng lượng mặt trời và bồn nước sinh hoạt', 'nuoc-nong', 'heater', TRUE),
(5, 'Máy hút mùi/khói', 'Mã App: hut-mui | Vệ sinh lưới lọc mỡ và bảo dưỡng máy hút mùi nhà bếp', 'hut-mui', 'cooking-pot', TRUE),
(6, 'Quạt điều hòa/nước', 'Mã App: quat | Vệ sinh quạt điều hòa hơi nước, quạt đứng và quạt treo tường', 'quat', 'fan', TRUE),
(7, 'Máy lọc không khí', 'Mã App: loc-khong-khi | Vệ sinh màng lọc và bảo dưỡng máy lọc không khí gia đình', 'loc-khong-khi', 'wind', TRUE);

-- ==============================================================================
-- PHẦN 3: INSERT 28 DỊCH VỤ Y HỆT APPMOBILE (SERVICES + REPAIR_SERVICES + LIFETIME_SERVICES)
-- ==============================================================================

INSERT INTO hrmss.service (service_id, category_id, service_name, description, base_price, is_active) VALUES
-- 1. Nhóm Máy lạnh (category_id = 1) - Dịch vụ Vệ sinh & Sạc gas
(1,  1, 'Vệ sinh máy lạnh từ 1-2.5 HP',                  'Mã App: vs-ml-1 | Giá cũ: 200.000đ | Đã bán 631,7k | Đánh giá: 5.0 (16.732) | BH 60 ngày', 180000.00, TRUE),
(2,  1, 'Vệ sinh Máy lạnh Âm Trần',                      'Mã App: vs-ml-am-tran | Giá cũ: 600.000đ | Đã bán 230 | Đánh giá: 5.0 | BH 60 ngày',       480000.00, TRUE),
(3,  1, 'Sạc gas R410 - R32 (Inverter) máy lạnh 1HP...', 'Mã App: gas-410-1hp | Đã bán 104 | BH 60 ngày',                                             850000.00, TRUE),
(4,  1, 'Vệ sinh Máy lạnh Tủ Đứng',                      'Mã App: vs-ml-tu-dung | Giá cũ: 600.000đ | Đã bán 20 | Đánh giá: 5.0 | BH 60 ngày',        480000.00, TRUE),
(5,  1, 'Sạc gas R410 - R32 (Inverter) máy lạnh 2H...',  'Mã App: gas-410-2hp | Đã bán 10 | BH 60 ngày',                                             1150000.00, TRUE),
(6,  1, 'Sạc gas R22 (Mono) máy lạnh 1-1.5 HP',          'Mã App: gas-r22-1hp | Đã bán 8 | BH 60 ngày',                                               700000.00, TRUE),
(7,  1, 'Vệ sinh chuyên sâu máy lạnh treo tường 1-2,5 HP', 'Mã App: vs-ml-chuyen-sau | Giá cũ: 750.000đ | BH 60 ngày',                                600000.00, TRUE),
(8,  1, 'Sạc gas R22 (Mono) máy lạnh 2HP-2.5HP',         'Mã App: gas-r22-2hp | BH 60 ngày',                                                          850000.00, TRUE),

-- 2. Nhóm Máy giặt/sấy (category_id = 2)
(9,  2, 'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trên',             'Mã App: vs-mg-tren | Giá cũ: 420.000đ | Đã bán 8,3k | Đánh giá: 5.0 | BH 60 ngày',         357000.00, TRUE),
(10, 2, 'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trước',            'Mã App: vs-mg-truoc | Giá cũ: 650.000đ | Đã bán 7,1k | Đánh giá: 5.0 | BH 60 ngày',        552500.00, TRUE),
(11, 2, 'Dịch Vụ Vệ Sinh Máy Giặt Quần Áo',              'Mã App: vs-mg-quan-ao | Giá cũ: 420.000đ | Đã bán 185 | Đánh giá: 4.9 | BH 60 ngày',       357000.00, TRUE),

-- 3. Nhóm Tủ lạnh (category_id = 3)
(12, 3, 'Vệ sinh Tủ lạnh ≤ 300 lít',                     'Mã App: vs-tl-300 | Giá cũ: 275.000đ | Đã bán 66 | BH 60 ngày',                            247500.00, TRUE),
(13, 3, 'Vệ sinh Tủ lạnh side-by-side',                  'Mã App: vs-tl-side | Giá cũ: 500.000đ | Đã bán 29 | BH 60 ngày',                           450000.00, TRUE),
(14, 3, 'Vệ sinh Tủ lạnh > 300 lít',                     'Mã App: vs-tl-tren300 | Giá cũ: 350.000đ | Đã bán 23 | BH 60 ngày',                        315000.00, TRUE),

-- 4. Nhóm Máy nước nóng/Bồn nước (category_id = 4)
(15, 4, 'Vệ sinh Bình nước nóng',                        'Mã App: vs-bnn | Đã bán 106 | BH 60 ngày',                                                 250000.00, TRUE),
(16, 4, 'Vệ sinh Bình năng lượng mặt trời ≤ 300 lít',    'Mã App: vs-nlmt-300 | Đã bán 26 | BH 60 ngày',                                             700000.00, TRUE),
(17, 4, 'Vệ sinh Bình năng lượng mặt trời > 300 lít',    'Mã App: vs-nlmt-tren300 | Đã bán 2 | BH 60 ngày',                                          900000.00, TRUE),
(18, 4, 'Vệ sinh bồn nước từ 2500 đến 5000 lít',         'Mã App: vs-bon-2500 | Giá cũ: 750.000đ | BH 60 ngày',                                      525000.00, TRUE),
(19, 4, 'Vệ sinh bồn nước dưới 2500 lít',                'Mã App: vs-bon-duoi | Giá cũ: 550.000đ | BH 60 ngày',                                      385000.00, TRUE),

-- 5. Nhóm Máy hút mùi/khói (category_id = 5)
(20, 5, 'Vệ sinh Máy hút mùi',                           'Mã App: vs-hut-mui | Đã bán 29 | BH 60 ngày',                                              350000.00, TRUE),

-- 6. Nhóm Quạt điều hòa/nước (category_id = 6)
(21, 6, 'Vệ sinh Quạt điều hòa',                         'Mã App: vs-quat-dh | Giá cũ: 200.000đ | Đã bán 329 | Đánh giá: 5.0 | BH 60 ngày',          180000.00, TRUE),
(22, 6, 'Vệ sinh Quạt đứng/treo tường',                  'Mã App: vs-quat-dung | Đã bán 184 | BH 60 ngày',                                           150000.00, TRUE),

-- 7. Nhóm Máy lọc không khí (category_id = 7)
(23, 7, 'Vệ sinh Máy lọc không khí',                     'Mã App: vs-loc-kk | Đã bán 16 | BH 60 ngày',                                               250000.00, TRUE),

-- 8. Nhóm Dịch vụ Sửa chữa (REPAIR_SERVICES trên App Mobile)
(24, 1, 'Kiểm tra / sửa máy lạnh không lạnh',            'Mã App: sc-ml | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày',                            200000.00, TRUE),
(25, 2, 'Kiểm tra / sửa máy giặt không vắt',             'Mã App: sc-mg | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày',                            200000.00, TRUE),
(26, 3, 'Kiểm tra / sửa tủ lạnh kém lạnh',               'Mã App: sc-tl | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày',                            200000.00, TRUE),

-- 9. Nhóm Gói Bảo dưỡng Trọn đời (LIFETIME_SERVICES trên App Mobile)
(27, 1, 'Gói bảo dưỡng trọn đời máy lạnh treo tường',    'Mã App: td-ml | Gói bảo dưỡng định kỳ máy lạnh treo tường | BH 60 ngày',                  1200000.00, TRUE),
(28, 2, 'Gói bảo dưỡng trọn đời máy giặt',               'Mã App: td-mg | Gói bảo dưỡng định kỳ máy giặt | BH 60 ngày',                              900000.00, TRUE);

-- ==============================================================================
-- PHẦN 4: INSERT 18 VẬT TƯ LINH KIỆN Y HỆT APPMOBILE (MATERIALS - appmobile/src/data.js)
-- ==============================================================================

INSERT INTO hrmss.material (material_id, material_name, unit_of_measure) VALUES
(1,  'Gas R32',                          'kg'),
(2,  'Gas R410A',                        'kg'),
(3,  'Gas R22',                          'kg'),
(4,  'Tụ điện block máy lạnh',           'cái'),
(5,  'Ống đồng + bảo ôn',                'm'),
(6,  'Ống thoát nước',                   'm'),
(7,  'Van xả máy giặt',                  'cái'),
(8,  'Dây curoa máy giặt',               'sợi'),
(9,  'Bơm xả máy giặt cửa trước',        'cái'),
(10, 'Gioăng cửa tủ lạnh',               'bộ'),
(11, 'Rơ-le khởi động tủ lạnh',          'cái'),
(12, 'Cảm biến nhiệt tủ lạnh',           'cái'),
(13, 'Thanh nhiệt bình nóng lạnh',       'cái'),
(14, 'Thanh magie chống cặn',            'cái'),
(15, 'Lưới lọc máy hút mùi',             'tấm'),
(16, 'Màng lọc HEPA',                    'tấm'),
(17, 'Dung dịch vệ sinh chuyên dụng',    'chai'),
(18, 'Dây điện + CB',                    'bộ');

-- ==============================================================================
-- PHẦN 5: ĐẢM BẢO TÀI KHOẢN MẪU, KHÁCH HÀNG, SỔ ĐỊA CHỈ, CHUYÊN MÔN THỢ & ĐƠN HÀNG MẪU
-- ==============================================================================

-- 5.0. Đảm bảo cột email_verified tồn tại trên user_account (mặc định FALSE cho tài khoản tự đăng ký, TRUE cho tài khoản seed)
ALTER TABLE hrmss.user_account ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;

-- Đảm bảo tài khoản customer01..03, tech01..03, staff01..02, manager01 và sổ địa chỉ tồn tại
INSERT INTO hrmss.user_account (user_id, role_id, username, email, password_hash, account_status, email_verified) VALUES
(51, 4, 'manager01', 'phamquangkhang@hrmss.vn', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE),
(52, 3, 'staff01', 'nguyenthimai@hrmss.vn', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE),
(53, 3, 'staff02', 'tranthithuhuong@hrmss.vn', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE),
(54, 2, 'tech01', 'hoangvantho@hrmss.vn', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE),
(55, 2, 'tech02', 'dangquangminh@hrmss.vn', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE),
(56, 2, 'tech03', 'lequoccuong@hrmss.vn', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE),
(57, 1, 'customer01', 'hieubt@gmail.com', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE),
(58, 1, 'customer02', 'khiemnt@gmail.com', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE),
(59, 1, 'customer03', 'xuandt@gmail.com', 'scrypt$v1$32768$8$3$f92dddd4557e6ac2b1e2f7377e5ff40d$f748c1413ec64d604c7735a0878f2cb500b5404ee9fdf4a51d80ed111611690955a17b2f7f48be733597f8855fc197a01ac80563d66ed564c9587e920ca4a22c', 'ACTIVE', TRUE)
ON CONFLICT (user_id) DO UPDATE
SET role_id = EXCLUDED.role_id, username = EXCLUDED.username, email = EXCLUDED.email, password_hash = EXCLUDED.password_hash, account_status = 'ACTIVE', email_verified = TRUE;

INSERT INTO hrmss.user_information (user_id, full_name, phone, address, id_card_number, date_of_birth, position_id, notes) VALUES
(51, 'Phạm Quang Khang', '0912345678', 'Số 25 ngõ 165 đường Cầu Giấy, Hà Nội', '001092002222', '1992-05-20', 7, 'Trưởng phòng vận hành & điều phối thợ'),
(52, 'Nguyễn Thị Mai', '0923456789', 'P502 Chung cư CT3 Mỹ Đình, Nam Từ Liêm, Hà Nội', '001195003333', '1995-08-12', 5, 'Điều phối viên ca sáng, trực tổng đài'),
(53, 'Trần Thị Thu Hương', '0934567890', 'Số 12 đường Trần Thái Tông, Cầu Giấy, Hà Nội', '001196004444', '1996-11-05', 6, 'Kế toán quản lý công nợ và hóa đơn'),
(54, 'Hoàng Văn Thọ', '0945678901', 'Số 88 ngõ 20 Hồ Tùng Mậu, Mai Dịch, Cầu Giấy, Hà Nội', '001088005555', '1988-03-25', 1, 'Kỹ thuật viên trưởng tổ Điện lạnh'),
(55, 'Đặng Quang Minh', '0956789012', 'Số 102 Mễ Trì Hạ, Nam Từ Liêm, Hà Nội', '001094006666', '1994-09-18', 2, 'Thợ chuyên sửa máy giặt, máy sấy'),
(56, 'Lê Quốc Cường', '0967890123', 'Số 54 Liễu Giai, Ba Đình, Hà Nội', '001093007777', '1993-12-01', 3, 'Thợ chuyên máy hút mùi và lọc không khí'),
(57, 'Bùi Trung Hiếu', '0978901234', 'Tầng 12 Phòng 1204 Tòa FPT Tower, Phố Duy Tân, Dịch Vọng Hậu, Cầu Giấy, Hà Nội', '001085008888', '1985-07-10', NULL, 'Khách hàng thân thiết VIP'),
(58, 'Ngô Tuấn Khiêm', '0989012345', 'Phòng 2208 Tòa A, Chung cư The Sun Mễ Trì, Nam Từ Liêm, Hà Nội', '001091009999', '1991-04-02', NULL, 'Khách hàng cá nhân'),
(59, 'Doãn Thị Xuân', '0990123456', 'Biệt thự số 12 Khu Ngoại Giao Đoàn, Liễu Giai, Ba Đình, Hà Nội', '001189001010', '1989-10-28', NULL, 'Khách hàng gia đình')
ON CONFLICT (user_id) DO UPDATE
SET full_name = EXCLUDED.full_name, phone = EXCLUDED.phone, address = EXCLUDED.address;

INSERT INTO hrmss.customer (customer_id, user_id, customer_name, phone, email, notes) VALUES
(1, 57, 'Bùi Trung Hiếu', '0978901234', 'hieubt@gmail.com', 'Khách hàng VIP, hay đặt dịch vụ bảo dưỡng điều hòa'),
(2, 58, 'Ngô Tuấn Khiêm', '0989012345', 'khiemnt@gmail.com', 'Khách hàng đặt sửa máy giặt gia đình'),
(3, 59, 'Doãn Thị Xuân', '0990123456', 'xuandt@gmail.com', 'Khách hàng yêu cầu thợ đến đúng giờ hẹn')
ON CONFLICT (customer_id) DO UPDATE
SET user_id = EXCLUDED.user_id, customer_name = EXCLUDED.customer_name, phone = EXCLUDED.phone, email = EXCLUDED.email;

INSERT INTO hrmss.service_address (address_id, customer_id, address_text, contact_name, contact_phone, is_default) VALUES
(1, 1, 'Tầng 12 Phòng 1204 Tòa FPT Tower, Phố Duy Tân, Dịch Vọng Hậu, Cầu Giấy, Hà Nội', 'Bùi Trung Hiếu', '0978901234', TRUE),
(2, 1, 'Số 85 ngõ 105 đường Hồ Tùng Mậu, Mai Dịch, Cầu Giấy, Hà Nội', 'Vợ anh Hiếu', '0978999888', FALSE),
(3, 2, 'Phòng 2208 Tòa A, Chung cư The Sun Mễ Trì, Nam Từ Liêm, Hà Nội', 'Ngô Tuấn Khiêm', '0989012345', TRUE),
(4, 3, 'Biệt thự số 12 Khu Ngoại Giao Đoàn, Liễu Giai, Ba Đình, Hà Nội', 'Doãn Thị Xuân', '0990123456', TRUE)
ON CONFLICT (address_id) DO UPDATE
SET customer_id = EXCLUDED.customer_id, address_text = EXCLUDED.address_text, contact_name = EXCLUDED.contact_name, contact_phone = EXCLUDED.contact_phone, is_default = EXCLUDED.is_default;

-- 5.1. Chuyên môn kỹ thuật viên (Technician Specialty)
INSERT INTO hrmss.technician_specialty (technician_id, category_id, maintained_by) VALUES
(54, 1, 51), -- Thợ Hoàng Văn Thọ (tech01): Máy lạnh
(54, 2, 51), -- Thợ Hoàng Văn Thọ (tech01): Máy giặt/sấy
(54, 3, 51), -- Thợ Hoàng Văn Thọ (tech01): Tủ lạnh
(55, 2, 51), -- Thợ Đặng Quang Minh (tech02): Máy giặt/sấy
(55, 4, 51), -- Thợ Đặng Quang Minh (tech02): Máy nước nóng/Bồn nước
(55, 6, 51), -- Thợ Đặng Quang Minh (tech02): Quạt điều hòa/nước
(56, 5, 51), -- Thợ Lê Quốc Cường (tech03): Máy hút mùi/khói
(56, 7, 51)  -- Thợ Lê Quốc Cường (tech03): Máy lọc không khí
ON CONFLICT (technician_id, category_id) DO NOTHING;

-- 5.2. Đơn yêu cầu dịch vụ (Service Request)
INSERT INTO hrmss.service_request (
    request_id, request_code, customer_id, created_by, request_type,
    problem_description, service_address_snapshot, contact_name_snapshot, contact_phone_snapshot,
    preferred_time, request_status, payment_due_date, warranty_start_date, warranty_end_date
) VALUES
(
    1, 'SR-20261104-001', 1, 57, 'STANDARD',
    'Vệ sinh máy lạnh từ 1-2.5 HP và kiểm tra máy lạnh chảy nước ở dàn lạnh phòng khách.',
    'Tầng 12 Phòng 1204 Tòa FPT Tower, Phố Duy Tân, Dịch Vọng Hậu, Cầu Giấy, Hà Nội', 'Bùi Trung Hiếu', '0978901234',
    (CURRENT_TIMESTAMP - INTERVAL '2 days'), 'COMPLETED',
    (CURRENT_DATE - 2), (CURRENT_DATE - 2), (CURRENT_DATE + 58)
),
(
    2, 'SR-20261104-002', 2, 58, 'STANDARD',
    'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trước và kiểm tra máy giặt không vắt, kêu to khi quay.',
    'Phòng 2208 Tòa A, Chung cư The Sun Mễ Trì, Nam Từ Liêm, Hà Nội', 'Ngô Tuấn Khiêm', '0989012345',
    (CURRENT_TIMESTAMP - INTERVAL '1 hour'), 'IN_PROGRESS',
    (CURRENT_DATE + 1), NULL, NULL
),
(
    3, 'SR-20261104-003', 3, 59, 'STANDARD',
    'Vệ sinh Tủ lạnh ≤ 300 lít và kiểm tra tủ lạnh kém lạnh ngăn mát.',
    'Biệt thự số 12 Khu Ngoại Giao Đoàn, Liễu Giai, Ba Đình, Hà Nội', 'Doãn Thị Xuân', '0990123456',
    (CURRENT_TIMESTAMP + INTERVAL '3 hours'), 'ASSIGNED',
    (CURRENT_DATE + 2), NULL, NULL
),
(
    4, 'SR-20261104-004', 1, 57, 'STANDARD',
    'Vệ sinh Máy hút mùi nhà bếp bám nhiều dầu mỡ, cần thay lưới lọc.',
    'Số 85 ngõ 105 đường Hồ Tùng Mậu, Mai Dịch, Cầu Giấy, Hà Nội', 'Vợ anh Hiếu', '0978999888',
    (CURRENT_TIMESTAMP + INTERVAL '1 day'), 'RECEIVED',
    NULL, NULL, NULL
),
(
    5, 'SR-20261104-005', 2, 58, 'STANDARD',
    'Vệ sinh Quạt điều hòa tại phòng ngủ tầng 2.',
    'Phòng 2208 Tòa A, Chung cư The Sun Mễ Trì, Nam Từ Liêm, Hà Nội', 'Ngô Tuấn Khiêm', '0989012345',
    (CURRENT_TIMESTAMP - INTERVAL '1 day'), 'CANCELLED_BY_CUSTOMER',
    NULL, NULL, NULL
);

-- 5.3. Dịch vụ được chọn trong đơn (Service Request Service - khớp 100% tên và giá trên App Mobile)
INSERT INTO hrmss.service_request_service (request_service_id, request_id, service_id, service_name_snapshot, selected_price, notes) VALUES
(1, 1, 1,  'Vệ sinh máy lạnh từ 1-2.5 HP',           180000.00, 'Vệ sinh dàn nóng và dàn lạnh'),
(2, 1, 24, 'Kiểm tra / sửa máy lạnh không lạnh',     200000.00, 'Kiểm tra áp suất gas và ống thoát nước'),
(3, 2, 10, 'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trước',     552500.00, 'Vệ sinh lồng giặt và gioăng cửa'),
(4, 2, 25, 'Kiểm tra / sửa máy giặt không vắt',      200000.00, 'Kiểm tra dây curoa và bơm xả'),
(5, 3, 12, 'Vệ sinh Tủ lạnh ≤ 300 lít',              247500.00, 'Vệ sinh khử khuẩn ngăn đá và ngăn mát'),
(6, 3, 26, 'Kiểm tra / sửa tủ lạnh kém lạnh',        200000.00, 'Kiểm tra cảm biến nhiệt và rơ-le'),
(7, 4, 20, 'Vệ sinh Máy hút mùi',                    350000.00, 'Ngâm tẩy dầu mỡ lưới lọc'),
(8, 5, 21, 'Vệ sinh Quạt điều hòa',                  180000.00, 'Vệ sinh tấm làm mát và bình chứa nước');

-- 5.4. Chuyến thăm sửa chữa hiện trường (Repair Visit)
INSERT INTO hrmss.repair_visit (
    visit_id, request_id, visit_number, scheduled_start, scheduled_end,
    visit_status, work_performed, testing_result, handover_result
) VALUES
(
    1, 1, 1, (CURRENT_TIMESTAMP - INTERVAL '2 days' - INTERVAL '2 hours'), (CURRENT_TIMESTAMP - INTERVAL '2 days'),
    'WORK_COMPLETED', 'Đã vệ sinh máy lạnh từ 1-2.5 HP, thông ống thoát nước và nạp bổ sung Gas R32.',
    'Đã vận hành chạy thử thiết bị ổn định (≥15 phút), nhiệt độ gió đạt 16 độ C.',
    'Đã thu dọn & vệ sinh sạch sẽ khu vực thi công, kích hoạt bảo hành điện tử 60 ngày.'
),
(
    2, 2, 1, (CURRENT_TIMESTAMP - INTERVAL '1 hour'), (CURRENT_TIMESTAMP + INTERVAL '2 hours'),
    'IN_PROGRESS', 'Đang thực hiện Dịch Vụ Vệ Sinh Máy Giặt Cửa Trước và thay Dây curoa máy giặt.',
    'Đang kiểm tra chạy thử chế độ vắt.',
    'Chưa bàn giao'
),
(
    3, 3, 1, (CURRENT_TIMESTAMP + INTERVAL '3 hours'), (CURRENT_TIMESTAMP + INTERVAL '5 hours'),
    'SCHEDULED', NULL, NULL, NULL
),
(
    4, 4, 1, (CURRENT_TIMESTAMP + INTERVAL '1 day'), NULL,
    'SCHEDULED', NULL, NULL, NULL
);

-- 5.5. Phân công thợ (Technician Assignment)
INSERT INTO hrmss.technician_assignment (assignment_id, visit_id, technician_id, assigned_by, assigned_at, ended_at, assignment_status, notes) VALUES
(1, 1, 54, 52, (CURRENT_TIMESTAMP - INTERVAL '2 days' - INTERVAL '3 hours'), (CURRENT_TIMESTAMP - INTERVAL '2 days'), 'ENDED',  'Thợ Hoàng Văn Thọ hoàn thành vệ sinh & nạp gas máy lạnh'),
(2, 2, 55, 52, (CURRENT_TIMESTAMP - INTERVAL '2 hours'), NULL, 'ACTIVE', 'Thợ Đặng Quang Minh đang vệ sinh & sửa máy giặt cửa trước'),
(3, 3, 54, 52, (CURRENT_TIMESTAMP - INTERVAL '30 minutes'), NULL, 'ACTIVE', 'Phân công thợ Hoàng Văn Thọ đến vệ sinh & kiểm tra tủ lạnh');

-- 5.6. Chẩn đoán kỹ thuật (Diagnosis)
INSERT INTO hrmss.diagnosis (diagnosis_id, visit_id, recorded_by, symptoms, findings, repair_recommendation) VALUES
(1, 1, 54, 'Dàn lạnh bám bụi, Thiếu gas, Nghẹt ống thoát nước', 'Máng nước ngưng tụ bám cặn gây chảy nước, thiếu hụt Gas R32.', 'Vệ sinh máy lạnh từ 1-2.5 HP và nạp bổ sung 1kg Gas R32.'),
(2, 2, 55, 'Lồng giặt bám cặn, Mòn dây curoa', 'Dây curoa máy giặt bị giãn trượt khi vắt tốc độ cao.', 'Vệ sinh lồng giặt cửa trước và thay mới 1 sợi Dây curoa máy giặt.');

-- 5.7. Vật tư linh kiện sử dụng (Material Usage - khớp material_id 1..18 trên App Mobile)
INSERT INTO hrmss.material_usage (usage_id, visit_id, material_id, recorded_by, used_quantity, notes) VALUES
(1, 1, 1, 54, 1.000, 'Gas R32 (250.000đ/kg)'),
(2, 2, 8, 55, 1.000, 'Dây curoa máy giặt (180.000đ/sợi)');

-- 5.8. Báo giá & Chi tiết báo giá (Quotation & Quotation Item - khớp giá trên App Mobile)
INSERT INTO hrmss.quotation (
    quotation_id, quotation_code, request_id, created_by, quotation_type,
    quotation_status, total_amount, sent_at, customer_decision, decided_at, decision_method
) VALUES
(1, 'QT-20261104-001', 1, 54, 'INITIAL', 'APPROVED', 430000.00, (CURRENT_TIMESTAMP - INTERVAL '2 days' - INTERVAL '2 hours'), 'APPROVED', (CURRENT_TIMESTAMP - INTERVAL '2 days' - INTERVAL '2 hours'), 'APP'),
(2, 'QT-20261104-002', 2, 55, 'INITIAL', 'APPROVED', 732500.00, (CURRENT_TIMESTAMP - INTERVAL '1 hour'), 'APPROVED', (CURRENT_TIMESTAMP - INTERVAL '50 minutes'), 'APP');

INSERT INTO hrmss.quotation_item (
    quotation_item_id, quotation_id, request_service_id, material_id, item_type, description_snapshot, quantity, unit_price
) VALUES
(1, 1, 1,    NULL, 'SERVICE',  'Vệ sinh máy lạnh từ 1-2.5 HP',         1.000, 180000.00),
(2, 1, NULL, 1,    'MATERIAL', 'Gas R32',                              1.000, 250000.00),
(3, 2, 3,    NULL, 'SERVICE',  'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trước',   1.000, 552500.00),
(4, 2, NULL, 8,    'MATERIAL', 'Dây curoa máy giặt',                   1.000, 180000.00);

-- 5.9. Nghiệm thu, Hóa đơn, Thanh toán & Đánh giá cho Đơn số 1
INSERT INTO hrmss.acceptance_record (acceptance_id, request_id, recorded_by, acceptance_date, acceptance_outcome, customer_confirmation_method, notes) VALUES
(1, 1, 54, (CURRENT_TIMESTAMP - INTERVAL '2 days'), 'PASSED', 'APP_SIGNATURE', 'Khách hàng Bùi Trung Hiếu nghiệm thu máy lạnh mát sâu, hoạt động êm.');

INSERT INTO hrmss.invoice_record (invoice_id, request_id, recorded_by, invoice_reference, issued_date, invoice_amount, invoice_status, notes) VALUES
(1, 1, 53, 'INV-20261104-001', (CURRENT_DATE - 2), 430000.00, 'PAID', 'Thanh toán qua VNPay QR trên ứng dụng Thợ HRMSS');

INSERT INTO hrmss.payment (payment_id, request_id, amount, payment_method, payment_channel, payment_status, transaction_reference, paid_at, recorded_by) VALUES
(1, 1, 430000.00, 'VNPAY', 'ONLINE', 'CONFIRMED', 'VNPAY_TXN_99882314_HRMSS', (CURRENT_TIMESTAMP - INTERVAL '2 days'), 53);

INSERT INTO hrmss.online_payment_transaction (online_transaction_id, payment_id, request_id, provider, provider_transaction_reference, requested_amount, transaction_status, initiated_at, confirmed_at) VALUES
(1, 1, 1, 'VNPAY', 'VNPAY_TXN_99882314_HRMSS', 430000.00, 'SUCCESS', (CURRENT_TIMESTAMP - INTERVAL '2 days' - INTERVAL '5 minutes'), (CURRENT_TIMESTAMP - INTERVAL '2 days'));

INSERT INTO hrmss.customer_review (review_id, request_id, customer_id, technician_id, rating, review_text, punctuality_rating, attitude_rating, expertise_rating) VALUES
(1, 1, 1, 54, 5, 'Thợ Hoàng Văn Thọ đến đúng giờ, vệ sinh máy lạnh sạch sẽ, báo giá Gas R32 minh bạch trên app.', 5, 5, 5);

INSERT INTO hrmss.request_status_history (history_id, request_id, changed_by, previous_status, new_status, reason, changed_at) VALUES
(1, 1, 57, NULL,          'RECEIVED',               'Khách hàng đặt lịch trên ứng dụng Thợ HRMSS', (CURRENT_TIMESTAMP - INTERVAL '2 days' - INTERVAL '4 hours')),
(2, 1, 52, 'RECEIVED',    'ASSIGNED',               'Điều phối thợ Hoàng Văn Thọ',                 (CURRENT_TIMESTAMP - INTERVAL '2 days' - INTERVAL '3 hours')),
(3, 1, 54, 'ASSIGNED',    'IN_PROGRESS',            'Thợ check-in tại địa chỉ khách hàng',         (CURRENT_TIMESTAMP - INTERVAL '2 days' - INTERVAL '2 hours')),
(4, 1, 54, 'IN_PROGRESS', 'COMPLETED',              'Hoàn tất dịch vụ, nghiệm thu và thanh toán',  (CURRENT_TIMESTAMP - INTERVAL '2 days')),
(5, 2, 58, NULL,          'RECEIVED',               'Khách hàng đặt lịch vệ sinh máy giặt cửa trước', (CURRENT_TIMESTAMP - INTERVAL '3 hours')),
(6, 2, 52, 'RECEIVED',    'ASSIGNED',               'Điều phối thợ Đặng Quang Minh',               (CURRENT_TIMESTAMP - INTERVAL '2 hours')),
(7, 2, 55, 'ASSIGNED',    'IN_PROGRESS',            'Thợ bắt đầu vệ sinh và thay dây curoa',       (CURRENT_TIMESTAMP - INTERVAL '1 hour')),
(8, 3, 59, NULL,          'RECEIVED',               'Khách hàng đặt lịch vệ sinh tủ lạnh',         (CURRENT_TIMESTAMP - INTERVAL '2 hours')),
(9, 3, 52, 'RECEIVED',    'ASSIGNED',               'Phân công thợ Hoàng Văn Thọ',                 (CURRENT_TIMESTAMP - INTERVAL '30 minutes')),
(10, 4, 57, NULL,         'RECEIVED',               'Khách hàng đặt lịch vệ sinh máy hút mùi',     (CURRENT_TIMESTAMP - INTERVAL '1 hour')),
(11, 5, 58, NULL,         'RECEIVED',               'Khách hàng đặt lịch vệ sinh quạt điều hòa',   (CURRENT_TIMESTAMP - INTERVAL '1 day' - INTERVAL '2 hours')),
(12, 5, 58, 'RECEIVED',   'CANCELLED_BY_CUSTOMER',  'Khách bận việc đột xuất cần hoãn lịch',       (CURRENT_TIMESTAMP - INTERVAL '1 day'));

-- ==============================================================================
-- PHẦN 6: ĐỒNG BỘ LẠI BỘ ĐẾM IDENTITY SEQUENCE CHO CÁC BẢNG
-- ==============================================================================

SELECT pg_catalog.setval('hrmss.user_account_user_id_seq', (SELECT COALESCE(MAX(user_id), 1) FROM hrmss.user_account), true);
SELECT pg_catalog.setval('hrmss.customer_customer_id_seq', (SELECT COALESCE(MAX(customer_id), 1) FROM hrmss.customer), true);
SELECT pg_catalog.setval('hrmss.service_address_address_id_seq', (SELECT COALESCE(MAX(address_id), 1) FROM hrmss.service_address), true);
SELECT pg_catalog.setval('hrmss.service_category_category_id_seq', (SELECT COALESCE(MAX(category_id), 1) FROM hrmss.service_category), true);
SELECT pg_catalog.setval('hrmss.service_service_id_seq', (SELECT COALESCE(MAX(service_id), 1) FROM hrmss.service), true);
SELECT pg_catalog.setval('hrmss.material_material_id_seq', (SELECT COALESCE(MAX(material_id), 1) FROM hrmss.material), true);
SELECT pg_catalog.setval('hrmss.service_request_request_id_seq', (SELECT COALESCE(MAX(request_id), 1) FROM hrmss.service_request), true);
SELECT pg_catalog.setval('hrmss.service_request_service_request_service_id_seq', (SELECT COALESCE(MAX(request_service_id), 1) FROM hrmss.service_request_service), true);
SELECT pg_catalog.setval('hrmss.repair_visit_visit_id_seq', (SELECT COALESCE(MAX(visit_id), 1) FROM hrmss.repair_visit), true);
SELECT pg_catalog.setval('hrmss.technician_assignment_assignment_id_seq', (SELECT COALESCE(MAX(assignment_id), 1) FROM hrmss.technician_assignment), true);
SELECT pg_catalog.setval('hrmss.diagnosis_diagnosis_id_seq', (SELECT COALESCE(MAX(diagnosis_id), 1) FROM hrmss.diagnosis), true);
SELECT pg_catalog.setval('hrmss.material_usage_usage_id_seq', (SELECT COALESCE(MAX(usage_id), 1) FROM hrmss.material_usage), true);
SELECT pg_catalog.setval('hrmss.quotation_quotation_id_seq', (SELECT COALESCE(MAX(quotation_id), 1) FROM hrmss.quotation), true);
SELECT pg_catalog.setval('hrmss.quotation_item_quotation_item_id_seq', (SELECT COALESCE(MAX(quotation_item_id), 1) FROM hrmss.quotation_item), true);
SELECT pg_catalog.setval('hrmss.acceptance_record_acceptance_id_seq', (SELECT COALESCE(MAX(acceptance_id), 1) FROM hrmss.acceptance_record), true);
SELECT pg_catalog.setval('hrmss.invoice_record_invoice_id_seq', (SELECT COALESCE(MAX(invoice_id), 1) FROM hrmss.invoice_record), true);
SELECT pg_catalog.setval('hrmss.payment_payment_id_seq', (SELECT COALESCE(MAX(payment_id), 1) FROM hrmss.payment), true);
SELECT pg_catalog.setval('hrmss.online_payment_transaction_online_transaction_id_seq', (SELECT COALESCE(MAX(online_transaction_id), 1) FROM hrmss.online_payment_transaction), true);
SELECT pg_catalog.setval('hrmss.customer_review_review_id_seq', (SELECT COALESCE(MAX(review_id), 1) FROM hrmss.customer_review), true);
SELECT pg_catalog.setval('hrmss.request_status_history_history_id_seq', (SELECT COALESCE(MAX(history_id), 1) FROM hrmss.request_status_history), true);


COMMIT;

