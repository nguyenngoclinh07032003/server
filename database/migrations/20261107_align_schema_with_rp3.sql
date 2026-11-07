-- ==============================================================================
-- HRMSS (SEP490_G81) - Đồng bộ schema 34 bảng với RP3 mục 3.2 (Entity Descriptions)
-- và 3.3 (Data Business Rules).
--
-- Áp dụng cho DB đã có: (a) hrmss.sql + hrmss_v2_migration_patch.sql (VPS)
--                       (b) hrmss_v2.sql (DB mới).
-- Chạy SAU các migration 20261106_*. Idempotent: chạy lại nhiều lần không lỗi.
-- Không DROP TABLE/SCHEMA. Chỉ thay CHECK/FK cũ bằng bản đúng nghiệp vụ.
-- Yêu cầu PostgreSQL >= 15 (ON DELETE SET NULL (cột)).
--
-- Dữ liệu bị điều chỉnh (có RAISE NOTICE khi xảy ra):
--   * account_status DEACTIVATED -> INACTIVE (code dùng INACTIVE).
--   * technician_shift BUSY -> AVAILABLE; OFF -> UNAVAILABLE (kèm lý do).
--   * Khách có nhiều địa chỉ mặc định: giữ địa chỉ mới nhất.
--   * attachment không thuộc repair_visit: evidence_type -> NULL.
-- Dữ liệu vi phạm không thể tự sửa an toàn (nhiều báo giá INITIAL, assignment
-- mở trùng, bảo hành sai liên kết) -> dừng migration để con người xử lý.
-- ==============================================================================

BEGIN;
SET LOCAL search_path = hrmss, public;

-- Đổi tên cột chỉ khi cột cũ còn và cột mới chưa có.
CREATE OR REPLACE FUNCTION pg_temp.rename_column_if_exists(p_table text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'hrmss' AND table_name = p_table AND column_name = p_old)
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'hrmss' AND table_name = p_table AND column_name = p_new) THEN
    EXECUTE format('ALTER TABLE hrmss.%I RENAME COLUMN %I TO %I', p_table, p_old, p_new);
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------
-- 1. UserAccount: trạng thái ACTIVE / INACTIVE / LOCKED (khớp code và hrmss.sql)
-- ------------------------------------------------------------------------------
ALTER TABLE hrmss.user_account DROP CONSTRAINT IF EXISTS user_account_account_status_check;
DO $$
DECLARE n int;
BEGIN
  UPDATE hrmss.user_account SET account_status = 'INACTIVE' WHERE account_status = 'DEACTIVATED';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN RAISE NOTICE 'user_account: % dòng DEACTIVATED -> INACTIVE', n; END IF;
END $$;
ALTER TABLE hrmss.user_account ADD CONSTRAINT user_account_account_status_check
  CHECK (account_status IN ('ACTIVE', 'INACTIVE', 'LOCKED'));

-- ------------------------------------------------------------------------------
-- 2. Vị trí thợ (RP3 UserAccount location_*; nhóm giữ ở bảng user_location_state)
-- ------------------------------------------------------------------------------
ALTER TABLE hrmss.user_location_state ADD COLUMN IF NOT EXISTS location_recorded_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.user_location_state ADD COLUMN IF NOT EXISTS location_received_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.user_location_state ADD COLUMN IF NOT EXISTS location_session_expires_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.user_location_state ADD COLUMN IF NOT EXISTS location_state_version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE hrmss.user_location_state ADD COLUMN IF NOT EXISTS created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC');

ALTER TABLE hrmss.user_location_state DROP CONSTRAINT IF EXISTS user_location_state_location_state_version_check;
ALTER TABLE hrmss.user_location_state ADD CONSTRAINT user_location_state_location_state_version_check
  CHECK (location_state_version >= 0);
ALTER TABLE hrmss.user_location_state DROP CONSTRAINT IF EXISTS chk_user_location_coordinates;
ALTER TABLE hrmss.user_location_state ADD CONSTRAINT chk_user_location_coordinates CHECK (
  (latitude IS NULL AND longitude IS NULL)
  OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180));
