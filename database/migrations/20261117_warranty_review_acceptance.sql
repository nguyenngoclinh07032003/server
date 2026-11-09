-- Theo app mobile mới (appmobile 1b7ae52): văn phòng thẩm định bảo hành (WF4) và thợ báo "ngoài bảo hành".
--   WARRANTY_PENDING : khách vừa gửi yêu cầu bảo hành, văn phòng đang thẩm định (chưa mở cho thợ).
--   OUT_OF_WARRANTY  : thợ xác định hỏng do ngoại lực/người dùng -> chờ thợ lập báo giá có phí.
-- Tên trạng thái khớp appmobile/src/services/syncService.js (mapBackendStatusToAppStatus).
-- Nghiệm thu (WF2) dùng trạng thái sẵn có PENDING_REVIEW -> COMPLETED, ghi kết quả vào repair_result_review.
-- Chạy lại nhiều lần không lỗi; chỉ thêm, không xóa dữ liệu.
BEGIN;

-- 1. Danh sách trạng thái đơn: CHECK cũ không có tên (tự sinh) -> tìm theo cột rồi thay bằng ràng buộc có tên.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'hrmss.service_request'::regclass AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%request_status%'
      AND pg_get_constraintdef(con.oid) LIKE '%RECEIVED%'
  LOOP
    EXECUTE format('ALTER TABLE hrmss.service_request DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE hrmss.service_request ADD CONSTRAINT chk_request_status CHECK (request_status IN (
  'RECEIVED', 'ASSIGNED', 'IN_PROGRESS',
  'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR',
  'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE',
  'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE',
  'COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF',
  'WARRANTY_PENDING', 'OUT_OF_WARRANTY'
));

-- 2. Đơn bảo hành bị xác định ngoài bảo hành: giữ request_type WARRANTY (vẫn trỏ đơn gốc) nhưng tính tiền như đơn thường.
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS out_of_warranty_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS out_of_warranty_reason TEXT;
ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS chk_request_out_of_warranty;
ALTER TABLE hrmss.service_request ADD CONSTRAINT chk_request_out_of_warranty CHECK (
  (out_of_warranty_at IS NULL AND out_of_warranty_reason IS NULL)
  OR (request_type = 'WARRANTY' AND out_of_warranty_at IS NOT NULL AND length(btrim(out_of_warranty_reason)) > 0)
);

COMMIT;
