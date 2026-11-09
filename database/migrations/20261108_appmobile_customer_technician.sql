-- ==============================================================================
-- HRMSS (SEP490_G81) - Bổ sung dữ liệu cho appmobile (Khách hàng & Thợ)
--
-- Nguồn đối chiếu: appmobile/src (store.js, techPolicy.js, geo.js).
-- Quyết định nhóm (07/11/2026):
--   * Hỗ trợ cả 2 cách giao việc: Manager phân công + thợ tự nhận đơn được mở.
--   * Đưa vào DB: uy tín thợ, liên lạc & hành trình.
--   * KHÔNG đưa vào DB: ưu đãi & phí (hạng, điểm, voucher, combo, phí kiểm tra) và thiết bị của khách.
-- Các nhóm dưới đây NẰM NGOÀI RP3 bản hiện tại -> phải cập nhật RP1/RP3/WBS tương ứng.
--
--   C. Giao việc    : open_request_decline,
--                     technician_assignment.assignment_source / end_reason,
--                     service_request.opened_to_technicians_at
--   D. Liên lạc     : notification, repair_progress_update,
--                     mốc đi/đến/check-in trên technician_assignment, repair_visit.safety_checklist
--
-- Chạy SAU 20261107_align_schema_with_rp3.sql. Idempotent, không DROP TABLE.
-- Cập nhật 09/11/2026: bỏ bảng chat request_message (app đã bỏ chat). DB cũ đã có bảng này: 20261114 xóa.
-- Cập nhật 09/11/2026 (43 -> 40 bảng): bỏ technician_reputation, technician_reputation_event và cột
-- technician_assignment.customer_qr_verified_at (app đã bỏ điểm uy tín, khóa thợ, quét QR). DB cũ: 20261115 xóa.
-- Không lưu lịch sử di chuyển: vị trí trực tiếp vẫn chỉ là bản ghi mới nhất trong user_location_state.
-- ==============================================================================

BEGIN;
SET LOCAL search_path = hrmss, public;

-- ==============================================================================
-- C. GIAO VIỆC 2 CHẾ ĐỘ
-- ==============================================================================

-- Manager phân công là chính; đơn được mở (opened_to_technicians_at) thì thợ có thể tự nhận.
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS opened_to_technicians_at TIMESTAMP(6) WITHOUT TIME ZONE;
CREATE INDEX IF NOT EXISTS ix_request_open_to_technicians
  ON hrmss.service_request (opened_to_technicians_at) WHERE opened_to_technicians_at IS NOT NULL;

ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS assignment_source VARCHAR(20) NOT NULL DEFAULT 'MANAGER';
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS end_reason TEXT;
ALTER TABLE hrmss.technician_assignment DROP CONSTRAINT IF EXISTS chk_assignment_source;
ALTER TABLE hrmss.technician_assignment ADD CONSTRAINT chk_assignment_source CHECK (
  assignment_source IN ('MANAGER', 'SELF_ACCEPT')
  AND (assignment_source = 'MANAGER' OR assigned_by = technician_id));
-- Dữ liệu cũ: thợ tự nhận trên app (assigned_by = chính thợ).
UPDATE hrmss.technician_assignment SET assignment_source = 'SELF_ACCEPT'
WHERE assigned_by = technician_id AND assignment_source = 'MANAGER';

-- Thợ từ chối đơn mở trước khi nhận: đơn không hiện lại cho thợ đó.
CREATE TABLE IF NOT EXISTS hrmss.open_request_decline (
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    technician_id BIGINT NOT NULL CHECK (technician_id >= 0) REFERENCES hrmss.user_account(user_id) ON DELETE CASCADE,
    reason TEXT,
    declined_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    PRIMARY KEY (request_id, technician_id)
);

-- ==============================================================================
-- D. LIÊN LẠC & HÀNH TRÌNH
-- ==============================================================================

-- Mốc hành trình từng thợ: xuất phát -> đến nơi (check-in GPS).
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS travel_started_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMP(6) WITHOUT TIME ZONE;
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS check_in_latitude NUMERIC(10,7);
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS check_in_longitude NUMERIC(10,7);
ALTER TABLE hrmss.technician_assignment ADD COLUMN IF NOT EXISTS check_in_accuracy NUMERIC(10,2);
ALTER TABLE hrmss.technician_assignment DROP CONSTRAINT IF EXISTS chk_assignment_travel;
ALTER TABLE hrmss.technician_assignment ADD CONSTRAINT chk_assignment_travel CHECK (
  (arrived_at IS NULL OR travel_started_at IS NULL OR arrived_at >= travel_started_at)
  AND ((check_in_latitude IS NULL AND check_in_longitude IS NULL)
       OR (arrived_at IS NOT NULL AND check_in_latitude BETWEEN -90 AND 90 AND check_in_longitude BETWEEN -180 AND 180))
  AND (check_in_accuracy IS NULL OR check_in_accuracy >= 0));

-- Checklist an toàn khi hoàn thành (data.js SAFETY_CHECKLIST_ITEMS): mảng JSON các mục đã xác nhận.
ALTER TABLE hrmss.repair_visit ADD COLUMN IF NOT EXISTS safety_checklist JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE hrmss.repair_visit DROP CONSTRAINT IF EXISTS chk_visit_safety_checklist;
ALTER TABLE hrmss.repair_visit ADD CONSTRAINT chk_visit_safety_checklist CHECK (jsonb_typeof(safety_checklist) = 'array');

-- Tiến độ % thợ cập nhật trong chuyến (addProgress).
CREATE TABLE IF NOT EXISTS hrmss.repair_progress_update (
    progress_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (progress_id >= 0),
    visit_id BIGINT NOT NULL CHECK (visit_id >= 0) REFERENCES hrmss.repair_visit(visit_id) ON DELETE CASCADE,
    assignment_id BIGINT CHECK (assignment_id >= 0) REFERENCES hrmss.technician_assignment(assignment_id) ON DELETE SET NULL,
    recorded_by BIGINT NOT NULL CHECK (recorded_by >= 0) REFERENCES hrmss.user_account(user_id),
    progress_percent SMALLINT NOT NULL CHECK (progress_percent BETWEEN 0 AND 100),
    note TEXT,
    recorded_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);
CREATE INDEX IF NOT EXISTS ix_progress_visit ON hrmss.repair_progress_update (visit_id, recorded_at);

-- Thông báo trong app cho từng tài khoản (pushNotif / pushTech).
CREATE TABLE IF NOT EXISTS hrmss.notification (
    notification_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (notification_id >= 0),
    recipient_id BIGINT NOT NULL CHECK (recipient_id >= 0) REFERENCES hrmss.user_account(user_id) ON DELETE CASCADE,
    notification_type VARCHAR(40) NOT NULL CHECK (notification_type ~ '^[A-Z_]+$'),
    title VARCHAR(200) NOT NULL CHECK (length(btrim(title)) > 0),
    body TEXT,
    icon VARCHAR(16),
    request_id BIGINT CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE SET NULL,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    read_at TIMESTAMP(6) WITHOUT TIME ZONE,
    CONSTRAINT chk_notification_read CHECK (is_read = (read_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ix_notification_inbox ON hrmss.notification (recipient_id, is_read, created_at DESC);

COMMIT;
