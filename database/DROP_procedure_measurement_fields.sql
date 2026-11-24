-- Gỡ hoàn toàn tính năng ghi chỉ số đo khỏi checklist thi công.
-- Chạy sau khi deploy BE mới; dữ liệu số đo đang lưu sẽ bị xóa cùng các cột.
BEGIN;

ALTER TABLE hrmss.service_procedure_step
  DROP COLUMN IF EXISTS measures;

ALTER TABLE hrmss.request_procedure_step
  DROP COLUMN IF EXISTS measures,
  DROP COLUMN IF EXISTS measurements;

COMMIT;
