-- Tối ưu theo appmobile mới nhất (48 -> 43 bảng): bỏ 5 bảng app không dùng.
--   request_message           : app đã bỏ chat khách - thợ (appmobile/src/components/order/OrderLive.js: ChatCard = () => null).
--   customer_favorite_service : app không có màn hình "yêu thích".
--   user_device_token         : app chưa có push notification (không cài expo-notifications).
--   loyalty_tier              : 4 hạng cố định -> hằng số backend/src/shared/constants/loyalty.js (khớp TIERS của app).
--   commission_policy         : 70% công / 15% hoa hồng vật tư -> hằng số cùng file trên (khớp techIncomeBreakdown của app).
-- service_request.customer_tier_code vẫn giữ (chụp hạng lúc đặt đơn); thay khóa ngoại bằng CHECK danh sách mã hạng.
--
-- CẢNH BÁO: lệnh xóa bảng không hoàn tác được. Backup trước khi chạy trên VPS:
--   docker exec hrmss-postgres pg_dump -U postgres -d hrmss -n hrmss > hrmss_backup_truoc_20261114.sql
-- Không dùng CASCADE: nếu còn đối tượng nào phụ thuộc ngoài dự kiến, lệnh sẽ báo lỗi và rollback toàn bộ.
-- Chạy lại nhiều lần không lỗi (IF EXISTS / IF NOT EXISTS).
BEGIN;

ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS fk_request_tier;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_request_customer_tier_code'
                   AND conrelid = 'hrmss.service_request'::regclass) THEN
    ALTER TABLE hrmss.service_request ADD CONSTRAINT chk_request_customer_tier_code
      CHECK (customer_tier_code IS NULL OR customer_tier_code IN ('member', 'silver', 'gold', 'diamond'));
  END IF;
END $$;

DROP TABLE IF EXISTS hrmss.request_message;
DROP TABLE IF EXISTS hrmss.customer_favorite_service;
DROP TABLE IF EXISTS hrmss.user_device_token;
DROP TABLE IF EXISTS hrmss.commission_policy;
DROP TABLE IF EXISTS hrmss.loyalty_tier;

COMMIT;
