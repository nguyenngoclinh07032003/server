-- Thêm cột type_icon cho danh mục dịch vụ: lưu TÊN icon trong thư viện icon của FE (ví dụ "air-vent"),
-- không lưu ảnh/URL. Cho phép NULL (FE dùng icon mặc định). Định dạng tên được kiểm tra ở tầng API.
-- Chạy lại nhiều lần không lỗi (IF NOT EXISTS).
BEGIN;

ALTER TABLE hrmss.service_category ADD COLUMN IF NOT EXISTS type_icon character varying(50);

COMMIT;
