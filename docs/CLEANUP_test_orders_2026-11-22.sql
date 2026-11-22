-- ==============================================================================
-- Dọn sạch đơn test (22/11/2026) — chạy tay trong DBeaver (Alt+X, chạy cả script).
-- Phạm vi: mọi đơn của customer_id = 2 (26 đơn REQ-… / BH-… đang có trên VPS).
-- Muốn đổi phạm vi: sửa câu SELECT tạo bảng _del ở BƯỚC 1.
--
-- Xóa dây chuyền (ON DELETE CASCADE) khi xóa service_request:
--   service_request_service, request_status_history, request_procedure_step, repair_visit
--   (→ technician_assignment, schedule_change_history, diagnosis, material_usage,
--      repair_result_review, repair_progress_update), quotation (→ quotation_item),
--   acceptance_record, invoice_record, attachment, payment (→ collection_handover_item),
--   online_payment_transaction, receivable_follow_up, customer_review, open_request_decline.
-- Tự SET NULL nên script xử lý riêng: notification, customer_voucher, loyalty_point_transaction.
-- Không dọn được bằng SQL: ảnh trên Cloudinary / thư mục upload, nhật ký thao tác (Redis).
-- ==============================================================================

-- BƯỚC 0 — XEM TRƯỚC (chạy riêng đoạn này để biết sẽ xóa bao nhiêu)
WITH d AS (SELECT request_id FROM hrmss.service_request WHERE customer_id = 2)
SELECT 'service_request' AS bang, count(*) FROM d
UNION ALL SELECT 'repair_visit', count(*) FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'quotation', count(*) FROM hrmss.quotation WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'payment', count(*) FROM hrmss.payment WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'online_payment_transaction', count(*) FROM hrmss.online_payment_transaction WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'acceptance_record', count(*) FROM hrmss.acceptance_record WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'invoice_record', count(*) FROM hrmss.invoice_record WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'attachment', count(*) FROM hrmss.attachment WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'receivable_follow_up', count(*) FROM hrmss.receivable_follow_up WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'customer_review', count(*) FROM hrmss.customer_review WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'notification', count(*) FROM hrmss.notification WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'loyalty_point_transaction', count(*) FROM hrmss.loyalty_point_transaction WHERE request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'customer_voucher (dùng cho đơn)', count(*) FROM hrmss.customer_voucher WHERE used_request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'customer_voucher (phát từ đơn)', count(*) FROM hrmss.customer_voucher WHERE source_request_id IN (SELECT request_id FROM d)
UNION ALL SELECT 'collection_handover_item', count(*) FROM hrmss.collection_handover_item
  WHERE payment_id IN (SELECT payment_id FROM hrmss.payment WHERE request_id IN (SELECT request_id FROM d));


-- ==============================================================================
BEGIN;

-- BƯỚC 1 — danh sách đơn cần xóa
CREATE TEMP TABLE _del ON COMMIT DROP AS
  SELECT request_id, customer_id FROM hrmss.service_request WHERE customer_id = 2;

-- BƯỚC 2 — thông báo gắn với đơn (FK chỉ SET NULL, xóa để app không còn thông báo mồ côi)
DELETE FROM hrmss.notification WHERE request_id IN (SELECT request_id FROM _del);

-- BƯỚC 3 — voucher
-- 3a. Voucher khách đã dùng cho các đơn này: trả lại ví (AVAILABLE).
UPDATE hrmss.customer_voucher
   SET voucher_status = 'AVAILABLE', used_at = NULL, used_request_id = NULL
 WHERE used_request_id IN (SELECT request_id FROM _del) AND voucher_status = 'USED';
-- 3b. Voucher bồi thường phát ra từ các đơn này (đến muộn / đổi thợ): xóa.
DELETE FROM hrmss.customer_voucher WHERE source_request_id IN (SELECT request_id FROM _del);

-- BƯỚC 4 — điểm cộng từ các đơn này (ORDER_COMPLETED / REVIEW).
-- Bảng sổ điểm có trigger trg_append_only chặn DELETE trực tiếp: tắt tạm trong transaction này
-- (DDL trong PostgreSQL có transaction; ROLLBACK cũng khôi phục trigger). Cần quyền chủ bảng.
ALTER TABLE hrmss.loyalty_point_transaction DISABLE TRIGGER trg_append_only;
DELETE FROM hrmss.loyalty_point_transaction WHERE request_id IN (SELECT request_id FROM _del);
ALTER TABLE hrmss.loyalty_point_transaction ENABLE TRIGGER trg_append_only;

-- BƯỚC 5 — đợt nộp tiền mặt chỉ gồm khoản của các đơn này: xóa cả đợt (item tự xóa theo).
DELETE FROM hrmss.collection_handover h
 WHERE EXISTS (SELECT 1 FROM hrmss.collection_handover_item i
                 JOIN hrmss.payment p ON p.payment_id = i.payment_id
                WHERE i.handover_id = h.handover_id AND p.request_id IN (SELECT request_id FROM _del))
   AND NOT EXISTS (SELECT 1 FROM hrmss.collection_handover_item i
                     JOIN hrmss.payment p ON p.payment_id = i.payment_id
                    WHERE i.handover_id = h.handover_id AND p.request_id NOT IN (SELECT request_id FROM _del));

-- BƯỚC 6 — xóa đơn; các bảng con xóa dây chuyền. Đơn gốc và đơn BH-/KP- con nằm cùng một câu
-- nên ràng buộc original_request_id (không CASCADE) không chặn.
DELETE FROM hrmss.service_request WHERE request_id IN (SELECT request_id FROM _del);

-- BƯỚC 7 — tính lại số dư điểm từ sổ điểm còn lại (trigger chỉ cộng khi INSERT, không trừ khi xóa).
-- Điểm đã đổi voucher (REDEEM) mà nguồn điểm vừa bị xóa thì số dư về 0, không âm.
UPDATE hrmss.customer c
   SET points = GREATEST(0, COALESCE(s.total, 0)),
       lifetime_points = GREATEST(GREATEST(0, COALESCE(s.total, 0)), COALESCE(s.earned, 0))
  FROM (SELECT DISTINCT customer_id FROM _del) x
  LEFT JOIN (SELECT customer_id, SUM(points_delta) AS total, SUM(GREATEST(points_delta, 0)) AS earned
               FROM hrmss.loyalty_point_transaction GROUP BY customer_id) s ON s.customer_id = x.customer_id
 WHERE c.customer_id = x.customer_id;

-- BƯỚC 8 — kiểm tra: phải ra 0 đơn; xem lại điểm của khách.
SELECT count(*) AS don_con_lai FROM hrmss.service_request WHERE customer_id = 2;
SELECT customer_id, points, lifetime_points FROM hrmss.customer WHERE customer_id = 2;

-- Kết quả đúng thì chạy COMMIT; sai thì ROLLBACK (mọi thứ, kể cả trigger, về như cũ).
-- COMMIT;
-- ROLLBACK;
