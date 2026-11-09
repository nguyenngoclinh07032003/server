-- ==============================================================================
-- HRMSS (SEP490_G81) - SCRIPT DATABASE HOÀN CHỈNH 40 BẢNG (PostgreSQL >= 15)
--
-- Chạy được trên DB TRỐNG lẫn DB ĐANG CÓ DỮ LIỆU (VPS):
--   * Bảng/cột/ràng buộc đã có -> bỏ qua (IF NOT EXISTS); chạy lại nhiều lần vẫn an toàn.
--   * Dữ liệu mặc định trùng khóa -> bỏ qua (ON CONFLICT DO NOTHING), không ghi đè.
--   * CÓ XÓA 8 bảng + 4 cột app không còn dùng (KHỐI 20261114, 20261115; DB trống thì không có gì để xóa):
--       request_message, customer_favorite_service, user_device_token, commission_policy, loyalty_tier,
--       technician_reputation, technician_reputation_event, customer_device;
--       service_request.device_id, technician_assignment.customer_qr_verified_at,
--       user_location_state.is_online, user_location_state.online_changed_at.
--     Dữ liệu trong các bảng/cột này MẤT HẲN -> bắt buộc sao lưu trước khi chạy trên VPS.
--   * KHÔNG nạp dữ liệu nghiệp vụ (tài khoản, khách hàng, đơn hàng, báo giá, thanh toán...):
--     các bảng này sinh ra khi người dùng thao tác chức năng trên app/web.
--
-- DB đang có dữ liệu: SAO LƯU trước khi chạy
--   docker exec hrmss-postgres pg_dump -U postgres -d hrmss -n hrmss -F c -f /tmp/hrmss_backup.dump
--
-- Cách chạy:  psql -U <db_user> -d hrmss -v ON_ERROR_STOP=1 -f database/hrmss_full_setup_final.sql
--             (VPS) docker exec -i hrmss-postgres psql -U postgres -d hrmss -v ON_ERROR_STOP=1 < database/hrmss_full_setup_final.sql
--             hoặc DBeaver: mở file -> Execute SQL Script (Alt + X).
-- DB mới: tạo ADMIN đầu tiên bằng  npm run bootstrap:admin --workspace backend
--
-- 40 BẢNG SAU KHI CHẠY  ([APP] = app mobile Khách/Thợ dùng -> backend phải có API; [WEB] = chỉ web văn phòng)
--   Tài khoản  [APP] role, user_account, user_information        [WEB] permission, role_permission, position
--   Khách hàng [APP] customer, service_address, voucher, customer_voucher, loyalty_point_transaction
--   Danh mục   [APP] service_category, service, material, technician_specialty
--   Đơn hàng   [APP] service_request, service_request_service, request_status_history, repair_visit,
--                    technician_assignment, diagnosis, material_usage, repair_progress_update, attachment,
--                    customer_review, open_request_decline
--   Thợ        [APP] user_location_state                         [WEB] technician_shift, schedule_change_history
--   Tiền       [APP] quotation, quotation_item, payment, online_payment_transaction (VietQR)
--              [WEB] repair_result_review, acceptance_record, invoice_record,
--                    collection_handover, collection_handover_item, receivable_follow_up
--   Thông báo  [APP] notification
--   => App: 29 bảng, chỉ web: 11 bảng.
--
-- File GHÉP TỰ ĐỘNG bằng `node database/build_full_setup.mjs`. Sửa file nguồn rồi chạy lại script,
-- KHÔNG sửa trực tiếp file này. Nguồn:
--   1. database/hrmss_v2.sql  -- Cấu trúc baseline v2 (chỉ phần CREATE, không dữ liệu mẫu)
--   2. database/migrations/20261106_manager_account_permissions.sql  -- Migration
--   3. database/migrations/20261106_service_category_type_icon.sql  -- Migration
--   4. database/migrations/20261107_align_schema_with_rp3.sql  -- Migration
--   5. database/migrations/20261108_appmobile_customer_technician.sql  -- Migration
--   6. database/migrations/20261109_backend_columns_for_v2_baseline.sql  -- Migration
--   7. database/migrations/20261109_merge_user_identity_columns.sql  -- Migration
--   8. database/migrations/20261110_appmobile_loyalty_voucher_device.sql  -- Migration
--   9. database/migrations/20261111_append_only_logs.sql  -- Migration
--   10. database/migrations/20261112_service_category_lucide_icon.sql  -- Migration
--   11. database/migrations/20261113_backfill_category_icon.sql  -- Migration
--   12. database/migrations/20261114_drop_unused_app_tables.sql  -- Migration
--   13. database/migrations/20261115_drop_reputation_device.sql  -- Migration
--   14. database/migrations/20261116_apology_voucher_20k.sql  -- Migration
--   15. database/seed_master_data_final.sql  -- Dữ liệu mặc định (vai trò, quyền, chức danh, danh mục, dịch vụ, vật tư)
-- ==============================================================================


-- ==============================================================================
-- KHỐI 1/15: database/hrmss_v2.sql
-- Cấu trúc baseline v2 (chỉ phần CREATE, không dữ liệu mẫu)
-- ==============================================================================

-- ==============================================================================
-- DỰ ÁN TỐT NGHIỆP: SEP490 - G81
-- HỆ THỐNG QUẢN LÝ DỊCH VỤ SỬA CHỮA VÀ BẢO TRÌ TẠI NHÀ (HRMSS)
-- Tệp kịch bản CSDL: database/hrmss_v2.sql (Phiên bản đầy đủ v2 chuẩn SRS)
-- 
-- Tài liệu căn cứ:
-- 1. Report 1 (Project Introduction)
-- 2. Report 3 (Software Requirement Specification - SRS v1.0)
-- 3. Biên bản Review 1 với Hội đồng chấm đồ án Capstone
-- ==============================================================================

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', 'hrmss, public', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

-- ==============================================================================
-- 1. SCHEMA & SYSTEM FUNCTIONS
-- ==============================================================================
CREATE SCHEMA IF NOT EXISTS hrmss;

-- Hàm tự động cập nhật thời gian updated_at khi có thay đổi bản ghi
CREATE OR REPLACE FUNCTION hrmss.hrmss_set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
    NEW.updated_at := statement_timestamp() AT TIME ZONE 'UTC';
  END IF;
  RETURN NEW;
END;
$$;

-- ==============================================================================
-- 2. TẦNG PHÂN QUYỀN & NGƯỜI DÙNG NỘI BỘ (RBAC & IDENTITY)
-- ==============================================================================

