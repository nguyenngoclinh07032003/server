-- Bảo hành điện tử (22/11/2026) — CHẠY TRÊN DB hrmss CỦA VPS TRƯỚC KHI DEPLOY CODE MỚI.
-- Code mới đọc cột service.warranty_days; deploy trước khi có cột -> mọi API dịch vụ / đặt đơn lỗi 500.
-- Giống PHẦN 29 trong database/schema.sql. Chỉ thêm cột + ràng buộc; chạy lại an toàn.
-- NULL = dịch vụ không có bảo hành (vệ sinh, bơm ga...). Sau khi chạy, mọi dịch vụ đều NULL:
-- admin phải nhập số ngày bảo hành cho các dịch vụ sửa chữa trên trang Quản lý dịch vụ (hoặc UPDATE ở bước 3).

-- BƯỚC 1 — THÊM CỘT
BEGIN;
ALTER TABLE hrmss.service ADD COLUMN IF NOT EXISTS warranty_days INTEGER;
ALTER TABLE hrmss.service DROP CONSTRAINT IF EXISTS chk_service_warranty_days;
ALTER TABLE hrmss.service ADD CONSTRAINT chk_service_warranty_days CHECK (warranty_days IS NULL OR (warranty_days BETWEEN 1 AND 3650));
COMMIT;

-- BƯỚC 2 — KIỂM TRA: phải có 1 dòng warranty_days | integer
SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema = 'hrmss' AND table_name = 'service' AND column_name = 'warranty_days';

-- BƯỚC 3 (tùy chọn) — đặt số ngày bảo hành theo danh sách dịch vụ hiện có. Xem danh sách trước:
-- SELECT s.service_id, c.category_name, s.service_name, s.warranty_days
-- FROM hrmss.service s JOIN hrmss.service_category c ON c.category_id = s.category_id ORDER BY c.category_name, s.service_name;
-- Rồi đặt, ví dụ: UPDATE hrmss.service SET warranty_days = 90 WHERE service_id IN (/* các dịch vụ sửa chữa */);
