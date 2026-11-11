-- Chạy CHỈ trên database hrmss_test_<hex> đã dựng từ database/schema.sql + database/seed.sql.
-- Tạo bộ dữ liệu giả lập có nhãn, chạy cleanup.sql, rồi xác nhận nhãn đã hết và đối chứng còn nguyên.
\set ON_ERROR_STOP on
\set run_id 'T1762850000000'

DO $$
DECLARE
  v_customer_user BIGINT;
  v_technician BIGINT;
  v_customer BIGINT;
  v_service BIGINT;
  v_address BIGINT;
  v_request_a BIGINT;
  v_request_b BIGINT;
  v_request_c BIGINT;
  v_request_control BIGINT;
  v_request_service BIGINT;
  v_visit BIGINT;
  v_assignment BIGINT;
  v_step BIGINT;
  v_quotation BIGINT;
BEGIN
  SELECT role_id INTO STRICT v_customer_user FROM hrmss.role WHERE role_code = 'CUSTOMER';
  SELECT role_id INTO STRICT v_technician FROM hrmss.role WHERE role_code = 'TECHNICIAN';
  SELECT service_id INTO STRICT v_service FROM hrmss.service WHERE service_id = 80;

  INSERT INTO hrmss.user_account (role_id, username, email, password_hash)
  VALUES (v_customer_user, 'cleanup_verify_customer', 'cleanup-verify-customer@example.invalid', 'not-a-real-password-hash')
  RETURNING user_id INTO v_customer_user;
  INSERT INTO hrmss.user_information (user_id, full_name, phone)
  VALUES (v_customer_user, 'Cleanup Verify Customer', '0900000001');
  INSERT INTO hrmss.customer (user_id, customer_name, phone, email)
  VALUES (v_customer_user, 'Cleanup Verify Customer', '0900000001', 'cleanup-verify-customer@example.invalid')
  RETURNING customer_id INTO v_customer;

  INSERT INTO hrmss.user_account (role_id, username, email, password_hash)
  VALUES (v_technician, 'cleanup_verify_technician', 'cleanup-verify-technician@example.invalid', 'not-a-real-password-hash')
  RETURNING user_id INTO v_technician;
  INSERT INTO hrmss.user_information (user_id, full_name, phone)
  VALUES (v_technician, 'Cleanup Verify Technician', '0900000002');

  INSERT INTO hrmss.service_address (customer_id, address_text, contact_name, contact_phone, latitude, longitude)
  VALUES (v_customer, '12 Test Street [TEST T1762850000000]', 'Cleanup Verify Customer', '0900000001', 21.0285, 105.8542)
  RETURNING address_id INTO v_address;

  INSERT INTO hrmss.service_request (request_code, customer_id, created_by, problem_description,
      service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status, preferred_time)
  VALUES ('CLEANUP-T1762850000000-A',v_customer,v_customer_user,'[TEST T1762850000000] Fixture A','Test address [TEST T1762850000000]','Cleanup Verify Customer','0900000001','IN_PROGRESS',now())
  RETURNING request_id INTO v_request_a;
  INSERT INTO hrmss.service_request (request_code, customer_id, created_by, problem_description,
      service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status)
  VALUES ('CLEANUP-T1762850000000-B',v_customer,v_customer_user,'[TEST T1762850000000] Fixture B','Test address [TEST T1762850000000]','Cleanup Verify Customer','0900000001','CANCELLED_BY_CUSTOMER')
  RETURNING request_id INTO v_request_b;
  INSERT INTO hrmss.service_request (request_code, customer_id, created_by, problem_description,
      service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status)
  VALUES ('CLEANUP-T1762850000000-C',v_customer,v_customer_user,'[TEST T1762850000000] Fixture C','Test address [TEST T1762850000000]','Cleanup Verify Customer','0900000001','DIAGNOSED_PENDING_QUOTATION')
  RETURNING request_id INTO v_request_c;
  INSERT INTO hrmss.service_request (request_code, customer_id, created_by, problem_description,
      service_address_snapshot, contact_name_snapshot, contact_phone_snapshot, request_status)
  VALUES ('CLEANUP-CONTROL-T1762850000000',v_customer,v_customer_user,'Cleanup verification control row','Control address','Cleanup Verify Customer','0900000001','RECEIVED')
  RETURNING request_id INTO v_request_control;

  INSERT INTO hrmss.service_request_service (request_id, service_id, service_name_snapshot, selected_price)
  SELECT v_request_a, s.service_id, s.service_name, s.base_price FROM hrmss.service s WHERE s.service_id = v_service
  RETURNING request_service_id INTO v_request_service;
  INSERT INTO hrmss.request_procedure_step (request_id, request_service_id, step_no, title, items, measures, require_photo)
  VALUES (v_request_a, v_request_service, 1, 'Verify cleanup step', '[]'::jsonb, '[]'::jsonb, true)
  RETURNING step_id INTO v_step;

  INSERT INTO hrmss.repair_visit (request_id, visit_number, visit_status)
  VALUES (v_request_a, 1, 'IN_PROGRESS') RETURNING visit_id INTO v_visit;
  INSERT INTO hrmss.technician_assignment (visit_id, technician_id, assigned_by, assignment_status)
  VALUES (v_visit, v_technician, v_technician, 'ACTIVE') RETURNING assignment_id INTO v_assignment;
  INSERT INTO hrmss.attachment (visit_id, uploaded_by, evidence_type, original_file_name, storage_reference, mime_type, file_size, procedure_step_id)
  VALUES (v_visit, v_technician, 'BEFORE_REPAIR', 'fixture.jpg', 'cleanup-verify/T1762850000000/photo.jpg', 'image/jpeg', 100, v_step);
  INSERT INTO hrmss.repair_progress_update (visit_id, assignment_id, recorded_by, progress_percent, note)
  VALUES (v_visit, v_assignment, v_technician, 0, 'Cleanup verification');
  INSERT INTO hrmss.notification (recipient_id, notification_type, title, body, request_id)
  VALUES (v_customer_user, 'REQUEST_UPDATED', 'Cleanup verification', 'Test notification', v_request_a);
  INSERT INTO hrmss.request_status_history (request_id, changed_by, previous_status, new_status, reason)
  VALUES (v_request_a, v_customer_user, 'RECEIVED', 'IN_PROGRESS', 'Cleanup verification');
  INSERT INTO hrmss.quotation (quotation_code, request_id, created_by, quotation_type, quotation_status, total_amount)
  VALUES ('CLEANUP-T1762850000000-C', v_request_c, v_technician, 'SUPPLEMENTAL', 'REJECTED', 1000)
  RETURNING quotation_id INTO v_quotation;
  INSERT INTO hrmss.quotation_item (quotation_id, item_type, description_snapshot, quantity, unit_price)
  VALUES (v_quotation, 'LABOR', 'Cleanup verification', 1, 1000);