-- Bảng Vai trò (Role)
-- Có cờ is_internal để tách biệt luồng đăng nhập App Khách hàng vs Web Quản trị
CREATE TABLE IF NOT EXISTS hrmss.role (
    role_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (role_id >= 0),
    role_code VARCHAR(40) NOT NULL UNIQUE,
    role_name VARCHAR(100) NOT NULL,
    description TEXT,
    is_internal BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Quyền hạn (Permission)
CREATE TABLE IF NOT EXISTS hrmss.permission (
    permission_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (permission_id >= 0),
    permission_code VARCHAR(100) NOT NULL UNIQUE,
    description TEXT NOT NULL,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Quan hệ Vai trò - Quyền hạn (Role Permission)
CREATE TABLE IF NOT EXISTS hrmss.role_permission (
    role_id BIGINT NOT NULL REFERENCES hrmss.role(role_id) ON DELETE CASCADE,
    permission_id BIGINT NOT NULL REFERENCES hrmss.permission(permission_id) ON DELETE CASCADE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    PRIMARY KEY (role_id, permission_id)
);

-- Bảng Chức vụ / Vị trí công việc (Position)
CREATE TABLE IF NOT EXISTS hrmss."position" (
    position_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (position_id >= 0),
    name VARCHAR(150) NOT NULL,
    description TEXT,
    default_salary NUMERIC(14,2) CHECK (default_salary IS NULL OR default_salary >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Tài khoản người dùng (User Account - Unified Identity)
CREATE TABLE IF NOT EXISTS hrmss.user_account (
    user_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (user_id >= 0),
    role_id BIGINT NOT NULL CHECK (role_id >= 0) REFERENCES hrmss.role(role_id),
    username VARCHAR(100) NOT NULL UNIQUE,
    email VARCHAR(254) UNIQUE,
    password_hash VARCHAR(255) NOT NULL CHECK (length(btrim(password_hash)) > 0),
    account_status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (account_status IN ('ACTIVE', 'INACTIVE', 'LOCKED')),
    failed_login_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_attempts >= 0),
    locked_until TIMESTAMP(6) WITHOUT TIME ZONE,
    last_login_at TIMESTAMP(6) WITHOUT TIME ZONE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Thông tin cá nhân (User Information)
CREATE TABLE IF NOT EXISTS hrmss.user_information (
    user_id BIGINT PRIMARY KEY REFERENCES hrmss.user_account(user_id) ON DELETE CASCADE,
    full_name VARCHAR(200) NOT NULL CHECK (length(btrim(full_name)) > 0),
    address TEXT,
    phone VARCHAR(30),
    ava_storage_reference VARCHAR(255),
    national_id VARCHAR(30),
    birth_date DATE,
    position_id BIGINT REFERENCES hrmss."position"(position_id) ON DELETE SET NULL,
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Trạng thái định vị kỹ thuật viên (User Location State)
CREATE TABLE IF NOT EXISTS hrmss.user_location_state (
    user_id BIGINT PRIMARY KEY REFERENCES hrmss.user_account(user_id) ON DELETE CASCADE,
    location_sharing_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    latitude DECIMAL(10,7),
    longitude DECIMAL(10,7),
    location_accuracy DECIMAL(10,2) CHECK (location_accuracy >= 0),
    location_recorded_at TIMESTAMP(6) WITHOUT TIME ZONE,
    location_received_at TIMESTAMP(6) WITHOUT TIME ZONE,
    location_session_expires_at TIMESTAMP(6) WITHOUT TIME ZONE,
    location_state_version BIGINT NOT NULL DEFAULT 0 CHECK (location_state_version >= 0),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- ==============================================================================
-- 3. TẦNG KHÁCH HÀNG & SỔ ĐỊA CHỈ (CUSTOMER PROFILE & ADDRESS)
-- ==============================================================================

-- Bảng Khách hàng (Customer)
-- user_id NULLABLE để hỗ trợ khách vãng lai gọi điện/Zalo chưa có tài khoản App
CREATE TABLE IF NOT EXISTS hrmss.customer (
    customer_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (customer_id >= 0),
    user_id BIGINT UNIQUE CHECK (user_id >= 0) REFERENCES hrmss.user_account(user_id) ON DELETE SET NULL,
    customer_name VARCHAR(200) NOT NULL,
    phone VARCHAR(30) NOT NULL,
    email VARCHAR(254),
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Sổ địa chỉ khách hàng (Service Address)
CREATE TABLE IF NOT EXISTS hrmss.service_address (
    address_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (address_id >= 0),
    customer_id BIGINT NOT NULL CHECK (customer_id >= 0) REFERENCES hrmss.customer(customer_id) ON DELETE CASCADE,
    address_text TEXT NOT NULL,
    contact_name VARCHAR(200),
    contact_phone VARCHAR(30),
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- ==============================================================================
-- 4. TẦNG DANH MỤC DỊCH VỤ & CHUYÊN MÔN THỢ (CATALOG & SPECIALTIES)
-- ==============================================================================

-- Bảng Danh mục dịch vụ (Service Category)
CREATE TABLE IF NOT EXISTS hrmss.service_category (
    category_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (category_id >= 0),
    category_name VARCHAR(200) NOT NULL,
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Dịch vụ cơ sở (Service)
CREATE TABLE IF NOT EXISTS hrmss.service (
    service_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (service_id >= 0),
    category_id BIGINT NOT NULL CHECK (category_id >= 0) REFERENCES hrmss.service_category(category_id),
    service_name VARCHAR(200) NOT NULL,
    description TEXT,
    base_price DECIMAL(15,2) NOT NULL CHECK (base_price >= 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Chuyên môn thợ theo danh mục (Technician Specialty)
CREATE TABLE IF NOT EXISTS hrmss.technician_specialty (
    technician_id BIGINT NOT NULL CHECK (technician_id >= 0) REFERENCES hrmss.user_account(user_id) ON DELETE CASCADE,
    category_id BIGINT NOT NULL CHECK (category_id >= 0) REFERENCES hrmss.service_category(category_id) ON DELETE CASCADE,
    maintained_by BIGINT NOT NULL CHECK (maintained_by >= 0) REFERENCES hrmss.user_account(user_id),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    PRIMARY KEY (technician_id, category_id)
);

-- Bảng Ca làm việc thợ (Technician Shift)
CREATE TABLE IF NOT EXISTS hrmss.technician_shift (
    shift_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (shift_id >= 0),
    technician_id BIGINT NOT NULL CHECK (technician_id >= 0) REFERENCES hrmss.user_account(user_id) ON DELETE CASCADE,
    starts_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL,
    ends_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL,
    shift_status VARCHAR(20) NOT NULL DEFAULT 'AVAILABLE' CHECK (shift_status IN ('AVAILABLE', 'BUSY', 'OFF')),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    CONSTRAINT chk_shift_time CHECK (ends_at > starts_at)
);

-- ==============================================================================
-- 5. TẦNG ĐƠN ĐẶT DỊCH VỤ & LỊCH SỬ (SERVICE REQUEST & SNAPSHOTS)
-- ==============================================================================

-- Bảng Đơn yêu cầu dịch vụ (Service Request)
CREATE TABLE IF NOT EXISTS hrmss.service_request (
    request_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (request_id >= 0),
    request_code VARCHAR(50) NOT NULL UNIQUE,
    customer_id BIGINT NOT NULL CHECK (customer_id >= 0) REFERENCES hrmss.customer(customer_id),
    created_by BIGINT NOT NULL CHECK (created_by >= 0) REFERENCES hrmss.user_account(user_id),
    request_type VARCHAR(20) NOT NULL DEFAULT 'STANDARD' CHECK (request_type IN ('STANDARD', 'WARRANTY')),
    original_request_id BIGINT CHECK (original_request_id >= 0) REFERENCES hrmss.service_request(request_id),
    problem_description TEXT,
    
    -- Dữ liệu đóng băng (Snapshots) theo chuẩn GBR-03:
    service_address_snapshot TEXT NOT NULL,
    contact_name_snapshot VARCHAR(200) NOT NULL,
    contact_phone_snapshot VARCHAR(30) NOT NULL,
    
    preferred_time TIMESTAMP(0) WITHOUT TIME ZONE,
    request_status VARCHAR(40) NOT NULL DEFAULT 'RECEIVED' CHECK (request_status IN (
        'RECEIVED', 'ASSIGNED', 'IN_PROGRESS', 
        'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR', 
        'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 
        'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE', 
        'COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'
    )),
    payment_due_date DATE,
    warranty_start_date DATE,
    warranty_end_date DATE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    CONSTRAINT chk_service_request_original CHECK (
      (request_type = 'STANDARD' AND original_request_id IS NULL) OR
      (request_type = 'WARRANTY' AND original_request_id IS NOT NULL)
    ),
    CONSTRAINT chk_service_request_warranty_dates CHECK (
      (warranty_start_date IS NULL AND warranty_end_date IS NULL) OR
      (warranty_start_date IS NOT NULL AND warranty_end_date IS NOT NULL AND warranty_end_date >= warranty_start_date)
    )
);

-- Bảng Dịch vụ được chọn trong đơn (Service Request Service - N:N)
-- Lưu snapshot tên dịch vụ và đơn giá tại thời điểm đặt
CREATE TABLE IF NOT EXISTS hrmss.service_request_service (
    request_service_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (request_service_id >= 0),
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    service_id BIGINT NOT NULL CHECK (service_id >= 0) REFERENCES hrmss.service(service_id),
    service_name_snapshot VARCHAR(200) NOT NULL,
    selected_price DECIMAL(15,2) NOT NULL CHECK (selected_price >= 0),
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    UNIQUE (request_id, service_id)
);

-- Bảng Lịch sử chuyển trạng thái đơn (Request Status History)
CREATE TABLE IF NOT EXISTS hrmss.request_status_history (
    history_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (history_id >= 0),
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    changed_by BIGINT NOT NULL CHECK (changed_by >= 0) REFERENCES hrmss.user_account(user_id),
    previous_status VARCHAR(40),
    new_status VARCHAR(40) NOT NULL,
    reason TEXT,
    changed_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- ==============================================================================
-- 6. TẦNG ĐIỀU PHỐI VÀ CHUYẾN THỰC THI HIỆN TRƯỜNG (VISITS & DISPATCH)
-- ==============================================================================

-- Bảng Chuyến thăm sửa chữa (Repair Visit - Hỗ trợ Multi-visit)
CREATE TABLE IF NOT EXISTS hrmss.repair_visit (
    visit_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (visit_id >= 0),
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    visit_number BIGINT NOT NULL CHECK (visit_number > 0),
    scheduled_start TIMESTAMP(0) WITHOUT TIME ZONE,
    scheduled_end TIMESTAMP(0) WITHOUT TIME ZONE,
    visit_status VARCHAR(40) NOT NULL DEFAULT 'SCHEDULED' CHECK (visit_status IN (
        'SCHEDULED', 'IN_PROGRESS', 'WORK_COMPLETED', 'REVISION_REQUIRED', 'CANCELLED'
    )),
    follow_up_reason TEXT,
    remaining_work TEXT,
    work_performed TEXT,
    testing_result TEXT,
    handover_result TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    UNIQUE (request_id, visit_number)
);

-- Bảng Phân công kỹ thuật viên vào chuyến thăm (Technician Assignment)
CREATE TABLE IF NOT EXISTS hrmss.technician_assignment (
    assignment_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (assignment_id >= 0),
    visit_id BIGINT NOT NULL CHECK (visit_id >= 0) REFERENCES hrmss.repair_visit(visit_id) ON DELETE CASCADE,
    technician_id BIGINT NOT NULL CHECK (technician_id >= 0) REFERENCES hrmss.user_account(user_id),
    assigned_by BIGINT NOT NULL CHECK (assigned_by >= 0) REFERENCES hrmss.user_account(user_id),
    assigned_time TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    ended_time TIMESTAMP(6) WITHOUT TIME ZONE,
    assignment_status VARCHAR(40) NOT NULL DEFAULT 'ACTIVE' CHECK (assignment_status IN ('ACTIVE', 'ENDED', 'CANCELLED')),
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Lịch sử đổi lịch / điều phối (Schedule Change History)
CREATE TABLE IF NOT EXISTS hrmss.schedule_change_history (
    change_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (change_id >= 0),
    visit_id BIGINT NOT NULL CHECK (visit_id >= 0) REFERENCES hrmss.repair_visit(visit_id) ON DELETE CASCADE,
    assignment_id BIGINT CHECK (assignment_id >= 0) REFERENCES hrmss.technician_assignment(assignment_id) ON DELETE SET NULL,
    changed_by BIGINT NOT NULL CHECK (changed_by >= 0) REFERENCES hrmss.user_account(user_id),
    previous_start TIMESTAMP(0) WITHOUT TIME ZONE,
    new_start TIMESTAMP(0) WITHOUT TIME ZONE,
    previous_end TIMESTAMP(0) WITHOUT TIME ZONE,
    new_end TIMESTAMP(0) WITHOUT TIME ZONE,
    reason TEXT,
    changed_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- ==============================================================================
-- 7. TẦNG KHÁM BỆNH, VẬT TƯ & BÁO GIÁ (DIAGNOSIS, MATERIALS & QUOTATION)
-- ==============================================================================

-- Bảng Chẩn đoán của kỹ thuật viên (Diagnosis)
CREATE TABLE IF NOT EXISTS hrmss.diagnosis (
    diagnosis_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (diagnosis_id >= 0),
    visit_id BIGINT NOT NULL CHECK (visit_id >= 0) REFERENCES hrmss.repair_visit(visit_id) ON DELETE CASCADE,
    recorded_by BIGINT NOT NULL CHECK (recorded_by >= 0) REFERENCES hrmss.user_account(user_id),
    symptoms TEXT,
    findings TEXT NOT NULL,
    repair_recommendation TEXT,
    recorded_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Danh mục vật tư / linh kiện (Material)
CREATE TABLE IF NOT EXISTS hrmss.material (
    material_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (material_id >= 0),
    material_name VARCHAR(200) NOT NULL,
    unit_of_measure VARCHAR(50) NOT NULL,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Vật tư thực tế sử dụng trong chuyến thăm (Material Usage)
CREATE TABLE IF NOT EXISTS hrmss.material_usage (
    usage_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (usage_id >= 0),
    visit_id BIGINT NOT NULL CHECK (visit_id >= 0) REFERENCES hrmss.repair_visit(visit_id) ON DELETE CASCADE,
    material_id BIGINT NOT NULL CHECK (material_id >= 0) REFERENCES hrmss.material(material_id),
    recorded_by BIGINT NOT NULL CHECK (recorded_by >= 0) REFERENCES hrmss.user_account(user_id),
    used_quantity DECIMAL(12,3) NOT NULL CHECK (used_quantity > 0),
    notes TEXT,
    recorded_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Báo giá (Quotation)
CREATE TABLE IF NOT EXISTS hrmss.quotation (
    quotation_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (quotation_id >= 0),
    quotation_code VARCHAR(50) NOT NULL UNIQUE,
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    created_by BIGINT NOT NULL CHECK (created_by >= 0) REFERENCES hrmss.user_account(user_id),
    quotation_type VARCHAR(30) NOT NULL DEFAULT 'INITIAL' CHECK (quotation_type IN ('INITIAL', 'SUPPLEMENTAL')),
    quotation_status VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (quotation_status IN ('DRAFT', 'SENT', 'APPROVED', 'REJECTED')),
    total_amount DECIMAL(15,2) NOT NULL DEFAULT 0.00 CHECK (total_amount >= 0),
    sent_at TIMESTAMP(6) WITHOUT TIME ZONE,
    customer_decision VARCHAR(20) CHECK (customer_decision IN ('APPROVED', 'REJECTED')),
    decision_time TIMESTAMP(6) WITHOUT TIME ZONE,
    decision_method VARCHAR(30) CHECK (decision_method IN ('APP', 'VERBAL', 'SIGNATURE')),
    decision_recorded_by BIGINT CHECK (decision_recorded_by >= 0) REFERENCES hrmss.user_account(user_id),
    rejection_reason TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Chi tiết dòng báo giá (Quotation Item)
CREATE TABLE IF NOT EXISTS hrmss.quotation_item (
    quotation_item_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (quotation_item_id >= 0),
    quotation_id BIGINT NOT NULL CHECK (quotation_id >= 0) REFERENCES hrmss.quotation(quotation_id) ON DELETE CASCADE,
    request_service_id BIGINT CHECK (request_service_id >= 0) REFERENCES hrmss.service_request_service(request_service_id) ON DELETE SET NULL,
    material_id BIGINT CHECK (material_id >= 0) REFERENCES hrmss.material(material_id) ON DELETE SET NULL,
    item_type VARCHAR(30) NOT NULL CHECK (item_type IN ('SERVICE', 'MATERIAL', 'LABOR', 'OTHER')),
    description_snapshot VARCHAR(255) NOT NULL,
    quantity DECIMAL(12,3) NOT NULL CHECK (quantity > 0),
    unit_price DECIMAL(15,2) NOT NULL CHECK (unit_price >= 0),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    CONSTRAINT ck_quotation_item_single_target CHECK (
        (request_service_id IS NOT NULL AND material_id IS NULL) OR
        (request_service_id IS NULL AND material_id IS NOT NULL) OR
        (request_service_id IS NULL AND material_id IS NULL)
    )
);

-- Bảng Duyệt kết quả kỹ thuật của Office Staff / Manager (Repair Result Review)
CREATE TABLE IF NOT EXISTS hrmss.repair_result_review (
    review_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (review_id >= 0),
    visit_id BIGINT NOT NULL CHECK (visit_id >= 0) REFERENCES hrmss.repair_visit(visit_id) ON DELETE CASCADE,
    reviewed_by BIGINT NOT NULL CHECK (reviewed_by >= 0) REFERENCES hrmss.user_account(user_id),
    review_outcome VARCHAR(40) NOT NULL CHECK (review_outcome IN ('APPROVED', 'CORRECTION_REQUIRED')),
    correction_request TEXT,
    review_notes TEXT,
    reviewed_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- ==============================================================================
-- 8. TẦNG NGHIỆM THU, HÓA ĐƠN & TỆP ĐÍNH KÈM (ACCEPTANCE, INVOICE & ATTACHMENT)
-- ==============================================================================

-- Bảng Biên bản nghiệm thu (Acceptance Record)
CREATE TABLE IF NOT EXISTS hrmss.acceptance_record (
    acceptance_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (acceptance_id >= 0),
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    recorded_by BIGINT NOT NULL CHECK (recorded_by >= 0) REFERENCES hrmss.user_account(user_id),
    acceptance_date TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    acceptance_outcome VARCHAR(40) NOT NULL CHECK (acceptance_outcome IN ('PASSED', 'FAILED')),
    customer_confirmation_method VARCHAR(40) NOT NULL CHECK (customer_confirmation_method IN ('APP_SIGNATURE', 'OTP', 'PAPER')),
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Hóa đơn chứng từ (Invoice Record)
CREATE TABLE IF NOT EXISTS hrmss.invoice_record (
    invoice_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (invoice_id >= 0),
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    recorded_by BIGINT NOT NULL CHECK (recorded_by >= 0) REFERENCES hrmss.user_account(user_id),
    invoice_reference VARCHAR(100) NOT NULL,
    issued_date DATE NOT NULL DEFAULT CURRENT_DATE,
    invoice_amount DECIMAL(15,2) NOT NULL CHECK (invoice_amount >= 0),
    invoice_status VARCHAR(40) NOT NULL DEFAULT 'ISSUED' CHECK (invoice_status IN ('ISSUED', 'CANCELLED', 'PAID')),
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Tệp đính kèm đa hình (Attachment - Cloudinary Media)
CREATE TABLE IF NOT EXISTS hrmss.attachment (
    attachment_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (attachment_id >= 0),
    request_id BIGINT CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    visit_id BIGINT CHECK (visit_id >= 0) REFERENCES hrmss.repair_visit(visit_id) ON DELETE CASCADE,
    diagnosis_id BIGINT CHECK (diagnosis_id >= 0) REFERENCES hrmss.diagnosis(diagnosis_id) ON DELETE CASCADE,
    acceptance_id BIGINT CHECK (acceptance_id >= 0) REFERENCES hrmss.acceptance_record(acceptance_id) ON DELETE CASCADE,
    invoice_id BIGINT CHECK (invoice_id >= 0) REFERENCES hrmss.invoice_record(invoice_id) ON DELETE CASCADE,
    uploaded_by BIGINT NOT NULL CHECK (uploaded_by >= 0) REFERENCES hrmss.user_account(user_id),
    evidence_type VARCHAR(30) CHECK (evidence_type IN ('BEFORE_REPAIR', 'AFTER_REPAIR', 'PROBLEM_PHOTO', 'DOCUMENT')),
    original_file_name VARCHAR(255) NOT NULL,
    storage_reference VARCHAR(1000) NOT NULL,
    mime_type VARCHAR(150) NOT NULL,
    file_size BIGINT CHECK (file_size >= 0),
    description TEXT,
    uploaded_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    CONSTRAINT ck_attachment_one_owner CHECK (
        (request_id IS NOT NULL)::integer + 
        (diagnosis_id IS NOT NULL)::integer + 
        (visit_id IS NOT NULL)::integer + 
        (acceptance_id IS NOT NULL)::integer + 
        (invoice_id IS NOT NULL)::integer = 1
    )
);

-- ==============================================================================
-- 9. TẦNG THANH TOÁN & QUẢN LÝ CÔNG NỢ (PAYMENTS & RECEIVABLES)
-- ==============================================================================

-- Bảng Thanh toán (Payment)
CREATE TABLE IF NOT EXISTS hrmss.payment (
    payment_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (payment_id >= 0),
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    amount DECIMAL(15,2) NOT NULL CHECK (amount > 0),
    payment_method VARCHAR(40) NOT NULL CHECK (payment_method IN ('CASH', 'BANK_TRANSFER', 'VNPAY', 'PAYOS')),
    payment_channel VARCHAR(40) NOT NULL DEFAULT 'DIRECT' CHECK (payment_channel IN ('DIRECT', 'ONLINE')),
    payment_status VARCHAR(40) NOT NULL DEFAULT 'CONFIRMED' CHECK (payment_status IN ('PENDING', 'CONFIRMED', 'FAILED')),
    transaction_reference VARCHAR(200),
    paid_time TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    recorded_by BIGINT CHECK (recorded_by >= 0) REFERENCES hrmss.user_account(user_id),
    received_by BIGINT CHECK (received_by >= 0) REFERENCES hrmss.user_account(user_id),
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Giao dịch cổng thanh toán online (Online Payment Transaction - VNPay / PayOS)
CREATE TABLE IF NOT EXISTS hrmss.online_payment_transaction (
    online_transaction_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (online_transaction_id >= 0),
    payment_id BIGINT UNIQUE CHECK (payment_id >= 0) REFERENCES hrmss.payment(payment_id) ON DELETE SET NULL,
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    provider VARCHAR(100) NOT NULL,
    provider_transaction_reference VARCHAR(200) NOT NULL,
    requested_amount DECIMAL(15,2) NOT NULL CHECK (requested_amount > 0),
    transaction_status VARCHAR(40) NOT NULL DEFAULT 'INITIATED' CHECK (transaction_status IN ('INITIATED', 'SUCCESS', 'FAILED')),
    initiated_time TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    confirmed_time TIMESTAMP(6) WITHOUT TIME ZONE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    UNIQUE (provider, provider_transaction_reference)
);

-- Bảng Bàn giao tiền mặt thợ thu về cho văn phòng (Collection Handover)
CREATE TABLE IF NOT EXISTS hrmss.collection_handover (
    handover_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (handover_id >= 0),
    technician_id BIGINT NOT NULL CHECK (technician_id >= 0) REFERENCES hrmss.user_account(user_id),
    confirmed_by BIGINT CHECK (confirmed_by >= 0) REFERENCES hrmss.user_account(user_id),
    submitted_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    confirmed_at TIMESTAMP(6) WITHOUT TIME ZONE,
    handover_status VARCHAR(40) NOT NULL DEFAULT 'SUBMITTED' CHECK (handover_status IN ('SUBMITTED', 'CONFIRMED', 'REJECTED')),
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Chi tiết khoản tiền trong bàn giao (Collection Handover Item)
CREATE TABLE IF NOT EXISTS hrmss.collection_handover_item (
    handover_id BIGINT NOT NULL CHECK (handover_id >= 0) REFERENCES hrmss.collection_handover(handover_id) ON DELETE CASCADE,
    payment_id BIGINT NOT NULL UNIQUE CHECK (payment_id >= 0) REFERENCES hrmss.payment(payment_id) ON DELETE CASCADE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    PRIMARY KEY (handover_id, payment_id)
);

-- Bảng Nhật ký nhắc nợ / theo dõi công nợ của Office Staff (Receivable Follow Up)
CREATE TABLE IF NOT EXISTS hrmss.receivable_follow_up (
    follow_up_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (follow_up_id >= 0),
    request_id BIGINT NOT NULL CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    recorded_by BIGINT NOT NULL CHECK (recorded_by >= 0) REFERENCES hrmss.user_account(user_id),
    follow_up_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    collection_outcome TEXT NOT NULL,
    payment_commitment TEXT,
    promised_payment_date DATE,
    notes TEXT,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- Bảng Đánh giá của khách hàng sau khi hoàn thành đơn (Customer Review)
CREATE TABLE IF NOT EXISTS hrmss.customer_review (
    review_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (review_id >= 0),
    request_id BIGINT NOT NULL UNIQUE CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE CASCADE,
    customer_id BIGINT NOT NULL CHECK (customer_id >= 0) REFERENCES hrmss.customer(customer_id) ON DELETE CASCADE,
    technician_id BIGINT CHECK (technician_id >= 0) REFERENCES hrmss.user_account(user_id) ON DELETE SET NULL,
    rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
    review_text TEXT,
    punctuality_rating INTEGER CHECK (punctuality_rating >= 1 AND punctuality_rating <= 5),
    attitude_rating INTEGER CHECK (attitude_rating >= 1 AND attitude_rating <= 5),
    expertise_rating INTEGER CHECK (expertise_rating >= 1 AND expertise_rating <= 5),
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC')
);

-- ==============================================================================
-- 10. GẮN TRIGGER TỰ ĐỘNG CẬP NHẬT UPDATED_AT
-- ==============================================================================
DO $$
DECLARE
    t text;
BEGIN
    FOR t IN 
        SELECT table_name 
        FROM information_schema.columns 
        WHERE table_schema = 'hrmss' AND column_name = 'updated_at'
    LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_set_updated_at ON hrmss.%I;', t);
        EXECUTE format('CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON hrmss.%I FOR EACH ROW EXECUTE FUNCTION hrmss.hrmss_set_updated_at();', t);
    END LOOP;
END;
$$;



-- ==============================================================================
-- KHỐI 2/15: database/migrations/20261106_manager_account_permissions.sql
-- Migration
-- ==============================================================================

-- Cấp quyền quản lý tài khoản cho MANAGER để ma trận quyền khớp với API:
--   user.create      : tạo tài khoản (MANAGER chỉ tạo OFFICE_STAFF/TECHNICIAN/CUSTOMER)
--   user.role.assign : gán vai trò (chỉ trong OFFICE_STAFF/TECHNICIAN/CUSTOMER)
--   user.update      : khóa/vô hiệu hóa (xóa mềm) trong cùng phạm vi; mở khóa và xóa cứng vẫn chỉ ADMIN
-- Phạm vi role được kiểm tra ở tầng API. Chạy lại nhiều lần không lỗi (ON CONFLICT DO NOTHING).
BEGIN;

INSERT INTO hrmss.role_permission (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM hrmss.role r
JOIN hrmss.permission p ON p.permission_code IN ('user.create', 'user.role.assign', 'user.update')
WHERE r.role_code = 'MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;



-- ==============================================================================
-- KHỐI 3/15: database/migrations/20261106_service_category_type_icon.sql
-- Migration
-- ==============================================================================

-- Thêm cột type_icon cho danh mục dịch vụ: lưu TÊN icon trong thư viện icon của FE (ví dụ "air-vent"),
-- không lưu ảnh/URL. Cho phép NULL (FE dùng icon mặc định). Định dạng tên được kiểm tra ở tầng API.
-- Chạy lại nhiều lần không lỗi (IF NOT EXISTS).
BEGIN;

ALTER TABLE hrmss.service_category ADD COLUMN IF NOT EXISTS type_icon character varying(50);

COMMIT;



-- ==============================================================================
-- KHỐI 4/15: database/migrations/20261107_align_schema_with_rp3.sql
-- Migration
-- ==============================================================================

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



-- ==============================================================================
-- KHỐI 5/15: database/migrations/20261108_appmobile_customer_technician.sql
-- Migration
-- ==============================================================================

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



-- ==============================================================================
-- KHỐI 6/15: database/migrations/20261109_backend_columns_for_v2_baseline.sql
-- Migration
-- ==============================================================================

-- ==============================================================================
-- HRMSS (SEP490_G81) - Bổ sung cột backend đang dùng nhưng baseline hrmss_v2.sql chưa có
--
-- DB dựng từ hrmss.sql (v1, như VPS) đã có các cột này; DB dựng mới từ hrmss_v2.sql thì thiếu,
-- làm hỏng API /users (hồ sơ nhân sự) và xác thực email (email_verified).
--   user_account     : employee_code (UNIQUE), email_verified
--   user_information : department, hire_date, employment_status, id_card_number, date_of_birth,
--                      bank_account, bank_name (định nghĩa giống hrmss.sql)
-- Với DB từ v2: chép national_id -> id_card_number, birth_date -> date_of_birth khi còn trống.
--
-- Idempotent, không DROP TABLE. Với DB đã có cột (VPS) migration gần như không thay đổi gì.
-- ==============================================================================

BEGIN;
SET LOCAL search_path = hrmss, public;

-- user_account -----------------------------------------------------------------
ALTER TABLE hrmss.user_account ADD COLUMN IF NOT EXISTS employee_code VARCHAR(50);
ALTER TABLE hrmss.user_account ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_user_account_employee_code'
                 AND conrelid = 'hrmss.user_account'::regclass) THEN
    ALTER TABLE hrmss.user_account ADD CONSTRAINT uq_user_account_employee_code UNIQUE (employee_code);
  END IF;
END $$;

-- user_information -------------------------------------------------------------
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS department VARCHAR(100);
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS hire_date DATE;
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS employment_status VARCHAR(30) NOT NULL DEFAULT 'active';
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS id_card_number VARCHAR(30);
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS date_of_birth DATE;
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS bank_account VARCHAR(50);
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS bank_name VARCHAR(100);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_information_employment_status_check'
                 AND conrelid = 'hrmss.user_information'::regclass) THEN
    ALTER TABLE hrmss.user_information ADD CONSTRAINT user_information_employment_status_check
      CHECK (employment_status IN ('active', 'on_leave', 'terminated'));
  END IF;
END $$;

-- Đồng bộ dữ liệu từ cột v2 sang cột backend đang đọc (chỉ điền chỗ còn trống).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'hrmss'
             AND table_name = 'user_information' AND column_name = 'national_id') THEN
    UPDATE hrmss.user_information SET id_card_number = national_id
     WHERE id_card_number IS NULL AND national_id IS NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'hrmss'
             AND table_name = 'user_information' AND column_name = 'birth_date') THEN
    UPDATE hrmss.user_information SET date_of_birth = birth_date
     WHERE date_of_birth IS NULL AND birth_date IS NOT NULL;
  END IF;
END $$;

COMMIT;



-- ==============================================================================
-- KHỐI 7/15: database/migrations/20261109_merge_user_identity_columns.sql
-- Migration
-- ==============================================================================

-- ==============================================================================
-- HRMSS - Gộp cột trùng trong user_information
--   national_id -> id_card_number, birth_date -> date_of_birth
-- Backend chỉ đọc/ghi id_card_number, date_of_birth; national_id/birth_date là tên cột của hrmss_v2.sql.
--
-- An toàn dữ liệu:
--   * Dừng (RAISE EXCEPTION, rollback cả file) nếu có dòng mà cả 2 cột đều có giá trị nhưng khác nhau
--     -> xử lý tay các dòng đó rồi chạy lại.
--   * Chỉ chép vào cột giữ lại khi cột đó đang NULL, sau đó mới DROP cột trùng.
-- Idempotent: chạy lại khi cột trùng đã bị xoá thì không làm gì.
--
-- Rollback (sau khi đã chạy):
--   ALTER TABLE hrmss.user_information ADD COLUMN national_id VARCHAR(30), ADD COLUMN birth_date DATE;
--   UPDATE hrmss.user_information SET national_id = id_card_number, birth_date = date_of_birth;
-- ==============================================================================
BEGIN;

-- DB dựng từ hrmss_v2.sql chưa có 2 cột backend đọc.
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS id_card_number VARCHAR(30);
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS date_of_birth DATE;

DO $$
DECLARE conflicts INTEGER;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'hrmss' AND table_name = 'user_information' AND column_name = 'national_id') THEN
    EXECUTE 'SELECT count(*) FROM hrmss.user_information
             WHERE national_id IS NOT NULL AND id_card_number IS NOT NULL AND national_id <> id_card_number'
      INTO conflicts;
    IF conflicts > 0 THEN
      RAISE EXCEPTION 'Có % dòng user_information mà national_id khác id_card_number, cần xử lý tay trước', conflicts;
    END IF;
    EXECUTE 'UPDATE hrmss.user_information SET id_card_number = national_id
             WHERE id_card_number IS NULL AND national_id IS NOT NULL';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'hrmss' AND table_name = 'user_information' AND column_name = 'birth_date') THEN
    EXECUTE 'SELECT count(*) FROM hrmss.user_information
             WHERE birth_date IS NOT NULL AND date_of_birth IS NOT NULL AND birth_date <> date_of_birth'
      INTO conflicts;
    IF conflicts > 0 THEN
      RAISE EXCEPTION 'Có % dòng user_information mà birth_date khác date_of_birth, cần xử lý tay trước', conflicts;
    END IF;
    EXECUTE 'UPDATE hrmss.user_information SET date_of_birth = birth_date
             WHERE date_of_birth IS NULL AND birth_date IS NOT NULL';
  END IF;
END $$;

ALTER TABLE hrmss.user_information DROP COLUMN IF EXISTS national_id;
ALTER TABLE hrmss.user_information DROP COLUMN IF EXISTS birth_date;

COMMIT;



-- ==============================================================================
-- KHỐI 8/15: database/migrations/20261110_appmobile_loyalty_voucher_device.sql
-- Migration
-- ==============================================================================

-- ==============================================================================
-- HRMSS (SEP490_G81) - Bổ sung phần còn lại của appmobile (Khách hàng & Thợ)
--
-- Nguồn đối chiếu: appmobile/src (data.js, store.js, techPolicy.js, screens/Booking.js, screens/Tech.js).
-- Quyết định nhóm (07/11/2026): Back-end và DB làm theo app; nhóm sẽ cập nhật RP1/RP3/WBS.
-- Thay cho quyết định cũ ở 20261108 ("không đưa ưu đãi & phí, thiết bị khách vào DB").
--
--   E. Đặt lịch     : khung giờ, loại nhà, thợ chỉ định, phương thức thanh toán, số lượng dịch vụ,
--                     tiền hàng / giảm giá / combo / voucher chụp tại lúc đặt
--   F. Hạng & điểm  : loyalty_point_transaction, customer.points / lifetime_points
--                     (4 hạng là hằng số backend/src/shared/constants/loyalty.js, không lưu bảng)
--   G. Voucher      : voucher (mã công khai + mẫu đổi điểm / bồi thường), customer_voucher (ví voucher)
--   I. Bảo hành     : số ngày bảo hành theo hạng chụp vào đơn (đơn bảo hành vẫn là WARRANTY + original_request_id)
--   J. Đến muộn     : mức trễ & % bồi thường chụp vào đơn
--   K. Thợ          : khu vực (tỷ lệ thu nhập 70% / 15% là hằng số trong cùng file loyalty.js)
--   L. Khác         : báo giá "yêu cầu sửa", phương thức thanh toán của app
--
-- Ghi chú AIAS (AGENTS.md mục 6): file này CHỈ tạo chỗ lưu số liệu. Công thức tính tiền giảm, điểm,
-- voucher, hoa hồng thợ thuộc Mức 1 (No AI) -> thành viên nhóm tự viết ở tầng Service.
--
-- Chạy SAU 20261109_backend_columns_for_v2_baseline.sql. Idempotent, không DROP TABLE.
-- Cập nhật 09/11/2026 (48 -> 43 bảng): bỏ loyalty_tier, customer_favorite_service, commission_policy,
-- user_device_token vì app không dùng / để cứng trong code. DB cũ đã có các bảng này: 20261114 xóa.
-- Cập nhật 09/11/2026 (43 -> 40 bảng): bỏ customer_device + service_request.device_id (app không còn màn thiết bị)
-- và user_location_state.is_online / online_changed_at (app bỏ nút trực tuyến). DB cũ: 20261115 xóa.
-- ==============================================================================

BEGIN;
SET LOCAL search_path = hrmss, public;

-- Xóa mọi CHECK cũ trên bảng có nhắc tới cột chỉ định (tên ràng buộc inline khác nhau giữa v1/v2),
-- để thay bằng ràng buộc có tên cố định.
CREATE OR REPLACE FUNCTION pg_temp.drop_column_checks(p_table text, p_column text, p_keep text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = format('hrmss.%I', p_table)::regclass AND contype = 'c' AND conname <> p_keep
      AND pg_get_constraintdef(oid) ILIKE '%' || p_column || '%'
  LOOP
    EXECUTE format('ALTER TABLE hrmss.%I DROP CONSTRAINT %I', p_table, c.conname);
  END LOOP;
END $$;

-- ==============================================================================
-- F. HẠNG THÀNH VIÊN & ĐIỂM (data.js TIERS, store.js points/lifetimePoints/pointHistory)
-- ==============================================================================
ALTER TABLE hrmss.customer ADD COLUMN IF NOT EXISTS points INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hrmss.customer ADD COLUMN IF NOT EXISTS lifetime_points INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hrmss.customer DROP CONSTRAINT IF EXISTS chk_customer_points;
-- Điểm dùng được không âm; điểm xếp hạng cộng dồn trọn đời, không giảm khi đổi voucher.
ALTER TABLE hrmss.customer ADD CONSTRAINT chk_customer_points
  CHECK (points >= 0 AND lifetime_points >= points);

-- ==============================================================================
-- G. VOUCHER (data.js VOUCHERS, REDEEM_OPTIONS; techPolicy.js voucher bồi thường)
-- ==============================================================================
-- Một dòng = một mã công khai (THO20, HRMSS10) hoặc một MẪU để phát mã riêng vào ví
-- (đổi điểm DIEM20K..., bồi thường đến muộn TRE20/TRE50, xin lỗi đổi thợ XINLOI).
CREATE TABLE IF NOT EXISTS hrmss.voucher (
    voucher_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (voucher_id >= 0),
    voucher_source VARCHAR(30) NOT NULL CHECK (voucher_source IN ('PUBLIC', 'REDEEM', 'LATE_COMPENSATION', 'APOLOGY')),
    voucher_code VARCHAR(50) UNIQUE CHECK (voucher_code ~ '^[A-Z0-9]+$'),
    code_prefix VARCHAR(20) UNIQUE CHECK (code_prefix ~ '^[A-Z0-9]+$'),
    label VARCHAR(200) NOT NULL,
    discount_amount DECIMAL(15,2) CHECK (discount_amount > 0),
    discount_percent DECIMAL(5,2) CHECK (discount_percent > 0 AND discount_percent <= 100),
    max_discount_amount DECIMAL(15,2) CHECK (max_discount_amount > 0),
    min_order_amount DECIMAL(15,2) NOT NULL DEFAULT 0 CHECK (min_order_amount >= 0),
    point_cost INTEGER CHECK (point_cost > 0),
    valid_days INTEGER CHECK (valid_days > 0),
    valid_from TIMESTAMP(6) WITHOUT TIME ZONE,
    valid_to TIMESTAMP(6) WITHOUT TIME ZONE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    updated_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    -- Giảm theo số tiền HOẶC theo %, không cả hai.
    CONSTRAINT chk_voucher_discount CHECK ((discount_amount IS NULL) <> (discount_percent IS NULL)),
    -- Mã công khai có voucher_code; mẫu phát vào ví có code_prefix.
    CONSTRAINT chk_voucher_code CHECK (
      (voucher_source = 'PUBLIC' AND voucher_code IS NOT NULL AND code_prefix IS NULL) OR
      (voucher_source <> 'PUBLIC' AND voucher_code IS NULL AND code_prefix IS NOT NULL)),
    CONSTRAINT chk_voucher_redeem_cost CHECK ((voucher_source = 'REDEEM') = (point_cost IS NOT NULL)),
    CONSTRAINT chk_voucher_period CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to > valid_from)
);
INSERT INTO hrmss.voucher (voucher_source, voucher_code, code_prefix, label, discount_amount, discount_percent, max_discount_amount, min_order_amount, point_cost) VALUES
  ('PUBLIC',            'THO20',   NULL,      'Giảm 20.000đ cho đơn từ 150.000đ',                       20000, NULL, NULL,   150000, NULL),
  ('PUBLIC',            'HRMSS10', NULL,      'Giảm 10% tối đa 50.000đ',                                NULL,  10,   50000,  0,      NULL),
  ('REDEEM',            NULL,      'DIEM20K', 'Giảm 20.000đ (đổi điểm)',                                20000, NULL, NULL,   0,      100),
  ('REDEEM',            NULL,      'DIEM50K', 'Giảm 50.000đ (đổi điểm)',                                50000, NULL, NULL,   0,      250),
  ('REDEEM',            NULL,      'DIEM15',  'Giảm 15% tối đa 100.000đ (đổi điểm)',                    NULL,  15,   100000, 0,      500),
  ('LATE_COMPENSATION', NULL,      'TRE20',   'Bồi thường thợ đến muộn · giảm 20% tối đa 100.000đ',     NULL,  20,   100000, 0,      NULL),
  ('LATE_COMPENSATION', NULL,      'TRE50',   'Bồi thường thợ đến muộn · giảm 50% NC tối đa 200.000đ',  NULL,  50,   200000, 0,      NULL),
  ('APOLOGY',           NULL,      'XINLOI',  'Xin lỗi đổi thợ · giảm 30.000đ',                         30000, NULL, NULL,   0,      NULL)
ON CONFLICT DO NOTHING;

-- Ví voucher của khách: mỗi mã phát riêng (DIEM20KAB12...) là một dòng.
CREATE TABLE IF NOT EXISTS hrmss.customer_voucher (
    customer_voucher_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (customer_voucher_id >= 0),
    customer_id BIGINT NOT NULL CHECK (customer_id >= 0) REFERENCES hrmss.customer(customer_id) ON DELETE CASCADE,
    voucher_id BIGINT NOT NULL CHECK (voucher_id >= 0) REFERENCES hrmss.voucher(voucher_id),
    voucher_code VARCHAR(50) NOT NULL UNIQUE CHECK (voucher_code ~ '^[A-Z0-9]+$'),
    voucher_status VARCHAR(20) NOT NULL DEFAULT 'AVAILABLE' CHECK (voucher_status IN ('AVAILABLE', 'USED', 'EXPIRED')),
    -- Đơn gây ra việc phát mã (bồi thường đến muộn / đổi thợ).
    source_request_id BIGINT CHECK (source_request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE SET NULL,
    used_request_id BIGINT CHECK (used_request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE SET NULL,
    issued_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    expires_at TIMESTAMP(6) WITHOUT TIME ZONE,
    used_at TIMESTAMP(6) WITHOUT TIME ZONE,
    CONSTRAINT chk_customer_voucher_used CHECK ((voucher_status = 'USED') = (used_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ix_customer_voucher_wallet ON hrmss.customer_voucher (customer_id, voucher_status);

-- Sổ điểm: mọi lần cộng/trừ điểm (hoàn thành đơn, đánh giá +20, đổi voucher, điều chỉnh).
CREATE TABLE IF NOT EXISTS hrmss.loyalty_point_transaction (
    point_transaction_id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY CHECK (point_transaction_id >= 0),
    customer_id BIGINT NOT NULL CHECK (customer_id >= 0) REFERENCES hrmss.customer(customer_id) ON DELETE CASCADE,
    reason_type VARCHAR(30) NOT NULL CHECK (reason_type IN ('ORDER_COMPLETED', 'REVIEW', 'REDEEM', 'ADJUSTMENT')),
    points_delta INTEGER NOT NULL CHECK (points_delta <> 0),
    title VARCHAR(255) NOT NULL,
    request_id BIGINT CHECK (request_id >= 0) REFERENCES hrmss.service_request(request_id) ON DELETE SET NULL,
    customer_voucher_id BIGINT CHECK (customer_voucher_id >= 0) REFERENCES hrmss.customer_voucher(customer_voucher_id) ON DELETE SET NULL,
    created_by BIGINT CHECK (created_by >= 0) REFERENCES hrmss.user_account(user_id) ON DELETE SET NULL,
    created_at TIMESTAMP(6) WITHOUT TIME ZONE NOT NULL DEFAULT (statement_timestamp() AT TIME ZONE 'UTC'),
    CONSTRAINT chk_point_sign CHECK (
      (reason_type IN ('ORDER_COMPLETED', 'REVIEW') AND points_delta > 0) OR
      (reason_type = 'REDEEM' AND points_delta < 0) OR
      reason_type = 'ADJUSTMENT')
);
CREATE INDEX IF NOT EXISTS ix_point_txn_customer ON hrmss.loyalty_point_transaction (customer_id, created_at DESC);
-- Mỗi đơn chỉ được cộng điểm hoàn thành 1 lần và điểm đánh giá 1 lần.
CREATE UNIQUE INDEX IF NOT EXISTS ux_point_txn_once_per_request
  ON hrmss.loyalty_point_transaction (request_id, reason_type)
  WHERE reason_type IN ('ORDER_COMPLETED', 'REVIEW') AND request_id IS NOT NULL;

-- Ghi sổ là cập nhật số dư. Điểm cộng tăng cả điểm xếp hạng;
-- điểm trừ chỉ giảm điểm dùng được. Số dư âm -> chk_customer_points chặn cả giao dịch.
CREATE OR REPLACE FUNCTION hrmss.trg_apply_point_transaction()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE hrmss.customer
     SET points = points + NEW.points_delta,
         lifetime_points = lifetime_points + GREATEST(NEW.points_delta, 0)
   WHERE customer_id = NEW.customer_id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_point_txn_apply ON hrmss.loyalty_point_transaction;
CREATE TRIGGER trg_point_txn_apply AFTER INSERT ON hrmss.loyalty_point_transaction
  FOR EACH ROW EXECUTE FUNCTION hrmss.trg_apply_point_transaction();

-- ==============================================================================
-- E + I + J. ĐƠN HÀNG: dữ liệu màn "Xác nhận đặt lịch" (Booking.js placeOrder)
-- ==============================================================================
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS preferred_time_end TIMESTAMP(0) WITHOUT TIME ZONE;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS site_condition VARCHAR(30);
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS preferred_technician_code VARCHAR(50);
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS preferred_payment_method VARCHAR(40);
-- Tiền tại lúc đặt (app: goods, productDiscount, comboDiscount, voucherDiscount, total).
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS goods_amount DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS product_discount_amount DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS combo_discount_amount DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS combo_label VARCHAR(100);
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS voucher_id BIGINT;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS customer_voucher_id BIGINT;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS voucher_code_snapshot VARCHAR(50);
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS voucher_discount_amount DECIMAL(15,2) NOT NULL DEFAULT 0;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS estimated_total DECIMAL(15,2) NOT NULL DEFAULT 0;
-- Hạng khách lúc đặt quyết định số ngày bảo hành và % giảm vật tư (store.js placeOrder).
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS customer_tier_code VARCHAR(20);
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS warranty_days INTEGER;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS tier_part_discount_percent DECIMAL(5,2) NOT NULL DEFAULT 0;
-- Thợ đến muộn (techPolicy.js assessLateness -> order.lateCompensation).
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS late_minutes INTEGER;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS late_tier VARCHAR(10);
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS late_compensation_percent DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE hrmss.service_request ADD COLUMN IF NOT EXISTS late_compensation_max DECIMAL(15,2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_request_voucher') THEN
    ALTER TABLE hrmss.service_request ADD CONSTRAINT fk_request_voucher
      FOREIGN KEY (voucher_id) REFERENCES hrmss.voucher(voucher_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_request_customer_voucher') THEN
    ALTER TABLE hrmss.service_request ADD CONSTRAINT fk_request_customer_voucher
      FOREIGN KEY (customer_voucher_id) REFERENCES hrmss.customer_voucher(customer_voucher_id) ON DELETE SET NULL;
  END IF;
END $$;

ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS chk_request_booking;
ALTER TABLE hrmss.service_request ADD CONSTRAINT chk_request_booking CHECK (
  (preferred_time_end IS NULL OR (preferred_time IS NOT NULL AND preferred_time_end > preferred_time))
  AND (site_condition IS NULL OR site_condition IN ('nha-pho', 'chung-cu', 'vi-tri-cao', 'van-phong'))
  AND (preferred_payment_method IS NULL OR preferred_payment_method IN
       ('CASH', 'BANK_TRANSFER', 'CARD_ATM', 'VNPAY', 'CARD_INTERNATIONAL', 'GOOGLE_PAY', 'APPLE_PAY', 'PAYOS'))
  AND goods_amount >= 0 AND product_discount_amount >= 0 AND combo_discount_amount >= 0
  AND voucher_discount_amount >= 0 AND estimated_total >= 0
  -- Chỉ dùng một nguồn voucher: mã công khai HOẶC mã trong ví.
  AND (voucher_id IS NULL OR customer_voucher_id IS NULL)
  AND (warranty_days IS NULL OR warranty_days > 0)
  AND tier_part_discount_percent BETWEEN 0 AND 100);
ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS chk_request_late;
ALTER TABLE hrmss.service_request ADD CONSTRAINT chk_request_late CHECK (
  (late_tier IS NULL AND late_minutes IS NULL) OR
  (late_tier IN ('soft', 'mid', 'severe') AND late_minutes IS NOT NULL AND late_minutes > 0));
ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS chk_request_late_comp;
ALTER TABLE hrmss.service_request ADD CONSTRAINT chk_request_late_comp CHECK (
  late_compensation_percent BETWEEN 0 AND 100
  AND (late_compensation_max IS NULL OR late_compensation_max >= 0));

-- Giỏ hàng có số lượng (app gửi { id, qty }); trước đây UNIQUE(request_id, service_id) buộc qty = 1.
ALTER TABLE hrmss.service_request_service ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 1;
ALTER TABLE hrmss.service_request_service ADD COLUMN IF NOT EXISTS list_price_snapshot DECIMAL(15,2);
ALTER TABLE hrmss.service_request_service DROP CONSTRAINT IF EXISTS chk_request_service_qty;
ALTER TABLE hrmss.service_request_service ADD CONSTRAINT chk_request_service_qty CHECK (
  quantity BETWEEN 1 AND 20 AND (list_price_snapshot IS NULL OR list_price_snapshot >= selected_price));

-- ==============================================================================
-- K. THỢ: khu vực làm việc
-- ==============================================================================
ALTER TABLE hrmss.user_information ADD COLUMN IF NOT EXISTS work_area VARCHAR(200);

-- ==============================================================================
-- L. KHÁC
-- ==============================================================================
-- Khách "Yêu cầu báo giá lại" (store.js respondQuote 'revise').
ALTER TABLE hrmss.quotation ADD COLUMN IF NOT EXISTS revision_note TEXT;
SELECT pg_temp.drop_column_checks('quotation', 'quotation_status', 'chk_quotation_status');
ALTER TABLE hrmss.quotation DROP CONSTRAINT IF EXISTS chk_quotation_status;
ALTER TABLE hrmss.quotation ADD CONSTRAINT chk_quotation_status CHECK (
  quotation_status IN ('DRAFT', 'SENT', 'REVISION_REQUESTED', 'APPROVED', 'REJECTED'));

-- Phương thức thanh toán của app (data.js PAYMENTS).
SELECT pg_temp.drop_column_checks('payment', 'payment_method', 'chk_payment_method');
ALTER TABLE hrmss.payment DROP CONSTRAINT IF EXISTS chk_payment_method;
ALTER TABLE hrmss.payment ADD CONSTRAINT chk_payment_method CHECK (payment_method IN
  ('CASH', 'BANK_TRANSFER', 'CARD_ATM', 'VNPAY', 'CARD_INTERNATIONAL', 'GOOGLE_PAY', 'APPLE_PAY', 'PAYOS'));

-- updated_at tự cập nhật cho các bảng mới có cột này.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['voucher'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_set_updated_at ON hrmss.%I;', t);
    EXECUTE format('CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON hrmss.%I FOR EACH ROW EXECUTE FUNCTION hrmss.hrmss_set_updated_at();', t);
  END LOOP;
END $$;

COMMIT;



-- ==============================================================================
-- KHỐI 9/15: database/migrations/20261111_append_only_logs.sql
-- Migration
-- ==============================================================================

-- ==============================================================================
-- HRMSS - Chặn sửa/xoá trực tiếp trên bảng nhật ký (chỉ được thêm mới)
--   repair_progress_update      : lịch sử tiến độ cho khách xem, cần giữ nguyên
--   loyalty_point_transaction   : sổ điểm khách (tạo ở 20261110, nên file này chạy sau 20261110)
-- (Bảng technician_reputation_event trước đây cũng ở danh sách này; đã bỏ ở 20261115.)
--
-- Vẫn cho phép thay đổi do FK ON DELETE CASCADE / SET NULL (ví dụ xoá đơn, xoá thợ):
-- các thao tác này chạy bên trong trigger RI nên pg_trigger_depth() > 1.
-- Điều chỉnh điểm thì thêm dòng mới (ADJUSTMENT), không sửa dòng cũ.
--
-- Rollback: DROP TRIGGER trg_append_only ON <bảng>; DROP FUNCTION hrmss.trg_block_log_mutation();
-- ==============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION hrmss.trg_block_log_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Bảng hrmss.% chỉ cho phép thêm mới, không được %', TG_TABLE_NAME, TG_OP;
END;
$$;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['repair_progress_update', 'loyalty_point_transaction'] LOOP
    IF to_regclass('hrmss.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_append_only ON hrmss.%I', t);
      EXECUTE format('CREATE TRIGGER trg_append_only BEFORE UPDATE OR DELETE ON hrmss.%I
                      FOR EACH ROW EXECUTE FUNCTION hrmss.trg_block_log_mutation()', t);
    END IF;
  END LOOP;
END $$;

COMMIT;



-- ==============================================================================
-- KHỐI 10/15: database/migrations/20261112_service_category_lucide_icon.sql
-- Migration
-- ==============================================================================

-- Danh mục dịch vụ có 3 cột icon:
--   icon       = TÊN icon trong thư viện Lucide dạng kebab-case (vd "snowflake", "house-plug").
--   type_icon  = mã icon riêng của app mobile (vd "may-lanh"), có thể NULL.
--   color_icon = màu icon dạng hex "#rrggbb", có thể NULL (FE dùng màu mặc định).
-- Giống thao tác đã làm trên DB VPS: cột type_icon cũ (đang chứa tên icon Lucide) đổi tên thành icon,
-- giữ nguyên giá trị; sau đó thêm cột type_icon mới, các dòng hiện có để NULL.
-- DB đã có cột icon (đã đổi tay hoặc tạo từ hrmss.sql mới) thì bỏ qua bước đổi tên.
-- Tên icon và định dạng màu được kiểm tra ở tầng API. Chạy lại nhiều lần không lỗi.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'hrmss' AND table_name = 'service_category' AND column_name = 'icon') THEN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'hrmss' AND table_name = 'service_category' AND column_name = 'type_icon') THEN
      ALTER TABLE hrmss.service_category RENAME COLUMN type_icon TO icon;
    ELSE
      ALTER TABLE hrmss.service_category ADD COLUMN icon character varying(50);
    END IF;
  END IF;
END $$;

ALTER TABLE hrmss.service_category ADD COLUMN IF NOT EXISTS type_icon character varying(50);
ALTER TABLE hrmss.service_category ADD COLUMN IF NOT EXISTS color_icon character varying(20);

COMMIT;



-- ==============================================================================
-- KHỐI 11/15: database/migrations/20261113_backfill_category_icon.sql
-- Migration
-- ==============================================================================

-- Sau 20261112 (đổi type_icon cũ thành icon): DB nào có type_icon cũ là MÃ ICON CỦA APP (may-lanh, may-giat...)
-- thì icon đang chứa mã app, không phải tên Lucide. Đổi icon sang tên Lucide tương ứng và trả mã app về
-- type_icon (chỉ khi type_icon còn NULL).
-- DB có icon đã là tên Lucide (vd VPS: snowflake, house-plug, droplets, zap, tv) không bị đổi gì.
-- Không dùng ID; chạy lại nhiều lần không đổi kết quả (lần sau icon không còn là mã app).
BEGIN;

UPDATE hrmss.service_category
SET type_icon = COALESCE(type_icon, icon),
  icon = CASE icon
    WHEN 'may-lanh' THEN 'air-vent'
    WHEN 'may-giat' THEN 'washing-machine'
    WHEN 'tu-lanh' THEN 'refrigerator'
    WHEN 'nuoc-nong' THEN 'heater'
    WHEN 'hut-mui' THEN 'cooking-pot'
    WHEN 'quat' THEN 'fan'
    WHEN 'loc-khong-khi' THEN 'wind'
  END,
  updated_at = statement_timestamp() AT TIME ZONE 'UTC'
WHERE icon IN ('may-lanh', 'may-giat', 'tu-lanh', 'nuoc-nong', 'hut-mui', 'quat', 'loc-khong-khi');

-- DB đã có cột icon từ trước (bước đổi tên bị bỏ qua) nên icon còn NULL trong khi type_icon là mã app.
UPDATE hrmss.service_category
SET icon = CASE type_icon
    WHEN 'may-lanh' THEN 'air-vent'
    WHEN 'may-giat' THEN 'washing-machine'
    WHEN 'tu-lanh' THEN 'refrigerator'
    WHEN 'nuoc-nong' THEN 'heater'
    WHEN 'hut-mui' THEN 'cooking-pot'
    WHEN 'quat' THEN 'fan'
    WHEN 'loc-khong-khi' THEN 'wind'
  END,
  updated_at = statement_timestamp() AT TIME ZONE 'UTC'
WHERE icon IS NULL
  AND type_icon IN ('may-lanh', 'may-giat', 'tu-lanh', 'nuoc-nong', 'hut-mui', 'quat', 'loc-khong-khi');

COMMIT;



-- ==============================================================================
-- KHỐI 12/15: database/migrations/20261114_drop_unused_app_tables.sql
-- Migration
-- ==============================================================================

-- Tối ưu theo appmobile mới nhất (48 -> 43 bảng): bỏ 5 bảng app không dùng.
--   request_message           : app đã bỏ chat khách - thợ (appmobile/src/components/order/OrderLive.js: ChatCard = () => null).
--   customer_favorite_service : app không có màn hình "yêu thích".
--   user_device_token         : app chưa có push notification (không cài expo-notifications).
--   loyalty_tier              : 4 hạng cố định -> hằng số backend/src/shared/constants/loyalty.js (khớp TIERS của app).
--   commission_policy         : 70% công / 15% hoa hồng vật tư -> hằng số cùng file trên (khớp techIncomeBreakdown của app).
-- service_request.customer_tier_code vẫn giữ (chụp hạng lúc đặt đơn); thay khóa ngoại bằng CHECK danh sách mã hạng.
--
-- CẢNH BÁO: lệnh xóa bảng không hoàn tác được. Backup trước khi chạy trên VPS:
--   docker exec hrmss-postgres pg_dump -U postgres -d hrmss -n hrmss > hrmss_backup_truoc_20261114.sql
-- Không dùng CASCADE: nếu còn đối tượng nào phụ thuộc ngoài dự kiến, lệnh sẽ báo lỗi và rollback toàn bộ.
-- Chạy lại nhiều lần không lỗi (IF EXISTS / IF NOT EXISTS).
BEGIN;

ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS fk_request_tier;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_request_customer_tier_code'
                   AND conrelid = 'hrmss.service_request'::regclass) THEN
    ALTER TABLE hrmss.service_request ADD CONSTRAINT chk_request_customer_tier_code
      CHECK (customer_tier_code IS NULL OR customer_tier_code IN ('member', 'silver', 'gold', 'diamond'));
  END IF;
END $$;

DROP TABLE IF EXISTS hrmss.request_message;
DROP TABLE IF EXISTS hrmss.customer_favorite_service;
DROP TABLE IF EXISTS hrmss.user_device_token;
DROP TABLE IF EXISTS hrmss.commission_policy;
DROP TABLE IF EXISTS hrmss.loyalty_tier;

COMMIT;



-- ==============================================================================
-- KHỐI 13/15: database/migrations/20261115_drop_reputation_device.sql
-- Migration
-- ==============================================================================

-- Theo appmobile mới nhất (43 -> 40 bảng): bỏ uy tín thợ và thiết bị của khách.
--   technician_reputation       : app bỏ điểm uy tín, khóa nhận việc và nút trực tuyến (commit b7c6060, bc43401).
--                                 Mức hài lòng của thợ tính từ customer_review (số sao).
--   technician_reputation_event : trễ giờ đã lưu ở service_request.late_minutes / late_tier,
--                                 trả việc đã lưu ở technician_assignment.end_reason / ended_at.
--   customer_device             : app không còn màn quản lý thiết bị.
-- Cột đi kèm:
--   technician_assignment.customer_qr_verified_at : app bỏ bước quét QR khách (commit f032e75).
--   service_request.device_id (+ fk_request_device) : trỏ tới customer_device.
--   user_location_state.is_online / online_changed_at : app bỏ nút bật/tắt trực tuyến.
--
-- CẢNH BÁO: lệnh xóa bảng / cột không hoàn tác được. Backup trước khi chạy trên VPS:
--   docker exec hrmss-postgres pg_dump -U postgres -d hrmss -n hrmss > hrmss_backup_truoc_20261115.sql
-- Không dùng CASCADE: nếu còn đối tượng nào phụ thuộc ngoài dự kiến, lệnh sẽ báo lỗi và rollback toàn bộ.
-- Chạy lại nhiều lần không lỗi (IF EXISTS).
BEGIN;

ALTER TABLE hrmss.service_request DROP CONSTRAINT IF EXISTS fk_request_device;
ALTER TABLE hrmss.service_request DROP COLUMN IF EXISTS device_id;
ALTER TABLE hrmss.technician_assignment DROP COLUMN IF EXISTS customer_qr_verified_at;
ALTER TABLE hrmss.user_location_state DROP COLUMN IF EXISTS is_online;
ALTER TABLE hrmss.user_location_state DROP COLUMN IF EXISTS online_changed_at;

DROP TABLE IF EXISTS hrmss.technician_reputation_event;
DROP TABLE IF EXISTS hrmss.technician_reputation;
DROP TABLE IF EXISTS hrmss.customer_device;
DROP FUNCTION IF EXISTS hrmss.trg_apply_reputation_event();

COMMIT;



-- ==============================================================================
-- KHỐI 14/15: database/migrations/20261116_apology_voucher_20k.sql
-- Migration
-- ==============================================================================

-- Mẫu voucher xin lỗi 20.000đ khi thợ trả việc sát giờ hẹn (app: techPolicy.js assessCancelAfterAccept,
-- mức "near" -> XINLOI 20.000đ; mức "onway" vẫn dùng mẫu XINLOI 30.000đ có sẵn ở 20261110).
-- Backend phát mã vào ví khách: technician-jobs.service.js releaseJob (RELEASE_VOUCHER_PREFIX).
-- Chỉ thêm 1 dòng, không đổi dòng cũ. Chạy lại nhiều lần không lỗi (ON CONFLICT DO NOTHING trên code_prefix UNIQUE).
BEGIN;

INSERT INTO hrmss.voucher (voucher_source, voucher_code, code_prefix, label, discount_amount, min_order_amount)
VALUES ('APOLOGY', NULL, 'XINLOI20', 'Xin lỗi đổi thợ · giảm 20.000đ', 20000, 0)
ON CONFLICT DO NOTHING;

COMMIT;



-- ==============================================================================
-- KHỐI 15/15: database/seed_master_data_final.sql
-- Dữ liệu mặc định (vai trò, quyền, chức danh, danh mục, dịch vụ, vật tư)
-- ==============================================================================

-- ==============================================================================
-- HRMSS (SEP490_G81) - DỮ LIỆU MẶC ĐỊNH (MASTER DATA)
--
-- Chỉ nạp dữ liệu danh mục hệ thống cần có sẵn để app/web chạy được:
--   role, permission, role_permission, position, service_category, service, material.
--   (voucher được nạp trong migration 20261110; hạng thành viên và tỷ lệ thu nhập thợ là hằng số trong backend/src/shared/constants/loyalty.js.)
-- KHÔNG nạp dữ liệu nghiệp vụ: user_account, customer, service_address, service_request,
--   báo giá, thanh toán... Các bảng này sinh ra khi người dùng thao tác chức năng
--   (đăng ký / ADMIN tạo nhân viên / đặt đơn...). ADMIN đầu tiên: npm run bootstrap:admin --workspace backend
--
-- An toàn với DB đang có dữ liệu: mọi INSERT dùng ON CONFLICT DO NOTHING (trùng khóa -> bỏ qua,
-- không ghi đè, không xóa). Danh mục/dịch vụ/vật tư khớp appmobile/src/data.js (dbId 1..28, vật tư 1..18).
-- Chạy SAU toàn bộ database/migrations/*.sql.
-- ==============================================================================

BEGIN;
SET LOCAL search_path = hrmss, public;

-- 1. Vai trò
INSERT INTO hrmss.role (role_id, role_code, role_name, description, is_internal) VALUES
(1, 'CUSTOMER',     'Khách hàng',          'Khách hàng sử dụng ứng dụng di động để đặt và theo dõi dịch vụ sửa chữa', FALSE),
(2, 'TECHNICIAN',   'Kỹ thuật viên',       'Thợ sửa chữa tiếp nhận và thực hiện công việc tại nhà khách hàng', TRUE),
(3, 'OFFICE_STAFF', 'Nhân viên văn phòng', 'Nhân viên tiếp nhận hotline, điều phối đơn, báo giá và quản lý thanh toán', TRUE),
(4, 'MANAGER',      'Quản lý vận hành',    'Giám sát điều phối, theo dõi tiến độ công việc, công nợ và báo cáo', TRUE),
(5, 'ADMIN',        'Quản trị viên',       'Quản trị hệ thống, danh mục, tài khoản nhân viên và cấu hình', TRUE)
ON CONFLICT DO NOTHING;

-- 2. Quyền
INSERT INTO hrmss.permission (permission_id, permission_code, description) VALUES
(1,  'profile.read.own',        'Read own profile'),
(2,  'profile.update.own',      'Update own profile, excluding credentials/status/role'),
(3,  'user.read.all',           'Read all accounts, excluding secrets'),
(4,  'user.create',             'Create staff accounts'),
(5,  'user.update',             'Manage account status and account fields'),
(6,  'user.role.assign',        'Assign existing roles'),
(7,  'role.read',               'Read roles'),
(8,  'permission.read',         'Read permission catalog'),
(9,  'role.permission.manage',  'Change role grants'),
(10, 'location.update.own',     'Publish own position subject to consent and shift checks'),
(11, 'location.read.all',       'View technician positions'),
(12, 'specialty.manage',        'Manage technician specialties'),
(13, 'shift.manage',            'Manage shifts'),
(14, 'schedule.manage',         'Manage schedules and assignments'),
(15, 'request.read.own',        'Read own customer requests'),
(16, 'request.create.own',      'Submit own customer requests'),
(17, 'request.update.assigned', 'Update work for assigned visits'),
(18, 'request.read.assigned',   'Read details for assigned visits'),
(19, 'request.manage',          'Manage all service requests'),
(20, 'report.read',             'Read operational and financial reports')
ON CONFLICT DO NOTHING;

-- 3. Gán quyền theo MÃ (không phụ thuộc id) — gồm cả quyền MANAGER của migration 20261106.
INSERT INTO hrmss.role_permission (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM (VALUES
  ('CUSTOMER', 'profile.read.own'), ('CUSTOMER', 'profile.update.own'),
  ('CUSTOMER', 'request.read.own'), ('CUSTOMER', 'request.create.own'),
  ('TECHNICIAN', 'profile.read.own'), ('TECHNICIAN', 'profile.update.own'), ('TECHNICIAN', 'location.update.own'),
  ('TECHNICIAN', 'request.update.assigned'), ('TECHNICIAN', 'request.read.assigned'),
  ('OFFICE_STAFF', 'profile.read.own'), ('OFFICE_STAFF', 'profile.update.own'),
  ('OFFICE_STAFF', 'request.manage'), ('OFFICE_STAFF', 'report.read'),
  ('MANAGER', 'profile.read.own'), ('MANAGER', 'profile.update.own'), ('MANAGER', 'user.read.all'),
  ('MANAGER', 'user.create'), ('MANAGER', 'user.update'), ('MANAGER', 'user.role.assign'),
  ('MANAGER', 'location.read.all'), ('MANAGER', 'shift.manage'), ('MANAGER', 'schedule.manage'),
  ('MANAGER', 'request.manage'), ('MANAGER', 'report.read'),
  ('ADMIN', 'profile.read.own'), ('ADMIN', 'profile.update.own'), ('ADMIN', 'user.read.all'),
  ('ADMIN', 'user.create'), ('ADMIN', 'user.update'), ('ADMIN', 'user.role.assign'),
  ('ADMIN', 'role.read'), ('ADMIN', 'permission.read'), ('ADMIN', 'role.permission.manage'),
  ('ADMIN', 'specialty.manage')
) AS g(role_code, permission_code)
JOIN hrmss.role r ON r.role_code = g.role_code
JOIN hrmss.permission p ON p.permission_code = g.permission_code
ON CONFLICT DO NOTHING;

-- 4. Chức danh
INSERT INTO hrmss."position" (position_id, name, description, default_salary, is_active) VALUES
(1, 'Kỹ thuật viên Điện lạnh',        'Chuyên viên kỹ thuật sửa chữa bảo dưỡng điều hòa, tủ lạnh, máy làm mát', 9500000.00, TRUE),
(2, 'Kỹ thuật viên Thiết bị gia dụng', 'Chuyên viên sửa chữa máy giặt, máy sấy, lò vi sóng, bếp từ', 9000000.00, TRUE),
(3, 'Kỹ thuật viên Cấp thoát nước',    'Chuyên viên sửa chữa đường ống nước nóng lạnh, thiết bị vệ sinh', 8500000.00, TRUE),
(4, 'Nhân viên Trực tổng đài & CSKH',  'Tiếp nhận yêu cầu dịch vụ qua Hotline/Zalo và hỗ trợ khách hàng', 7500000.00, TRUE),
(5, 'Điều phối viên dịch vụ',          'Theo dõi lịch hẹn, phân công và sắp xếp thợ đến nhà khách hàng', 8000000.00, TRUE),
(6, 'Kế toán dịch vụ & Công nợ',       'Đối soát thanh toán, theo dõi hóa đơn và công nợ khách hàng', 8500000.00, TRUE),
(7, 'Trưởng phòng Vận hành',           'Quản lý toàn bộ tiến độ công việc, chất lượng dịch vụ và nhân sự thợ', 15000000.00, TRUE),
(8, 'Quản trị viên Hệ thống',          'Quản trị kỹ thuật, phân quyền và giám sát hệ thống HRMSS', 16000000.00, TRUE)
ON CONFLICT DO NOTHING;

-- 5. Danh mục dịch vụ (appmobile CATEGORIES; type_icon = mã icon của app, icon = tên icon Lucide)
INSERT INTO hrmss.service_category (category_id, category_name, description, type_icon, icon, is_active) VALUES
(1, 'Máy lạnh',               'Vệ sinh, sạc gas, sửa chữa và bảo dưỡng định kỳ máy lạnh treo tường, âm trần, tủ đứng', 'may-lanh', 'air-vent', TRUE),
(2, 'Máy giặt/sấy',           'Vệ sinh lồng giặt cửa trên, cửa trước, sửa chữa và bảo dưỡng máy giặt quần áo', 'may-giat', 'washing-machine', TRUE),
(3, 'Tủ lạnh',                'Vệ sinh, khử khuẩn và sửa chữa tủ lạnh gia đình, tủ lạnh side-by-side', 'tu-lanh', 'refrigerator', TRUE),
(4, 'Máy nước nóng/Bồn nước', 'Vệ sinh bình nước nóng, bình năng lượng mặt trời và bồn nước sinh hoạt', 'nuoc-nong', 'heater', TRUE),
(5, 'Máy hút mùi/khói',       'Vệ sinh lưới lọc mỡ và bảo dưỡng máy hút mùi nhà bếp', 'hut-mui', 'cooking-pot', TRUE),
(6, 'Quạt điều hòa/nước',     'Vệ sinh quạt điều hòa hơi nước, quạt đứng và quạt treo tường', 'quat', 'fan', TRUE),
(7, 'Máy lọc không khí',      'Vệ sinh màng lọc và bảo dưỡng máy lọc không khí gia đình', 'loc-khong-khi', 'wind', TRUE)
ON CONFLICT DO NOTHING;

-- 6. Dịch vụ (appmobile SERVICES + REPAIR_SERVICES + LIFETIME_SERVICES, dbId 1..28).
-- Chỉ chèn khi danh mục tương ứng tồn tại (DB cũ có thể khác danh mục).
INSERT INTO hrmss.service (service_id, category_id, service_name, description, base_price, is_active)
SELECT v.service_id, v.category_id, v.service_name, v.description, v.base_price, TRUE
FROM (VALUES
  (1,  1, 'Vệ sinh máy lạnh từ 1-2.5 HP',                    'Mã App: vs-ml-1 | Giá cũ: 200.000đ | BH 60 ngày',            180000.00),
  (2,  1, 'Vệ sinh Máy lạnh Âm Trần',                        'Mã App: vs-ml-am-tran | Giá cũ: 600.000đ | BH 60 ngày',      480000.00),
  (3,  1, 'Sạc gas R410 - R32 (Inverter) máy lạnh 1HP...',   'Mã App: gas-410-1hp | BH 60 ngày',                           850000.00),
  (4,  1, 'Vệ sinh Máy lạnh Tủ Đứng',                        'Mã App: vs-ml-tu-dung | Giá cũ: 600.000đ | BH 60 ngày',      480000.00),
  (5,  1, 'Sạc gas R410 - R32 (Inverter) máy lạnh 2H...',    'Mã App: gas-410-2hp | BH 60 ngày',                           1150000.00),
  (6,  1, 'Sạc gas R22 (Mono) máy lạnh 1-1.5 HP',            'Mã App: gas-r22-1hp | BH 60 ngày',                           700000.00),
  (7,  1, 'Vệ sinh chuyên sâu máy lạnh treo tường 1-2,5 HP', 'Mã App: vs-ml-chuyen-sau | Giá cũ: 750.000đ | BH 60 ngày',   600000.00),
  (8,  1, 'Sạc gas R22 (Mono) máy lạnh 2HP-2.5HP',           'Mã App: gas-r22-2hp | BH 60 ngày',                           850000.00),
  (9,  2, 'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trên',               'Mã App: vs-mg-tren | Giá cũ: 420.000đ | BH 60 ngày',         357000.00),
  (10, 2, 'Dịch Vụ Vệ Sinh Máy Giặt Cửa Trước',              'Mã App: vs-mg-truoc | Giá cũ: 650.000đ | BH 60 ngày',        552500.00),
  (11, 2, 'Dịch Vụ Vệ Sinh Máy Giặt Quần Áo',                'Mã App: vs-mg-quan-ao | Giá cũ: 420.000đ | BH 60 ngày',      357000.00),
  (12, 3, 'Vệ sinh Tủ lạnh ≤ 300 lít',                       'Mã App: vs-tl-300 | Giá cũ: 275.000đ | BH 60 ngày',          247500.00),
  (13, 3, 'Vệ sinh Tủ lạnh side-by-side',                    'Mã App: vs-tl-side | Giá cũ: 500.000đ | BH 60 ngày',         450000.00),
  (14, 3, 'Vệ sinh Tủ lạnh > 300 lít',                       'Mã App: vs-tl-tren300 | Giá cũ: 350.000đ | BH 60 ngày',      315000.00),
  (15, 4, 'Vệ sinh Bình nước nóng',                          'Mã App: vs-bnn | BH 60 ngày',                                250000.00),
  (16, 4, 'Vệ sinh Bình năng lượng mặt trời ≤ 300 lít',      'Mã App: vs-nlmt-300 | BH 60 ngày',                           700000.00),
  (17, 4, 'Vệ sinh Bình năng lượng mặt trời > 300 lít',      'Mã App: vs-nlmt-tren300 | BH 60 ngày',                       900000.00),
  (18, 4, 'Vệ sinh bồn nước từ 2500 đến 5000 lít',           'Mã App: vs-bon-2500 | Giá cũ: 750.000đ | BH 60 ngày',        525000.00),
  (19, 4, 'Vệ sinh bồn nước dưới 2500 lít',                  'Mã App: vs-bon-duoi | Giá cũ: 550.000đ | BH 60 ngày',        385000.00),
  (20, 5, 'Vệ sinh Máy hút mùi',                             'Mã App: vs-hut-mui | BH 60 ngày',                            350000.00),
  (21, 6, 'Vệ sinh Quạt điều hòa',                           'Mã App: vs-quat-dh | Giá cũ: 200.000đ | BH 60 ngày',         180000.00),
  (22, 6, 'Vệ sinh Quạt đứng/treo tường',                    'Mã App: vs-quat-dung | BH 60 ngày',                          150000.00),
  (23, 7, 'Vệ sinh Máy lọc không khí',                       'Mã App: vs-loc-kk | BH 60 ngày',                             250000.00),
  (24, 1, 'Kiểm tra / sửa máy lạnh không lạnh',              'Mã App: sc-ml | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày', 200000.00),
  (25, 2, 'Kiểm tra / sửa máy giặt không vắt',               'Mã App: sc-mg | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày', 200000.00),
  (26, 3, 'Kiểm tra / sửa tủ lạnh kém lạnh',                 'Mã App: sc-tl | Phí kiểm tra & chẩn đoán tại nhà | BH 60 ngày', 200000.00),
  (27, 1, 'Gói bảo dưỡng trọn đời máy lạnh treo tường',      'Mã App: td-ml | Gói bảo dưỡng định kỳ | BH 60 ngày',         1200000.00),
  (28, 2, 'Gói bảo dưỡng trọn đời máy giặt',                 'Mã App: td-mg | Gói bảo dưỡng định kỳ | BH 60 ngày',         900000.00)
) AS v(service_id, category_id, service_name, description, base_price)
WHERE EXISTS (SELECT 1 FROM hrmss.service_category c WHERE c.category_id = v.category_id)
ON CONFLICT DO NOTHING;

-- 7. Vật tư (appmobile MATERIALS, id 1..18)
INSERT INTO hrmss.material (material_id, material_name, unit_of_measure) VALUES
(1,  'Gas R32',                       'kg'),
(2,  'Gas R410A',                     'kg'),
(3,  'Gas R22',                       'kg'),
(4,  'Tụ điện block máy lạnh',        'cái'),
(5,  'Ống đồng + bảo ôn',             'm'),
(6,  'Ống thoát nước',                'm'),
(7,  'Van xả máy giặt',               'cái'),
(8,  'Dây curoa máy giặt',            'sợi'),
(9,  'Bơm xả máy giặt cửa trước',     'cái'),
(10, 'Gioăng cửa tủ lạnh',            'bộ'),
(11, 'Rơ-le khởi động tủ lạnh',       'cái'),
(12, 'Cảm biến nhiệt tủ lạnh',        'cái'),
(13, 'Thanh nhiệt bình nóng lạnh',    'cái'),
(14, 'Thanh magie chống cặn',         'cái'),
(15, 'Lưới lọc máy hút mùi',          'tấm'),
(16, 'Màng lọc HEPA',                 'tấm'),
(17, 'Dung dịch vệ sinh chuyên dụng', 'chai'),
(18, 'Dây điện + CB',                 'bộ')
ON CONFLICT DO NOTHING;

-- 8. Bộ đếm id: đẩy lên ít nhất bằng id lớn nhất (không bao giờ kéo lùi) để bản ghi tạo từ app không trùng id.
DO $$
DECLARE t record; seq text; mx bigint;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('role', 'role_id'), ('permission', 'permission_id'), ('position', 'position_id'),
    ('service_category', 'category_id'), ('service', 'service_id'), ('material', 'material_id'),
    ('voucher', 'voucher_id')) AS x(tbl, col)
  LOOP
    seq := pg_get_serial_sequence(format('hrmss.%I', t.tbl), t.col);
    CONTINUE WHEN seq IS NULL;
    EXECUTE format('SELECT max(%I) FROM hrmss.%I', t.col, t.tbl) INTO mx;
    IF mx IS NOT NULL THEN
      EXECUTE format('SELECT setval(%L, GREATEST(%s, (SELECT last_value FROM %s)))', seq, mx, seq);
    END IF;
  END LOOP;
END $$;

COMMIT;


-- ==============================================================================
-- KIỂM TRA SAU KHI CHẠY (mong đợi 40 bảng)
-- ==============================================================================
SELECT count(*) AS so_bang FROM information_schema.tables WHERE table_schema = 'hrmss' AND table_type = 'BASE TABLE';
