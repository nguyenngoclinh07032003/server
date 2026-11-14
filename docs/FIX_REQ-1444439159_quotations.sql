-- Sửa dữ liệu đơn REQ-1444439159: 2 báo giá phát sinh chứa lại dịch vụ khách đã đặt -> khách bị tính 2 lần
-- (hoá đơn 643.500 thay vì 313.500). Chạy trên DB hrmss của VPS, ví dụ:
--   docker compose exec -T postgres psql -U <user> -d hrmss -v ON_ERROR_STOP=1 -f FIX_REQ-1444439159_quotations.sql
--
-- Cách sửa: chuyển cả 2 báo giá sang REVISION_REQUESTED.
--   * Không tính vào hoá đơn (hoá đơn chỉ cộng báo giá APPROVED) -> tiền về 313.500.
--   * KHÔNG dùng REJECTED: báo giá phát sinh bị REJECTED sẽ làm đơn bị thu phí kiểm tra nếu sau này đơn bị huỷ.
--   * Không còn báo giá SENT -> thợ gửi lại báo giá chỉ gồm phần phát sinh, khách duyệt như bình thường.
-- Không đổi trạng thái đơn (vẫn DIAGNOSED_PENDING_QUOTATION, chờ báo giá mới).
-- Script tự dừng và rollback nếu dữ liệu không đúng như lúc kiểm tra (đã bị ai sửa trước).

\echo '=== TRUOC KHI SUA ==='
SELECT r.request_code, r.request_status, r.estimated_total,
       q.quotation_code, q.quotation_type, q.quotation_status, q.customer_decision, q.total_amount
FROM hrmss.service_request r
JOIN hrmss.quotation q ON q.request_id = r.request_id
WHERE r.request_code = 'REQ-1444439159'
ORDER BY q.quotation_id;

BEGIN;

DO $$
DECLARE
  n INT;
BEGIN
  UPDATE hrmss.quotation q
     SET quotation_status = 'REVISION_REQUESTED',
         customer_decision = NULL,
         rejection_reason = 'Điều chỉnh dữ liệu 15/11/2026: báo giá phát sinh chứa lại dịch vụ khách đã đặt (tính tiền 2 lần). Thợ gửi lại báo giá chỉ gồm phần phát sinh.'
    FROM hrmss.service_request r
   WHERE q.request_id = r.request_id
     AND r.request_code = 'REQ-1444439159'
     AND r.request_status = 'DIAGNOSED_PENDING_QUOTATION'
     AND q.quotation_type = 'SUPPLEMENTAL'
     AND (   (q.quotation_code = 'QT-566936309' AND q.quotation_status = 'APPROVED' AND q.total_amount = 330000)
          OR (q.quotation_code = 'QT-170021592' AND q.quotation_status = 'SENT'     AND q.total_amount = 1330000));
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 2 THEN
    RAISE EXCEPTION 'Expected to update 2 quotations, updated % - data changed, nothing applied', n;
  END IF;
END $$;

\echo '=== SAU KHI SUA (trong transaction) ==='
SELECT q.quotation_code, q.quotation_status, q.customer_decision, q.total_amount
FROM hrmss.quotation q
JOIN hrmss.service_request r ON r.request_id = q.request_id
WHERE r.request_code = 'REQ-1444439159'
ORDER BY q.quotation_id;

-- Còn báo giá APPROVED nào cộng vào hoá đơn không (phải ra 0 dòng).
SELECT q.quotation_code
FROM hrmss.quotation q
JOIN hrmss.service_request r ON r.request_id = q.request_id
WHERE r.request_code = 'REQ-1444439159' AND q.quotation_status = 'APPROVED';

COMMIT;

-- Kiểm tra lại bằng API: GET /customer/requests/<id>/bill hoặc GET /technician/jobs/<assignment_id>/bill
-- -> booked_amount = 313500, supplemental_total = 0, amount_due = 313500.