ALTER TABLE hrmss.user_location_state DROP CONSTRAINT IF EXISTS chk_user_location_timestamps;
ALTER TABLE hrmss.user_location_state ADD CONSTRAINT chk_user_location_timestamps CHECK (
  latitude IS NULL
  OR (location_recorded_at IS NOT NULL AND location_received_at IS NOT NULL AND location_session_expires_at IS NOT NULL));
-- Tắt chia sẻ thì không giữ tọa độ (vị trí cũ không được hiện như hiện tại).
ALTER TABLE hrmss.user_location_state DROP CONSTRAINT IF EXISTS chk_user_location_disabled;
ALTER TABLE hrmss.user_location_state ADD CONSTRAINT chk_user_location_disabled CHECK (
  location_sharing_enabled
  OR (latitude IS NULL AND longitude IS NULL AND location_accuracy IS NULL AND location_recorded_at IS NULL
      AND location_received_at IS NULL AND location_session_expires_at IS NULL));

-- ------------------------------------------------------------------------------
-- 3. ServiceAddress: mỗi khách tối đa 1 địa chỉ mặc định
-- ------------------------------------------------------------------------------
DO $$
DECLARE n int;
BEGIN
  UPDATE hrmss.service_address a SET is_default = FALSE
  WHERE a.is_default AND EXISTS (
    SELECT 1 FROM hrmss.service_address b
    WHERE b.customer_id = a.customer_id AND b.is_default AND b.address_id > a.address_id);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN RAISE NOTICE 'service_address: bỏ cờ mặc định ở % địa chỉ cũ (giữ địa chỉ mới nhất)', n; END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS ux_service_address_one_default
  ON hrmss.service_address (customer_id) WHERE is_default;

-- ------------------------------------------------------------------------------
-- 4. TechnicianShift: AVAILABLE / UNAVAILABLE / CANCELLED + lý do + người tạo/sửa
-- ------------------------------------------------------------------------------
ALTER TABLE hrmss.technician_shift ADD COLUMN IF NOT EXISTS status_reason TEXT;
ALTER TABLE hrmss.technician_shift ADD COLUMN IF NOT EXISTS created_by BIGINT
  CHECK (created_by >= 0) REFERENCES hrmss.user_account(user_id);
ALTER TABLE hrmss.technician_shift ADD COLUMN IF NOT EXISTS updated_by BIGINT
  CHECK (updated_by >= 0) REFERENCES hrmss.user_account(user_id);

ALTER TABLE hrmss.technician_shift DROP CONSTRAINT IF EXISTS technician_shift_shift_status_check;
ALTER TABLE hrmss.technician_shift DROP CONSTRAINT IF EXISTS chk_shift_status;
ALTER TABLE hrmss.technician_shift DROP CONSTRAINT IF EXISTS chk_shift_status_reason;
DO $$
DECLARE n int;
BEGIN
  UPDATE hrmss.technician_shift SET shift_status = 'AVAILABLE' WHERE shift_status = 'BUSY';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN RAISE NOTICE 'technician_shift: % ca BUSY -> AVAILABLE', n; END IF;
  UPDATE hrmss.technician_shift
     SET shift_status = 'UNAVAILABLE',
         status_reason = COALESCE(NULLIF(btrim(status_reason), ''), 'Chuyển từ trạng thái OFF cũ')
   WHERE shift_status = 'OFF';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN RAISE NOTICE 'technician_shift: % ca OFF -> UNAVAILABLE', n; END IF;
END $$;
ALTER TABLE hrmss.technician_shift ALTER COLUMN shift_status SET DEFAULT 'AVAILABLE';
ALTER TABLE hrmss.technician_shift ADD CONSTRAINT chk_shift_status
  CHECK (shift_status IN ('AVAILABLE', 'UNAVAILABLE', 'CANCELLED'));
ALTER TABLE hrmss.technician_shift ADD CONSTRAINT chk_shift_status_reason
  CHECK (shift_status = 'AVAILABLE' OR (status_reason IS NOT NULL AND length(btrim(status_reason)) > 0));

