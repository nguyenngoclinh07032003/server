-- Gán hạn trả bù cho các đơn đang còn nợ từ trước khi có module công nợ (22/11/2026).
-- Quy tắc giống billing (receivables.policy.js): hạn = ngày Việt Nam đơn bắt đầu chờ thanh toán + 7 ngày.
-- Ngày bắt đầu = lần đầu đơn chuyển sang PENDING_PAYMENT / PARTIALLY_PAID_RECEIVABLE / PENDING_REVIEW
-- trong request_status_history; không có lịch sử thì lấy updated_at của đơn.
-- Chỉ chạm đơn đang ở 3 trạng thái trên và chưa có hạn (payment_due_date IS NULL) -> chạy lại nhiều lần vẫn an toàn.
-- Không đổi trạng thái, tiền, thanh toán; không gửi thông báo.

-- BƯỚC 1 — XEM TRƯỚC (chỉ đọc). Lưu lại danh sách request_id này để hoàn tác nếu cần.
WITH started AS (
  SELECT h.request_id, MIN(h.changed_at) AS started_at
  FROM hrmss.request_status_history h
  WHERE h.new_status IN ('PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW')
  GROUP BY h.request_id
)
SELECT r.request_id, r.request_code, r.request_status,
       (COALESCE(s.started_at, r.updated_at) + INTERVAL '7 hours')::date AS started_vn,
       ((COALESCE(s.started_at, r.updated_at) + INTERVAL '7 hours')::date + 7) AS new_due_date,
       ((COALESCE(s.started_at, r.updated_at) + INTERVAL '7 hours')::date + 7)
         < (statement_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS will_be_overdue
FROM hrmss.service_request r
LEFT JOIN started s ON s.request_id = r.request_id
WHERE r.request_status IN ('PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW')
  AND r.payment_due_date IS NULL
ORDER BY r.request_id;

-- BƯỚC 2 — GHI. Số dòng UPDATE phải bằng số dòng ở bước 1.
BEGIN;

UPDATE hrmss.service_request r
SET payment_due_date = (COALESCE(
      (SELECT MIN(h.changed_at) FROM hrmss.request_status_history h
       WHERE h.request_id = r.request_id
         AND h.new_status IN ('PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW')),
      r.updated_at) + INTERVAL '7 hours')::date + 7
WHERE r.request_status IN ('PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW')
  AND r.payment_due_date IS NULL;

-- Kiểm tra: phải trả 0 dòng.
SELECT request_id FROM hrmss.service_request
WHERE request_status IN ('PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 'PENDING_REVIEW')
  AND payment_due_date IS NULL;

COMMIT;
-- Sai thì chạy ROLLBACK; thay cho COMMIT.

-- HOÀN TÁC (sau khi đã COMMIT): điền danh sách request_id đã lưu ở bước 1.
-- UPDATE hrmss.service_request SET payment_due_date = NULL WHERE request_id IN (/* ... */);
