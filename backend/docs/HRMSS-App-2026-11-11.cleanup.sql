-- Dọn dữ liệu do HRMSS-App-2026-11-11.insomnia.json tạo.
-- psql: sửa run_id bên dưới rồi chạy bằng psql -v ON_ERROR_STOP=1 -f ...
-- DBeaver: bỏ qua dòng \set và thay mọi :'run_id' bằng literal, ví dụ 'T1762850000000'.
-- Chạy trong đúng database hrmss. Phần xem trước không xóa dữ liệu.
\set run_id 'T1762850000000'

DROP TABLE IF EXISTS pg_temp.hrmss_app_cleanup_requests;
DROP TABLE IF EXISTS pg_temp.hrmss_app_cleanup_visits;
CREATE TEMP TABLE hrmss_app_cleanup_requests ON COMMIT PRESERVE ROWS AS
SELECT request_id
FROM hrmss.service_request
WHERE problem_description LIKE '[TEST ' || :'run_id' || ']%';
CREATE TEMP TABLE hrmss_app_cleanup_visits ON COMMIT PRESERVE ROWS AS
SELECT visit_id FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);

-- BƯỚC 1: xem các đơn được nhận diện.
SELECT sr.request_id, sr.request_code, sr.request_status
FROM hrmss.service_request sr
JOIN hrmss_app_cleanup_requests t USING (request_id)
ORDER BY sr.request_id;

-- BƯỚC 1: số dòng dự kiến theo bảng; chỉ tính những dòng phụ thuộc các đơn đã nhận diện.
SELECT 'service_request' AS table_name, count(*) AS rows_to_delete FROM hrmss.service_request WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'service_request_service', count(*) FROM hrmss.service_request_service WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'request_status_history', count(*) FROM hrmss.request_status_history WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'repair_visit', count(*) FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'technician_assignment', count(*) FROM hrmss.technician_assignment a JOIN hrmss.repair_visit v USING (visit_id) WHERE v.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'schedule_change_history', count(*) FROM hrmss.schedule_change_history h JOIN hrmss.repair_visit v USING (visit_id) WHERE v.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'diagnosis', count(*) FROM hrmss.diagnosis d JOIN hrmss.repair_visit v USING (visit_id) WHERE v.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'material_usage', count(*) FROM hrmss.material_usage m JOIN hrmss.repair_visit v USING (visit_id) WHERE v.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'repair_result_review', count(*) FROM hrmss.repair_result_review r JOIN hrmss.repair_visit v USING (visit_id) WHERE v.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'repair_progress_update', count(*) FROM hrmss.repair_progress_update p JOIN hrmss.repair_visit v USING (visit_id) WHERE v.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'request_procedure_step', count(*) FROM hrmss.request_procedure_step WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'attachment', count(*) FROM hrmss.attachment a WHERE a.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests) OR a.visit_id IN (SELECT visit_id FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)) OR a.diagnosis_id IN (SELECT d.diagnosis_id FROM hrmss.diagnosis d JOIN hrmss.repair_visit v USING (visit_id) WHERE v.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)) OR a.acceptance_id IN (SELECT acceptance_id FROM hrmss.acceptance_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)) OR a.invoice_id IN (SELECT invoice_id FROM hrmss.invoice_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests))
UNION ALL SELECT 'notification', count(*) FROM hrmss.notification WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'open_request_decline', count(*) FROM hrmss.open_request_decline WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'quotation_item', count(*) FROM hrmss.quotation_item qi JOIN hrmss.quotation q USING (quotation_id) WHERE q.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'quotation', count(*) FROM hrmss.quotation WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'online_payment_transaction', count(*) FROM hrmss.online_payment_transaction WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'collection_handover_item', count(*) FROM hrmss.collection_handover_item hi JOIN hrmss.payment p USING (payment_id) WHERE p.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'payment', count(*) FROM hrmss.payment WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'acceptance_record', count(*) FROM hrmss.acceptance_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'invoice_record', count(*) FROM hrmss.invoice_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'receivable_follow_up', count(*) FROM hrmss.receivable_follow_up WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'customer_review', count(*) FROM hrmss.customer_review WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'loyalty_point_transaction', count(*) FROM hrmss.loyalty_point_transaction WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'customer_voucher_source', count(*) FROM hrmss.customer_voucher WHERE source_request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'customer_voucher_used_request', count(*) FROM hrmss.customer_voucher WHERE used_request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'service_address', count(*) FROM hrmss.service_address WHERE address_text LIKE '%[TEST ' || :'run_id' || ']%'
ORDER BY table_name;

-- BƯỚC 2: dọn theo thứ tự khóa ngoại. Ảnh bị xóa khỏi DB; storage UPLOAD_DIR/Cloudinary không tự xóa.
BEGIN;

DELETE FROM hrmss.notification WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
-- Không DELETE trực tiếp loyalty_point_transaction / repair_progress_update: hai bảng nhật ký có trigger
-- trg_append_only (schema PHẦN 9) chặn xóa thẳng. Sổ điểm tự SET NULL request_id khi xóa đơn (giữ để đối soát);
-- tiến độ tự xóa theo ON DELETE CASCADE khi xóa repair_visit bên dưới.
DELETE FROM hrmss.customer_voucher WHERE source_request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
UPDATE hrmss.customer_voucher SET used_request_id = NULL WHERE used_request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);

