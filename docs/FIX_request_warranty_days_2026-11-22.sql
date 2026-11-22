-- Đồng bộ số ngày bảo hành của các ĐƠN ĐANG CHẠY DỞ với luật mới (22/11/2026).
-- Đơn đặt trước bản bảo hành điện tử chụp số ngày theo HẠNG (60/75/90/120), kể cả đơn chỉ có vệ sinh / gas.
-- Luật mới: số ngày = lớn nhất trong các dịch vụ của đơn có bảo hành (service.warranty_days); không có -> NULL (không bảo hành).
-- Chạy trên DB hrmss của VPS SAU KHI đã đặt service.warranty_days cho các dịch vụ.
--
-- Chỉ chạm đơn: STANDARD, CHƯA bắt đầu bảo hành (warranty_start_date IS NULL), chưa hủy, và số ngày đang khác luật mới.
-- Đơn đã có ngày bảo hành (đã bắt đầu) GIỮ NGUYÊN. Không đổi trạng thái, tiền, thanh toán; không gửi thông báo.
-- Chạy lại an toàn (lần sau không còn dòng nào khác luật).

-- BƯỚC 1 — XEM TRƯỚC (chỉ đọc). Export kết quả (request_id + old_days) để hoàn tác nếu cần.
WITH target AS (
  SELECT r.request_id, r.request_code, r.request_status, r.warranty_days AS old_days,
         (SELECT MAX(s.warranty_days)
            FROM hrmss.service_request_service rs
            JOIN hrmss.service s ON s.service_id = rs.service_id
           WHERE rs.request_id = r.request_id) AS new_days,
         (SELECT string_agg(rs.service_name_snapshot, ', ' ORDER BY rs.request_service_id)
            FROM hrmss.service_request_service rs WHERE rs.request_id = r.request_id) AS services
  FROM hrmss.service_request r
  WHERE r.request_type = 'STANDARD'
    AND r.warranty_start_date IS NULL
    AND r.request_status NOT IN ('CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF')
)
SELECT * FROM target
WHERE old_days IS DISTINCT FROM new_days
ORDER BY request_id;

-- BƯỚC 2 — GHI. Số dòng UPDATE phải bằng số dòng ở bước 1.
BEGIN;

UPDATE hrmss.service_request r
SET warranty_days = (
      SELECT MAX(s.warranty_days)
        FROM hrmss.service_request_service rs
        JOIN hrmss.service s ON s.service_id = rs.service_id
       WHERE rs.request_id = r.request_id),
    updated_at = (statement_timestamp() AT TIME ZONE 'UTC')
WHERE r.request_type = 'STANDARD'
  AND r.warranty_start_date IS NULL
  AND r.request_status NOT IN ('CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF')
  AND r.warranty_days IS DISTINCT FROM (
      SELECT MAX(s.warranty_days)
        FROM hrmss.service_request_service rs
        JOIN hrmss.service s ON s.service_id = rs.service_id
       WHERE rs.request_id = r.request_id);

-- Kiểm tra: phải trả 0 dòng.
SELECT r.request_id FROM hrmss.service_request r
WHERE r.request_type = 'STANDARD' AND r.warranty_start_date IS NULL
  AND r.request_status NOT IN ('CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF')
  AND r.warranty_days IS DISTINCT FROM (
      SELECT MAX(s.warranty_days) FROM hrmss.service_request_service rs
      JOIN hrmss.service s ON s.service_id = rs.service_id WHERE rs.request_id = r.request_id);

COMMIT;
-- Sai thì chạy ROLLBACK; thay cho COMMIT.

-- HOÀN TÁC (sau khi đã COMMIT): dùng danh sách request_id + old_days đã export ở bước 1, ví dụ:
-- UPDATE hrmss.service_request SET warranty_days = 60 WHERE request_id IN (/* các đơn old_days = 60 */);
