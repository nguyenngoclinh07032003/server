-- Theo appmobile mới nhất (43 -> 40 bảng): bỏ uy tín thợ và thiết bị của khách.
--   technician_reputation       : app bỏ điểm uy tín, khóa nhận việc và nút trực tuyến (commit b7c6060, bc43401).
--                                 Mức hài lòng của thợ tính từ customer_review (số sao).
--   technician_reputation_event : trễ giờ đã lưu ở service_request.late_minutes / late_tier,
--                                 trả việc đã lưu ở technician_assignment.end_reason / ended_at.
--   customer_device             : app không còn màn quản lý thiết bị.
-- Cột đi kèm:
--   technician_assignment.customer_qr_verified_at : app bỏ bước quét QR khách (commit f032e75).
--   service_request.device_id (+ fk_request_device) : trỏ tới customer_device.
--   user_location_state.is_online / online_changed_at : app bỏ nút bật/tắt trực tuyến.
--
-- CẢNH BÁO: lệnh xóa bảng / cột không hoàn tác được. Backup trước khi chạy trên VPS:
--   docker exec hrmss-postgres pg_dump -U postgres -d hrmss -n hrmss > hrmss_backup_truoc_20261115.sql
-- Không dùng CASCADE: nếu còn đối tượng nào phụ thuộc ngoài dự kiến, lệnh sẽ báo lỗi và rollback toàn bộ.
-- Chạy lại nhiều lần không lỗi (IF EXISTS).
BEGIN;

ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS fk_request_device;
ALTER TABLE hrmss.service_request DROP COLUMN IF EXISTS device_id;
ALTER TABLE hrmss.technician_assignment DROP COLUMN IF EXISTS customer_qr_verified_at;
ALTER TABLE hrmss.user_location_state DROP COLUMN IF EXISTS is_online;
ALTER TABLE hrmss.user_location_state DROP COLUMN IF EXISTS online_changed_at;

DROP TABLE IF EXISTS hrmss.technician_reputation_event;
DROP TABLE IF EXISTS hrmss.technician_reputation;
DROP TABLE IF EXISTS hrmss.customer_device;
DROP FUNCTION IF EXISTS hrmss.trg_apply_reputation_event();

COMMIT;