DELETE FROM hrmss.open_request_decline WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.attachment
WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
   OR visit_id IN (SELECT visit_id FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests))
   OR diagnosis_id IN (SELECT d.diagnosis_id FROM hrmss.diagnosis d JOIN hrmss.repair_visit v USING (visit_id) WHERE v.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests))
   OR acceptance_id IN (SELECT acceptance_id FROM hrmss.acceptance_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests))
   OR invoice_id IN (SELECT invoice_id FROM hrmss.invoice_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests));

DELETE FROM hrmss.request_procedure_step WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.schedule_change_history WHERE visit_id IN (SELECT visit_id FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests));
DELETE FROM hrmss.repair_result_review WHERE visit_id IN (SELECT visit_id FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests));
DELETE FROM hrmss.material_usage WHERE visit_id IN (SELECT visit_id FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests));
DELETE FROM hrmss.diagnosis WHERE visit_id IN (SELECT visit_id FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests));
DELETE FROM hrmss.technician_assignment WHERE visit_id IN (SELECT visit_id FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests));
DELETE FROM hrmss.repair_visit WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);

DELETE FROM hrmss.quotation_item WHERE quotation_id IN (SELECT quotation_id FROM hrmss.quotation WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests));
DELETE FROM hrmss.quotation WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.collection_handover_item WHERE payment_id IN (SELECT payment_id FROM hrmss.payment WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests));
DELETE FROM hrmss.online_payment_transaction WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.payment WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.acceptance_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.invoice_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.receivable_follow_up WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.customer_review WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.request_status_history WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.service_request_service WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.service_request WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests);
DELETE FROM hrmss.service_address WHERE address_text LIKE '%[TEST ' || :'run_id' || ']%';

COMMIT;

-- BƯỚC 3: phải là 0; nếu còn dòng thì giữ run_id và điều tra trước khi chạy lại.
SELECT 'service_request' AS table_name, count(*) AS remaining FROM hrmss.service_request WHERE problem_description LIKE '[TEST ' || :'run_id' || ']%'
UNION ALL SELECT 'service_request_service', count(*) FROM hrmss.service_request_service WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'request_status_history', count(*) FROM hrmss.request_status_history WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'repair_visit', count(*) FROM hrmss.repair_visit WHERE visit_id IN (SELECT visit_id FROM hrmss_app_cleanup_visits)
UNION ALL SELECT 'technician_assignment', count(*) FROM hrmss.technician_assignment WHERE visit_id IN (SELECT visit_id FROM hrmss_app_cleanup_visits)
UNION ALL SELECT 'schedule_change_history', count(*) FROM hrmss.schedule_change_history WHERE visit_id IN (SELECT visit_id FROM hrmss_app_cleanup_visits)
UNION ALL SELECT 'diagnosis', count(*) FROM hrmss.diagnosis WHERE visit_id IN (SELECT visit_id FROM hrmss_app_cleanup_visits)
UNION ALL SELECT 'material_usage', count(*) FROM hrmss.material_usage WHERE visit_id IN (SELECT visit_id FROM hrmss_app_cleanup_visits)
UNION ALL SELECT 'repair_result_review', count(*) FROM hrmss.repair_result_review WHERE visit_id IN (SELECT visit_id FROM hrmss_app_cleanup_visits)
UNION ALL SELECT 'repair_progress_update', count(*) FROM hrmss.repair_progress_update WHERE visit_id IN (SELECT visit_id FROM hrmss_app_cleanup_visits)
UNION ALL SELECT 'request_procedure_step', count(*) FROM hrmss.request_procedure_step WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'attachment', count(*) FROM hrmss.attachment a WHERE a.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests) OR a.visit_id IN (SELECT visit_id FROM hrmss_app_cleanup_visits)
UNION ALL SELECT 'notification', count(*) FROM hrmss.notification WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'open_request_decline', count(*) FROM hrmss.open_request_decline WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'quotation_item', count(*) FROM hrmss.quotation_item qi JOIN hrmss.quotation q USING (quotation_id) WHERE q.request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'quotation', count(*) FROM hrmss.quotation WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'online_payment_transaction', count(*) FROM hrmss.online_payment_transaction WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'payment', count(*) FROM hrmss.payment WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'acceptance_record', count(*) FROM hrmss.acceptance_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'invoice_record', count(*) FROM hrmss.invoice_record WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'receivable_follow_up', count(*) FROM hrmss.receivable_follow_up WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'customer_review', count(*) FROM hrmss.customer_review WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'loyalty_point_transaction', count(*) FROM hrmss.loyalty_point_transaction WHERE request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'customer_voucher_source', count(*) FROM hrmss.customer_voucher WHERE source_request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'customer_voucher_used_request', count(*) FROM hrmss.customer_voucher WHERE used_request_id IN (SELECT request_id FROM hrmss_app_cleanup_requests)
UNION ALL SELECT 'service_address', count(*) FROM hrmss.service_address WHERE address_text LIKE '%[TEST ' || :'run_id' || ']%'
ORDER BY table_name;

DROP TABLE hrmss_app_cleanup_requests;
DROP TABLE hrmss_app_cleanup_visits;