-- ------------------------------------------------------------------------------
-- 5. ServiceRequest: bảo hành trỏ đơn STANDARD cùng khách, không tự tham chiếu
-- ------------------------------------------------------------------------------
ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS chk_service_request_not_self;
ALTER TABLE hrmss.service_request ADD CONSTRAINT chk_service_request_not_self
  CHECK (original_request_id IS NULL OR original_request_id <> request_id);

CREATE OR REPLACE FUNCTION hrmss.trg_check_warranty_original()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o record;
BEGIN
  IF NEW.original_request_id IS NULL THEN RETURN NEW; END IF;
  SELECT customer_id, request_type INTO o FROM hrmss.service_request WHERE request_id = NEW.original_request_id;
  IF o.request_type IS DISTINCT FROM 'STANDARD' THEN
    RAISE EXCEPTION 'Đơn gốc của yêu cầu bảo hành phải là đơn STANDARD' USING ERRCODE = 'check_violation';
  END IF;
  IF o.customer_id IS DISTINCT FROM NEW.customer_id THEN
    RAISE EXCEPTION 'Đơn gốc của yêu cầu bảo hành phải cùng khách hàng' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_service_request_warranty_original ON hrmss.service_request;
CREATE TRIGGER trg_service_request_warranty_original
  BEFORE INSERT OR UPDATE OF original_request_id, customer_id, request_type ON hrmss.service_request
  FOR EACH ROW EXECUTE FUNCTION hrmss.trg_check_warranty_original();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hrmss.service_request w JOIN hrmss.service_request o ON o.request_id = w.original_request_id
             WHERE o.request_type <> 'STANDARD' OR o.customer_id <> w.customer_id) THEN
    RAISE EXCEPTION 'Có yêu cầu bảo hành trỏ sai đơn gốc (khác khách hoặc không phải STANDARD). Sửa dữ liệu trước khi chạy lại.';
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 6. RepairVisit: hoàn tất kỹ thuật + đề nghị kéo dài gần nhất
-- ------------------------------------------------------------------------------
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS technical_completed_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS extension_requested_by BIGINT
  CHECK (extension_requested_by >= 0) REFERENCES hrmss.user_account(user_id);
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS extension_requested_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS proposed_end TIMESTAMP(0) WITHOUT TIME ZONE;
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS extension_reason TEXT;
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS extension_status VARCHAR(20);
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS extension_decided_by BIGINT
  CHECK (extension_decided_by >= 0) REFERENCES hrmss.user_account(user_id);
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS extension_decided_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS extension_decision_notes TEXT;

ALTER TABLE hrmss.repair_visit DROP CONSTRAINT IF EXISTS chk_visit_extension;
-- proposed_end có thể chưa biết (FR-02); chỉ giữ trạng thái đề nghị gần nhất.
ALTER TABLE hrmss.repair_visit ADD CONSTRAINT chk_visit_extension CHECK (
  (extension_status IS NULL
     AND extension_requested_by IS NULL AND extension_requested_at IS NULL AND proposed_end IS NULL
     AND extension_reason IS NULL AND extension_decided_by IS NULL AND extension_decided_at IS NULL
     AND extension_decision_notes IS NULL)
  OR (extension_status = 'PENDING'
     AND extension_requested_by IS NOT NULL AND extension_requested_at IS NOT NULL
     AND extension_reason IS NOT NULL AND length(btrim(extension_reason)) > 0
     AND extension_decided_by IS NULL AND extension_decided_at IS NULL)
  OR (extension_status IN ('APPROVED', 'REJECTED')
     AND extension_requested_by IS NOT NULL AND extension_requested_at IS NOT NULL
     AND extension_reason IS NOT NULL AND length(btrim(extension_reason)) > 0
     AND extension_decided_by IS NOT NULL AND extension_decided_at IS NOT NULL
     AND extension_decided_at >= extension_requested_at));

-- ------------------------------------------------------------------------------
-- 7. TechnicianAssignment: tên cột theo RP3, kế hoạch & hoàn thành riêng từng thợ
-- ------------------------------------------------------------------------------
SELECT pg_temp.rename_column_if_exists('technician_assignment', 'assigned_time', 'assigned_at');
SELECT pg_temp.rename_column_if_exists('technician_assignment', 'ended_time', 'ended_at');
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS planned_start TIMESTAMP(0) WITHOUT TIME ZONE;
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS planned_end TIMESTAMP(0) WITHOUT TIME ZONE;
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS started_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS completion_note TEXT;