END;
$$;

-- Trước cleanup: đúng 3 đơn có nhãn, 1 đơn đối chứng không nhãn.
SELECT count(*) AS tagged_requests_before FROM hrmss.service_request WHERE problem_description LIKE '[TEST T1762850000000]%';
SELECT count(*) AS control_requests_before FROM hrmss.service_request WHERE request_code = 'CLEANUP-CONTROL-T1762850000000';

\ir HRMSS-App-2026-11-11.cleanup.sql

-- Sau cleanup: yêu cầu 0 bản ghi được gắn nhãn và đúng 1 đơn đối chứng còn nguyên.
DO $$
BEGIN
  IF (SELECT count(*) FROM hrmss.service_request WHERE problem_description LIKE '[TEST T1762850000000]%') <> 0 THEN
    RAISE EXCEPTION 'Có service_request mang run_id còn sót';
  END IF;
  IF (SELECT count(*) FROM hrmss.service_request WHERE request_code = 'CLEANUP-CONTROL-T1762850000000') <> 1 THEN
    RAISE EXCEPTION 'Đơn không gắn nhãn bị mất hoặc thay đổi';
  END IF;
  IF (SELECT count(*) FROM hrmss.service_address WHERE address_text LIKE '%[TEST T1762850000000]%') <> 0 THEN
    RAISE EXCEPTION 'Còn service_address mang nhãn';
  END IF;
END;
$$;
SELECT 'Kiểm tra thành công: dữ liệu có nhãn đã dọn, đơn đối chứng không nhãn còn nguyên.' AS result;