ALTER TABLE hrmss.technician_assignment DROP CONSTRAINT IF EXISTS chk_assignment_planned;
ALTER TABLE hrmss.technician_assignment ADD CONSTRAINT chk_assignment_planned CHECK (
  (planned_start IS NULL AND planned_end IS NULL)
  OR (planned_start IS NOT NULL AND planned_end IS NOT NULL AND planned_end > planned_start));
ALTER TABLE hrmss.technician_assignment DROP CONSTRAINT IF EXISTS chk_assignment_ended;
ALTER TABLE hrmss.technician_assignment ADD CONSTRAINT chk_assignment_ended
  CHECK (ended_at IS NULL OR ended_at >= assigned_at);
ALTER TABLE hrmss.technician_assignment DROP CONSTRAINT IF EXISTS chk_assignment_completed;
ALTER TABLE hrmss.technician_assignment ADD CONSTRAINT chk_assignment_completed
  CHECK (completed_at IS NULL OR started_at IS NULL OR completed_at >= started_at);

-- Khóa (visit_id, assignment_id) cho FK kép từ schedule_change_history.
-- Không drop/add lại vì FK kép phụ thuộc vào ràng buộc này.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_assignment_visit'
                 AND conrelid = 'hrmss.technician_assignment'::regclass) THEN
    ALTER TABLE hrmss.technician_assignment ADD CONSTRAINT uq_assignment_visit UNIQUE (visit_id, assignment_id);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hrmss.technician_assignment
             WHERE ended_at IS NULL AND completed_at IS NULL
             GROUP BY visit_id, technician_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Có thợ được phân công trùng (chưa xong, chưa kết thúc) trong cùng visit. Sửa dữ liệu trước khi chạy lại.';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS ux_assignment_open_pair
  ON hrmss.technician_assignment (visit_id, technician_id)
  WHERE ended_at IS NULL AND completed_at IS NULL;

-- ------------------------------------------------------------------------------
-- 8. ScheduleChangeHistory: tên cột theo RP3, FK kép, khoảng thời gian hợp lệ
-- ------------------------------------------------------------------------------
SELECT pg_temp.rename_column_if_exists('schedule_change_history', 'previous_start', 'old_start');
SELECT pg_temp.rename_column_if_exists('schedule_change_history', 'previous_end', 'old_end');
ALTER TABLE hrmss.schedule_change_history ADD COLUMN IF NOT EXISTS created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC');
ALTER TABLE hrmss.schedule_change_history ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC');

ALTER TABLE hrmss.schedule_change_history DROP CONSTRAINT IF EXISTS schedule_change_history_assignment_id_fkey;
ALTER TABLE hrmss.schedule_change_history DROP CONSTRAINT IF EXISTS fk_schedule_change_assignment_same_visit;
ALTER TABLE hrmss.schedule_change_history ADD CONSTRAINT fk_schedule_change_assignment_same_visit
  FOREIGN KEY (visit_id, assignment_id) REFERENCES hrmss.technician_assignment (visit_id, assignment_id)
  ON DELETE SET NULL (assignment_id);

ALTER TABLE hrmss.schedule_change_history DROP CONSTRAINT IF EXISTS chk_schedule_change_intervals;
ALTER TABLE hrmss.schedule_change_history ADD CONSTRAINT chk_schedule_change_intervals CHECK (
  ((old_start IS NULL AND old_end IS NULL) OR (old_start IS NOT NULL AND old_end IS NOT NULL AND old_end > old_start))
  AND ((new_start IS NULL AND new_end IS NULL) OR (new_start IS NOT NULL AND new_end IS NOT NULL AND new_end > new_start))
  AND (old_start IS NOT NULL OR new_start IS NOT NULL));
ALTER TABLE hrmss.schedule_change_history DROP CONSTRAINT IF EXISTS chk_schedule_change_reason;
ALTER TABLE hrmss.schedule_change_history ADD CONSTRAINT chk_schedule_change_reason
  CHECK (reason IS NOT NULL AND length(btrim(reason)) > 0);

-- ------------------------------------------------------------------------------
-- 9. Quotation: tên cột theo RP3, tối đa 1 báo giá INITIAL mỗi request
-- ------------------------------------------------------------------------------
SELECT pg_temp.rename_column_if_exists('quotation', 'decision_time', 'decided_at');
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hrmss.quotation WHERE quotation_type = 'INITIAL'
             GROUP BY request_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Có request nhiều hơn 1 báo giá INITIAL. Sửa dữ liệu trước khi chạy lại.';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS ux_quotation_one_initial
  ON hrmss.quotation (request_id) WHERE quotation_type = 'INITIAL';

-- Dòng báo giá trỏ dịch vụ đã chọn phải cùng request với báo giá.
CREATE OR REPLACE FUNCTION hrmss.trg_check_quotation_item_request()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.request_service_id IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM hrmss.quotation q
    JOIN hrmss.service_request_service s ON s.request_id = q.request_id
    WHERE q.quotation_id = NEW.quotation_id AND s.request_service_id = NEW.request_service_id) THEN
    RAISE EXCEPTION 'Dịch vụ trong dòng báo giá không thuộc request của báo giá' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_quotation_item_same_request ON hrmss.quotation_item;
CREATE TRIGGER trg_quotation_item_same_request
  BEFORE INSERT OR UPDATE OF quotation_id, request_service_id ON hrmss.quotation_item
  FOR EACH ROW EXECUTE FUNCTION hrmss.trg_check_quotation_item_request();

-- ------------------------------------------------------------------------------
-- 10. Payment & OnlinePaymentTransaction: tên cột theo RP3, giao dịch cùng request
-- ------------------------------------------------------------------------------
SELECT pg_temp.rename_column_if_exists('payment', 'paid_time', 'paid_at');
SELECT pg_temp.rename_column_if_exists('online_payment_transaction', 'initiated_time', 'initiated_at');
SELECT pg_temp.rename_column_if_exists('online_payment_transaction', 'confirmed_time', 'confirmed_at');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_payment_request'
                 AND conrelid = 'hrmss.payment'::regclass) THEN
    ALTER TABLE hrmss.payment ADD CONSTRAINT uq_payment_request UNIQUE (payment_id, request_id);
  END IF;
END $$;
ALTER TABLE hrmss.online_payment_transaction DROP CONSTRAINT IF EXISTS online_payment_transaction_payment_id_fkey;
ALTER TABLE hrmss.online_payment_transaction DROP CONSTRAINT IF EXISTS fk_online_tx_payment_same_request;
ALTER TABLE hrmss.online_payment_transaction ADD CONSTRAINT fk_online_tx_payment_same_request
  FOREIGN KEY (payment_id, request_id) REFERENCES hrmss.payment (payment_id, request_id)
  ON DELETE SET NULL (payment_id);

-- ------------------------------------------------------------------------------
-- 11. Attachment: evidence_type chỉ dùng cho file của repair_visit
-- ------------------------------------------------------------------------------
DO $$
DECLARE n int;
BEGIN
  UPDATE hrmss.attachment SET evidence_type = NULL WHERE evidence_type IS NOT NULL AND visit_id IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN RAISE NOTICE 'attachment: bỏ evidence_type ở % file không thuộc repair_visit', n; END IF;
END $$;
ALTER TABLE hrmss.attachment DROP CONSTRAINT IF EXISTS chk_attachment_evidence_owner;
ALTER TABLE hrmss.attachment ADD CONSTRAINT chk_attachment_evidence_owner
  CHECK (evidence_type IS NULL OR visit_id IS NOT NULL);

-- ------------------------------------------------------------------------------
-- 12. Trigger updated_at cho cột/bảng vừa bổ sung
-- ------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns
           WHERE table_schema = 'hrmss' AND column_name = 'updated_at'
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_set_updated_at ON hrmss.%I;', t);
    EXECUTE format('CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON hrmss.%I FOR EACH ROW EXECUTE FUNCTION hrmss.hrmss_set_updated_at();', t);
  END LOOP;
END $$;

COMMIT;
