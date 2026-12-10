import { DataTypes } from "sequelize";
import { sequelize } from "../config/sequelize.js";
import { realtimeHub } from "../shared/realtime/realtime-hub.js";
import { toId } from "../shared/utils/format.js";

// Bộ nhớ đệm: mỗi kết nối DB chỉ khai báo model 1 lần rồi dùng lại.
// WeakMap: kết nối nào bị bỏ đi (vd. kết nối tạm trong test) thì bộ model của nó tự được dọn khỏi bộ nhớ.
const registry = new WeakMap();
// Khai báo kiểu dữ liệu và quan hệ theo schema hiện có; DB vẫn quản lý identity, default và trigger.
// Lưu ý: mỗi instance Sequelize chỉ định nghĩa model 1 lần (cache trong registry), gọi lại trả cùng bộ model.
export function getModels(database = sequelize) {
  if (registry.has(database)) return registry.get(database);
  // Cột khóa BIGINT; autoIncrement = true khi DB tự sinh (identity).
  const id = (autoIncrement = false) => ({
    type: DataTypes.BIGINT,
    primaryKey: true,
    autoIncrement,
  });
  const times = { created_at: DataTypes.DATE, updated_at: DataTypes.DATE };
  const Role = database.define("role", {
    role_id: id(true),
    role_code: DataTypes.STRING(40),
    role_name: DataTypes.STRING(100),
    description: DataTypes.TEXT,
    is_internal: DataTypes.BOOLEAN,
    ...times,
  });
  const Permission = database.define("permission", {
    permission_id: id(true),
    permission_code: DataTypes.STRING(100),
    description: DataTypes.TEXT,
    ...times,
  });
  const RolePermission = database.define("role_permission", {
    role_id: id(),
    permission_id: id(),
    ...times,
  });
  // Menu động cho sidebar web (bảng hrmss.menu trong database/schema.sql).
  const Menu = database.define("menu", {
    menu_id: id(true),
    menu_key: DataTypes.STRING(50),
    parent_id: DataTypes.BIGINT,
    type: DataTypes.STRING(20),
    title: DataTypes.STRING(100),
    path: DataTypes.STRING(255),
    icon: DataTypes.STRING(100),
    badge: DataTypes.STRING(30),
    badge_variant: DataTypes.STRING(20),
    permission_id: DataTypes.BIGINT,
    sort_order: DataTypes.SMALLINT,
    is_active: DataTypes.BOOLEAN,
    is_external: DataTypes.BOOLEAN,
    is_collapse: DataTypes.BOOLEAN,
    collapse_title: DataTypes.STRING(50),
    expand_title: DataTypes.STRING(50),
    created_by: DataTypes.BIGINT,
    updated_by: DataTypes.BIGINT,
    ...times,
  });
  const Position = database.define("position", {
    position_id: id(true),
    name: DataTypes.STRING(100),
    description: DataTypes.TEXT,
    default_salary: DataTypes.DECIMAL(12, 2),
    is_active: DataTypes.BOOLEAN,
    // Role mà chức vụ thuộc về; NULL = chưa gắn, dùng cho role nào cũng được.
    role_id: DataTypes.BIGINT,
    ...times,
  });
  const UserAccount = database.define(
    "user_account",
    {
      user_id: id(true),
      role_id: DataTypes.BIGINT,
      username: DataTypes.STRING(100),
      email: DataTypes.STRING(254),
      password_hash: DataTypes.STRING(255),
      account_status: DataTypes.STRING(30),
      employee_code: DataTypes.STRING(50),
      last_login_at: DataTypes.DATE,
      email_verified: DataTypes.BOOLEAN,
      failed_login_attempts: DataTypes.INTEGER,
      locked_until: DataTypes.DATE,
      ...times,
    },
    { defaultScope: { attributes: { exclude: ["password_hash"] } } },
  );
  const UserInformation = database.define("user_information", {
    user_id: id(),
    full_name: DataTypes.STRING(200),
    address: DataTypes.TEXT,
    phone: DataTypes.STRING(30),
    ava_storage_reference: DataTypes.STRING(255),
    position_id: DataTypes.BIGINT,
    department: DataTypes.STRING(100),
    hire_date: DataTypes.DATEONLY,
    employment_status: DataTypes.STRING(30),
    id_card_number: DataTypes.STRING(30),
    date_of_birth: DataTypes.DATEONLY,
    bank_account: DataTypes.STRING(50),
    bank_name: DataTypes.STRING(100),
    notes: DataTypes.TEXT,
    // Khu vực làm việc của thợ (app Thợ: techProfile.area).
    work_area: DataTypes.STRING(200),
    // Thợ bật / tắt nhận việc (schema PHẦN 23); tắt thì không được tự gán, không nhận thông báo việc mới.
    is_accepting_jobs: DataTypes.BOOLEAN,
    ...times,
  });
  const UserLocationState = database.define(
    "user_location_state",
    {
      user_id: id(),
      location_sharing_enabled: DataTypes.BOOLEAN,
      latitude: DataTypes.DECIMAL(10, 7),
      longitude: DataTypes.DECIMAL(10, 7),
      location_accuracy: DataTypes.DECIMAL(10, 2),
      location_recorded_at: DataTypes.DATE,
      location_received_at: DataTypes.DATE,
      location_session_expires_at: DataTypes.DATE,
      location_state_version: DataTypes.BIGINT,
      ...times,
    },
    { defaultScope: { attributes: ["user_id", "created_at", "updated_at"] } },
  );
  const ServiceCategory = database.define("service_category", {
    category_id: id(true),
    category_name: DataTypes.STRING(200),
    description: DataTypes.TEXT,
    is_active: DataTypes.BOOLEAN,
    type_icon: DataTypes.STRING(50),
    // Tên icon Lucide (kebab-case) và màu icon hex.
    icon: DataTypes.STRING(50),
    color_icon: DataTypes.STRING(20),
    ...times,
  });
  const Service = database.define("service", {
    service_id: id(true),
    category_id: DataTypes.BIGINT,
    service_name: DataTypes.STRING(200),
    description: DataTypes.TEXT,
    base_price: DataTypes.DECIMAL(15, 2),
    is_active: DataTypes.BOOLEAN,
    // Số ngày bảo hành của dịch vụ; NULL = dịch vụ không có bảo hành (schema.sql phần 29).
    warranty_days: DataTypes.INTEGER,
    ...times,
  });
  // Ảnh dịch vụ (migration 20261115_service_image.sql); file nằm trong UPLOAD_DIR trên VPS.
  const ServiceImage = database.define("service_image", {
    image_id: id(true),
    service_id: DataTypes.BIGINT,
    storage_key: DataTypes.STRING(255),
    original_file_name: DataTypes.STRING(255),
    mime_type: DataTypes.STRING(50),
    file_size: DataTypes.INTEGER,
    width: DataTypes.INTEGER,
    height: DataTypes.INTEGER,
    sort_order: DataTypes.INTEGER,
    is_primary: DataTypes.BOOLEAN,
    uploaded_by: DataTypes.BIGINT,
    created_at: DataTypes.DATE,
  });
  // Khóa chính kép (technician_id, category_id); maintained_by là ADMIN gán gần nhất.
  const TechnicianSpecialty = database.define("technician_specialty", {
    technician_id: id(),
    category_id: id(),
    maintained_by: DataTypes.BIGINT,
    ...times,
  });

  // Phân hệ Khách hàng & Sổ địa chỉ
  const Customer = database.define("customer", {
    customer_id: id(true),
    user_id: DataTypes.BIGINT,
    customer_name: DataTypes.STRING(200),
    phone: DataTypes.STRING(30),
    email: DataTypes.STRING(254),
    notes: DataTypes.TEXT,
    // Số dư điểm do trigger trg_apply_point_transaction cập nhật; không ghi trực tiếp.
    points: DataTypes.INTEGER,
    lifetime_points: DataTypes.INTEGER,
    ...times,
  });
  const ServiceAddress = database.define("service_address", {
    address_id: id(true),
    customer_id: DataTypes.BIGINT,
    address_text: DataTypes.TEXT,
    contact_name: DataTypes.STRING(200),
    contact_phone: DataTypes.STRING(30),
    is_default: DataTypes.BOOLEAN,
    // Mã phường/xã Hà Nội sau sáp nhập (migration 20261118); NULL = địa chỉ nhập tự do trước đó.
    ward_code: DataTypes.INTEGER,
    // Tọa độ do app khách gửi (schema PHẦN 20); NULL = chưa có.
    latitude: DataTypes.DECIMAL(10, 7),
    longitude: DataTypes.DECIMAL(10, 7),
    ...times,
  });

  // Phân hệ Yêu cầu dịch vụ & Lịch sử
  const ServiceRequest = database.define("service_request", {
    request_id: id(true),
    request_code: DataTypes.STRING(50),
    customer_id: DataTypes.BIGINT,
    created_by: DataTypes.BIGINT,
    request_type: DataTypes.STRING(20),
    original_request_id: DataTypes.BIGINT,
    problem_description: DataTypes.TEXT,
    service_address_snapshot: DataTypes.TEXT,
    contact_name_snapshot: DataTypes.STRING(200),
    contact_phone_snapshot: DataTypes.STRING(30),
    preferred_time: DataTypes.DATE,
    request_status: DataTypes.STRING(40),
    payment_due_date: DataTypes.DATEONLY,
    warranty_start_date: DataTypes.DATEONLY,
    warranty_end_date: DataTypes.DATEONLY,
    // Có giá trị = đơn được mở cho thợ tự nhận (giao việc 2 chế độ).
    opened_to_technicians_at: DataTypes.DATE,
    // Nguồn tạo đơn APP / HOTLINE / REWORK và mốc đã báo văn phòng "chưa có thợ nhận" (schema PHẦN 24).
    request_source: DataTypes.STRING(20),
    unassigned_alerted_at: DataTypes.DATE,
    // Màn "Xác nhận đặt lịch" của app (migration 20261110).
    preferred_time_end: DataTypes.DATE,
    site_condition: DataTypes.STRING(30),
    preferred_technician_code: DataTypes.STRING(50),
    preferred_payment_method: DataTypes.STRING(40),
    goods_amount: DataTypes.DECIMAL(15, 2),
    product_discount_amount: DataTypes.DECIMAL(15, 2),
    combo_discount_amount: DataTypes.DECIMAL(15, 2),
    combo_label: DataTypes.STRING(100),
    voucher_id: DataTypes.BIGINT,
    customer_voucher_id: DataTypes.BIGINT,
    voucher_code_snapshot: DataTypes.STRING(50),
    voucher_discount_amount: DataTypes.DECIMAL(15, 2),
    estimated_total: DataTypes.DECIMAL(15, 2),
    customer_tier_code: DataTypes.STRING(20),
    warranty_days: DataTypes.INTEGER,
    tier_part_discount_percent: DataTypes.DECIMAL(5, 2),
    late_minutes: DataTypes.INTEGER,
    late_tier: DataTypes.STRING(10),
    late_compensation_percent: DataTypes.DECIMAL(5, 2),
    late_compensation_max: DataTypes.DECIMAL(15, 2),
    // Đơn bảo hành thợ xác định ngoài bảo hành (migration 20261117) -> tính tiền như đơn thường.
    out_of_warranty_at: DataTypes.DATE,
    out_of_warranty_reason: DataTypes.TEXT,
    // Bảo hành 2 giai đoạn (schema 26/11/2026): hạng + số ngày + ngày hết hạn của giai đoạn 2 (hỗ trợ thành viên),
    // ghi khi nghiệm thu PASSED; warranty_kind của đơn bảo hành: REWORK_FREE | FOLLOW_UP_INSPECTION.
    membership_tier_code: DataTypes.STRING(20),
    membership_support_days: DataTypes.INTEGER,
    membership_support_end_date: DataTypes.DATEONLY,
    warranty_kind: DataTypes.STRING(20),
    // Số tiền cuối của hóa đơn, billing chốt khi nghiệm thu hoàn tất (schema 10/12/2026; báo cáo doanh thu).
    final_bill_amount: DataTypes.DECIMAL(15, 2),
    // Tọa độ nhà khách chụp lúc đặt (schema PHẦN 20), dùng kiểm tra bán kính check-in.
    service_latitude: DataTypes.DECIMAL(10, 7),
    service_longitude: DataTypes.DECIMAL(10, 7),
    ...times,
  });
  const ServiceRequestService = database.define("service_request_service", {
    request_service_id: id(true),
    request_id: DataTypes.BIGINT,
    service_id: DataTypes.BIGINT,
    service_name_snapshot: DataTypes.STRING(200),
    selected_price: DataTypes.DECIMAL(15, 2),
    quantity: DataTypes.INTEGER,
    list_price_snapshot: DataTypes.DECIMAL(15, 2),
    notes: DataTypes.TEXT,
    ...times,
  });
  const RequestStatusHistory = database.define("request_status_history", {
    history_id: id(true),
    request_id: DataTypes.BIGINT,
    changed_by: DataTypes.BIGINT,
    previous_status: DataTypes.STRING(40),
    new_status: DataTypes.STRING(40),
    reason: DataTypes.TEXT,
    changed_at: DataTypes.DATE,
    created_at: DataTypes.DATE,
  });
  // Mọi lần đổi trạng thái đơn đều ghi 1 dòng lịch sử -> phát realtime tại đây cho đủ mọi luồng
  // (đặt đơn, gán thợ, thợ làm việc, thanh toán, hủy, scheduler...). Chỉ phát sau khi commit.
  RequestStatusHistory.addHook("afterCreate", (row, options) => {
    const payload = {
      request_id: toId(row.request_id),
      previous_status: row.previous_status ?? null,
      new_status: row.new_status,
      changed_at: new Date(row.changed_at ?? row.created_at ?? Date.now()).toISOString(),
    };
    realtimeHub.toRequest(row.request_id, "request:status", payload, options);
    realtimeHub.toOffice("request:status", payload, options);
  });
  const RepairVisit = database.define("repair_visit", {
    visit_id: id(true),
    request_id: DataTypes.BIGINT,
    visit_number: DataTypes.BIGINT,
    scheduled_start: DataTypes.DATE,
    scheduled_end: DataTypes.DATE,
    visit_status: DataTypes.STRING(40),
    follow_up_reason: DataTypes.TEXT,
    remaining_work: DataTypes.TEXT,
    work_performed: DataTypes.TEXT,
    testing_result: DataTypes.TEXT,
    handover_result: DataTypes.TEXT,
    // Hoàn tất kỹ thuật toàn visit và đề nghị kéo dài gần nhất (RP3 RepairVisit).
    technical_completed_at: DataTypes.DATE,
    extension_requested_by: DataTypes.BIGINT,
    extension_requested_at: DataTypes.DATE,
    proposed_end: DataTypes.DATE,
    extension_reason: DataTypes.TEXT,
    extension_status: DataTypes.STRING(20),
    extension_decided_by: DataTypes.BIGINT,
    extension_decided_at: DataTypes.DATE,
    extension_decision_notes: DataTypes.TEXT,
    safety_checklist: DataTypes.JSONB,
    customer_signature: DataTypes.TEXT,
    ...times,
  });

  // Phân hệ Điều phối thợ & Chẩn đoán hiện trường
  const TechnicianAssignment = database.define("technician_assignment", {
    assignment_id: id(true),
    visit_id: DataTypes.BIGINT,
    technician_id: DataTypes.BIGINT,
    // ended_at = kết thúc hành chính (đổi/hủy thợ); completed_at = thợ tự xác nhận xong phần việc (RP3).
    assigned_by: DataTypes.BIGINT,
    assigned_at: DataTypes.DATE,
    ended_at: DataTypes.DATE,
    assignment_status: DataTypes.STRING(40),
    notes: DataTypes.TEXT,
    planned_start: DataTypes.DATE,
    planned_end: DataTypes.DATE,
    started_at: DataTypes.DATE,
    completed_at: DataTypes.DATE,
    completion_note: DataTypes.TEXT,
    // MANAGER = Manager phân công; SELF_ACCEPT = thợ tự nhận đơn được mở trên app.
    assignment_source: DataTypes.STRING(20),
    // LEAD = thợ chính; SUPPORT = thợ phụ, làm các danh mục trong support_category_ids.
    assignment_role: DataTypes.STRING(10),
    support_category_ids: DataTypes.ARRAY(DataTypes.BIGINT),
    end_reason: DataTypes.TEXT,
    // Hành trình từng thợ: xuất phát -> đến nơi (check-in GPS).
    travel_started_at: DataTypes.DATE,
    arrived_at: DataTypes.DATE,
    arrival_confirmation_requested_at: DataTypes.DATE,
    check_in_latitude: DataTypes.DECIMAL(10, 7),
    check_in_longitude: DataTypes.DECIMAL(10, 7),
    check_in_accuracy: DataTypes.DECIMAL(10, 2),
    // Tác vụ định kỳ đã báo "quá giờ hẹn thợ chưa xuất phát" (schema PHẦN 24).
    late_alerted_at: DataTypes.DATE,
    ...times,
  });
  const Diagnosis = database.define("diagnosis", {
    diagnosis_id: id(true),
    visit_id: DataTypes.BIGINT,
    recorded_by: DataTypes.BIGINT,
    symptoms: DataTypes.TEXT,
    findings: DataTypes.TEXT,
    repair_recommendation: DataTypes.TEXT,
    recorded_at: DataTypes.DATE,
    ...times,
  });
  const Material = database.define("material", {
    material_id: id(true),
    material_name: DataTypes.STRING(200),
    unit_of_measure: DataTypes.STRING(50),
    unit_price: DataTypes.DECIMAL(12, 2),
    // Số ngày bảo hành vật tư HRMSS; NULL = vật tư tiêu hao (schema PHẦN 33).
    warranty_days: DataTypes.INTEGER,
    ...times,
  });
  const MaterialUsage = database.define("material_usage", {
    usage_id: id(true),
    visit_id: DataTypes.BIGINT,
    material_id: DataTypes.BIGINT,
    recorded_by: DataTypes.BIGINT,
    used_quantity: DataTypes.DECIMAL(12, 3),
    notes: DataTypes.TEXT,
    recorded_at: DataTypes.DATE,
    ...times,
  });
  const Quotation = database.define("quotation", {
    quotation_id: id(true),
    quotation_code: DataTypes.STRING(50),
    request_id: DataTypes.BIGINT,
    created_by: DataTypes.BIGINT,
    quotation_type: DataTypes.STRING(30),
    quotation_status: DataTypes.STRING(30),
    total_amount: DataTypes.DECIMAL(15, 2),
    sent_at: DataTypes.DATE,
    customer_decision: DataTypes.STRING(20),
    decided_at: DataTypes.DATE,
    decision_method: DataTypes.STRING(30),
    decision_recorded_by: DataTypes.BIGINT,
    rejection_reason: DataTypes.TEXT,
    // Khách bấm "Yêu cầu báo giá lại" (quotation_status = REVISION_REQUESTED).
    revision_note: DataTypes.TEXT,
    // Tác vụ định kỳ đã nhắc khách trả lời báo giá (schema PHẦN 24).
    reminded_at: DataTypes.DATE,
    ...times,
  });
  const QuotationItem = database.define("quotation_item", {
    quotation_item_id: id(true),
    quotation_id: DataTypes.BIGINT,
    request_service_id: DataTypes.BIGINT,
    material_id: DataTypes.BIGINT,
    item_type: DataTypes.STRING(30),
    description_snapshot: DataTypes.STRING(255),
    quantity: DataTypes.DECIMAL(12, 3),
    unit_price: DataTypes.DECIMAL(15, 2),
    // Linh kiện thợ mua ngoài (khách duyệt trong báo giá) và ảnh biên lai mua hàng (schema PHẦN 25).
    is_external_purchase: DataTypes.BOOLEAN,
    receipt_attachment_id: DataTypes.BIGINT,
    ...times,
  });
  // Bảo hành linh kiện của dòng báo giá (schema PHẦN 33): PENDING -> ACTIVE (nghiệm thu PASSED) -> REPLACED / VOID.
  const MaterialWarranty = database.define("material_warranty", {
    material_warranty_id: id(true),
    request_id: DataTypes.BIGINT,
    quotation_item_id: DataTypes.BIGINT,
    material_id: DataTypes.BIGINT,
    serial_number: DataTypes.STRING(100),
    external_warranty_code: DataTypes.STRING(100),
    // Mã bảo hành tự sinh cho linh kiện mua ngoài (BHLK-<mã đơn>[-n]); vật tư HRMSS = NULL.
    warranty_code: DataTypes.STRING(100),
    warranty_days: DataTypes.INTEGER,
    warranty_start_date: DataTypes.DATEONLY,
    warranty_end_date: DataTypes.DATEONLY,
    warranty_status: DataTypes.STRING(10),
    replaces_id: DataTypes.BIGINT,
    status_reason: DataTypes.STRING(500),
    status_changed_by: DataTypes.BIGINT,
    status_changed_at: DataTypes.DATE,
    ...times,
  });
  const CustomerReview = database.define("customer_review", {
    review_id: id(true),
    request_id: DataTypes.BIGINT,
    customer_id: DataTypes.BIGINT,
    technician_id: DataTypes.BIGINT,
    rating: DataTypes.INTEGER,
    review_text: DataTypes.TEXT,
    punctuality_rating: DataTypes.INTEGER,
    attitude_rating: DataTypes.INTEGER,
    expertise_rating: DataTypes.INTEGER,
    ...times,
  });

  // Ca làm & lịch sử đổi lịch (Manager)
  const TechnicianShift = database.define("technician_shift", {
    shift_id: id(true),
    technician_id: DataTypes.BIGINT,
    starts_at: DataTypes.DATE,
    ends_at: DataTypes.DATE,
    shift_status: DataTypes.STRING(20),
    status_reason: DataTypes.TEXT,
    created_by: DataTypes.BIGINT,
    updated_by: DataTypes.BIGINT,
    ...times,
  });
  const ScheduleChangeHistory = database.define("schedule_change_history", {
    change_id: id(true),
    visit_id: DataTypes.BIGINT,
    assignment_id: DataTypes.BIGINT,
    changed_by: DataTypes.BIGINT,
    old_start: DataTypes.DATE,
    old_end: DataTypes.DATE,
    new_start: DataTypes.DATE,
    new_end: DataTypes.DATE,
    reason: DataTypes.TEXT,
    changed_at: DataTypes.DATE,
    ...times,
  });

  // Duyệt kết quả, nghiệm thu, hóa đơn & tệp đính kèm (Office Staff)
  const RepairResultReview = database.define("repair_result_review", {
    review_id: id(true),
    visit_id: DataTypes.BIGINT,
    reviewed_by: DataTypes.BIGINT,
    review_outcome: DataTypes.STRING(40),
    correction_request: DataTypes.TEXT,
    review_notes: DataTypes.TEXT,
    reviewed_at: DataTypes.DATE,
    ...times,
  });
  const AcceptanceRecord = database.define("acceptance_record", {
    acceptance_id: id(true),
    request_id: DataTypes.BIGINT,
    recorded_by: DataTypes.BIGINT,
    acceptance_date: DataTypes.DATE,
    acceptance_outcome: DataTypes.STRING(40),
    customer_confirmation_method: DataTypes.STRING(40),
    notes: DataTypes.TEXT,
    ...times,
  });
  const InvoiceRecord = database.define("invoice_record", {
    invoice_id: id(true),
    request_id: DataTypes.BIGINT,
    recorded_by: DataTypes.BIGINT,
    invoice_reference: DataTypes.STRING(100),
    issued_date: DataTypes.DATEONLY,
    invoice_amount: DataTypes.DECIMAL(15, 2),
    invoice_status: DataTypes.STRING(40),
    notes: DataTypes.TEXT,
    ...times,
  });
  // Mỗi tệp thuộc đúng 1 chủ: request / visit / diagnosis / acceptance / invoice (ràng buộc ở DB).
  const Attachment = database.define("attachment", {
    attachment_id: id(true),
    request_id: DataTypes.BIGINT,
    visit_id: DataTypes.BIGINT,
    diagnosis_id: DataTypes.BIGINT,
    acceptance_id: DataTypes.BIGINT,
    invoice_id: DataTypes.BIGINT,
    uploaded_by: DataTypes.BIGINT,
    evidence_type: DataTypes.STRING(30),
    original_file_name: DataTypes.STRING(255),
    storage_reference: DataTypes.STRING(1000),
    mime_type: DataTypes.STRING(150),
    file_size: DataTypes.BIGINT,
    description: DataTypes.TEXT,
    uploaded_at: DataTypes.DATE,
    procedure_step_id: DataTypes.BIGINT,
    ...times,
  });

  // Thanh toán, bàn giao tiền & công nợ
  const Payment = database.define("payment", {
    payment_id: id(true),
    request_id: DataTypes.BIGINT,
    amount: DataTypes.DECIMAL(15, 2),
    payment_method: DataTypes.STRING(40),
    payment_channel: DataTypes.STRING(40),
    payment_status: DataTypes.STRING(40),
    transaction_reference: DataTypes.STRING(200),
    paid_at: DataTypes.DATE,
    recorded_by: DataTypes.BIGINT,
    received_by: DataTypes.BIGINT,
    notes: DataTypes.TEXT,
    ...times,
  });
  const OnlinePaymentTransaction = database.define(
    "online_payment_transaction",
    {
      online_transaction_id: id(true),
      payment_id: DataTypes.BIGINT,
      request_id: DataTypes.BIGINT,
      provider: DataTypes.STRING(100),
      provider_transaction_reference: DataTypes.STRING(200),
      requested_amount: DataTypes.DECIMAL(15, 2),
      transaction_status: DataTypes.STRING(40),
      initiated_at: DataTypes.DATE,
      confirmed_at: DataTypes.DATE,
      // Dữ liệu link payOS (paymentLinkId, checkoutUrl, qrCode, tài khoản nhận, nội dung CK, hạn) - schema.sql 20261119.
      provider_payload: DataTypes.JSONB,
      ...times,
    },
  );
  const CollectionHandover = database.define("collection_handover", {
    handover_id: id(true),
    technician_id: DataTypes.BIGINT,
    confirmed_by: DataTypes.BIGINT,
    submitted_at: DataTypes.DATE,
    confirmed_at: DataTypes.DATE,
    handover_status: DataTypes.STRING(40),
    notes: DataTypes.TEXT,
    ...times,
  });
  // Khóa chính kép (handover_id, payment_id); payment_id duy nhất: mỗi khoản chỉ nộp 1 đợt.
  const CollectionHandoverItem = database.define("collection_handover_item", {
    handover_id: id(),
    payment_id: id(),
    ...times,
  });
  const ReceivableFollowUp = database.define("receivable_follow_up", {
    follow_up_id: id(true),
    request_id: DataTypes.BIGINT,
    recorded_by: DataTypes.BIGINT,
    follow_up_at: DataTypes.DATE,
    collection_outcome: DataTypes.TEXT,
    payment_commitment: DataTypes.TEXT,
    promised_payment_date: DataTypes.DATEONLY,
    notes: DataTypes.TEXT,
    ...times,
  });

  // App Khách hàng & Thợ: giao việc 2 chế độ, tiến độ, thông báo
  const OpenRequestDecline = database.define("open_request_decline", {
    request_id: id(),
    technician_id: id(),
    reason: DataTypes.TEXT,
    declined_at: DataTypes.DATE,
  });
  const RepairProgressUpdate = database.define("repair_progress_update", {
    progress_id: id(true),
    visit_id: DataTypes.BIGINT,
    assignment_id: DataTypes.BIGINT,
    recorded_by: DataTypes.BIGINT,
    progress_percent: DataTypes.SMALLINT,
    note: DataTypes.TEXT,
    recorded_at: DataTypes.DATE,
  });
  // Các bước thực hiện (schema PHẦN 19): quy trình mẫu theo dịch vụ và bản chụp vào từng dòng dịch vụ của đơn.
  const procedureFields = {
    step_no: DataTypes.SMALLINT,
    title: DataTypes.STRING(200),
    items: DataTypes.JSONB,
    require_photo: DataTypes.BOOLEAN,
    is_required: DataTypes.BOOLEAN,
  };
  const ServiceProcedureStep = database.define("service_procedure_step", {
    template_step_id: id(true),
    service_id: DataTypes.BIGINT,
    ...procedureFields,
    ...times,
  });
  const RequestProcedureStep = database.define("request_procedure_step", {
    step_id: id(true),
    request_id: DataTypes.BIGINT,
    request_service_id: DataTypes.BIGINT,
    ...procedureFields,
    step_status: DataTypes.STRING(20),
    checked_items: DataTypes.JSONB,
    note: DataTypes.TEXT,
    done_at: DataTypes.DATE,
    done_by: DataTypes.BIGINT,
    ...times,
  });
  const Notification = database.define("notification", {
    notification_id: id(true),
    recipient_id: DataTypes.BIGINT,
    notification_type: DataTypes.STRING(40),
    title: DataTypes.STRING(200),
    body: DataTypes.TEXT,
    icon: DataTypes.STRING(16),
    request_id: DataTypes.BIGINT,
    is_read: DataTypes.BOOLEAN,
    created_at: DataTypes.DATE,
    read_at: DataTypes.DATE,
  });

  // Điểm và voucher (migration 20261110)
  // PUBLIC có voucher_code; REDEEM / LATE_COMPENSATION / APOLOGY là mẫu có code_prefix để phát mã vào ví.
  const Voucher = database.define("voucher", {
    voucher_id: id(true),
    voucher_source: DataTypes.STRING(30),
    voucher_code: DataTypes.STRING(50),
    code_prefix: DataTypes.STRING(20),
    label: DataTypes.STRING(200),
    discount_amount: DataTypes.DECIMAL(15, 2),
    discount_percent: DataTypes.DECIMAL(5, 2),
    max_discount_amount: DataTypes.DECIMAL(15, 2),
    min_order_amount: DataTypes.DECIMAL(15, 2),
    point_cost: DataTypes.INTEGER,
    valid_days: DataTypes.INTEGER,
    valid_from: DataTypes.DATE,
    valid_to: DataTypes.DATE,
    is_active: DataTypes.BOOLEAN,
    ...times,
  });
  const CustomerVoucher = database.define("customer_voucher", {
    customer_voucher_id: id(true),
    customer_id: DataTypes.BIGINT,
    voucher_id: DataTypes.BIGINT,
    voucher_code: DataTypes.STRING(50),
    voucher_status: DataTypes.STRING(20),
    source_request_id: DataTypes.BIGINT,
    used_request_id: DataTypes.BIGINT,
    issued_at: DataTypes.DATE,
    expires_at: DataTypes.DATE,
    used_at: DataTypes.DATE,
  });
  // Sổ điểm chỉ thêm dòng; trigger cập nhật customer.points / lifetime_points.
  const LoyaltyPointTransaction = database.define("loyalty_point_transaction", {
    point_transaction_id: id(true),
    customer_id: DataTypes.BIGINT,
    reason_type: DataTypes.STRING(30),
    points_delta: DataTypes.INTEGER,
    title: DataTypes.STRING(255),
    request_id: DataTypes.BIGINT,
    customer_voucher_id: DataTypes.BIGINT,
    created_by: DataTypes.BIGINT,
    created_at: DataTypes.DATE,
  });

  TechnicianAssignment.belongsTo(RepairVisit, {
    as: "visit",
    foreignKey: "visit_id",
  });
  RepairVisit.hasMany(TechnicianAssignment, {
    as: "assignments",
    foreignKey: "visit_id",
  });
  RepairVisit.hasMany(Diagnosis, { as: "diagnoses", foreignKey: "visit_id" });
  Diagnosis.belongsTo(RepairVisit, { as: "visit", foreignKey: "visit_id" });
  RepairVisit.hasMany(MaterialUsage, {
    as: "material_usages",
    foreignKey: "visit_id",
  });
  MaterialUsage.belongsTo(RepairVisit, { as: "visit", foreignKey: "visit_id" });
  MaterialUsage.belongsTo(Material, {
    as: "material",
    foreignKey: "material_id",
  });
  ServiceRequest.hasMany(Quotation, {
    as: "quotations",
    foreignKey: "request_id",
  });
  Quotation.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  Quotation.hasMany(QuotationItem, { as: "items", foreignKey: "quotation_id" });
  QuotationItem.belongsTo(Quotation, {
    as: "quotation",
    foreignKey: "quotation_id",
  });
  QuotationItem.hasMany(MaterialWarranty, { as: "warranties", foreignKey: "quotation_item_id" });
  ServiceRequest.hasOne(CustomerReview, {
    as: "review",
    foreignKey: "request_id",
  });
  CustomerReview.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });

  UserAccount.belongsTo(Role, { as: "role", foreignKey: "role_id" });
  UserAccount.hasOne(UserInformation, { as: "profile", foreignKey: "user_id" });
  UserInformation.belongsTo(Position, {
    as: "position",
    foreignKey: "position_id",
  });
  Position.hasMany(UserInformation, {
    as: "employees",
    foreignKey: "position_id",
  });
  Position.belongsTo(Role, { as: "role", foreignKey: "role_id" });
  Role.belongsToMany(Permission, {
    as: "permissions",
    through: RolePermission,
    foreignKey: "role_id",
    otherKey: "permission_id",
  });
  Permission.belongsToMany(Role, {
    as: "roles",
    through: RolePermission,
    foreignKey: "permission_id",
    otherKey: "role_id",
  });
  Service.belongsTo(ServiceCategory, {
    as: "category",
    foreignKey: "category_id",
  });
  ServiceCategory.hasMany(Service, {
    as: "services",
    foreignKey: "category_id",
  });
  Service.hasMany(ServiceImage, { as: "images", foreignKey: "service_id" });
  ServiceImage.belongsTo(Service, { as: "service", foreignKey: "service_id" });
  UserAccount.hasMany(TechnicianSpecialty, {
    as: "specialties",
    foreignKey: "technician_id",
  });
  TechnicianSpecialty.belongsTo(ServiceCategory, {
    as: "category",
    foreignKey: "category_id",
  });

  // Quan hệ Customer & Service Request
  Customer.belongsTo(UserAccount, { as: "account", foreignKey: "user_id" });
  UserAccount.hasOne(Customer, { as: "customer", foreignKey: "user_id" });
  Customer.hasMany(ServiceAddress, {
    as: "addresses",
    foreignKey: "customer_id",
  });
  ServiceAddress.belongsTo(Customer, {
    as: "customer",
    foreignKey: "customer_id",
  });

  ServiceRequest.belongsTo(Customer, {
    as: "customer",
    foreignKey: "customer_id",
  });
  Customer.hasMany(ServiceRequest, {
    as: "requests",
    foreignKey: "customer_id",
  });
  ServiceRequest.belongsTo(UserAccount, {
    as: "creator",
    foreignKey: "created_by",
  });

  ServiceRequest.hasMany(ServiceRequestService, {
    as: "items",
    foreignKey: "request_id",
  });
  ServiceRequestService.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  ServiceRequestService.belongsTo(Service, {
    as: "service",
    foreignKey: "service_id",
  });
  Service.hasMany(ServiceProcedureStep, { as: "procedure_steps", foreignKey: "service_id" });
  ServiceRequestService.hasMany(RequestProcedureStep, { as: "procedure_steps", foreignKey: "request_service_id" });
  RequestProcedureStep.belongsTo(ServiceRequestService, { as: "request_service", foreignKey: "request_service_id" });
  RequestProcedureStep.hasMany(Attachment, { as: "photos", foreignKey: "procedure_step_id" });

  ServiceRequest.hasMany(RepairVisit, {
    as: "visits",
    foreignKey: "request_id",
  });
  RepairVisit.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });

  ServiceRequest.hasMany(RequestStatusHistory, {
    as: "status_history",
    foreignKey: "request_id",
  });
  RequestStatusHistory.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  RequestStatusHistory.belongsTo(UserAccount, {
    as: "author",
    foreignKey: "changed_by",
  });

  // Ca làm & đổi lịch
  TechnicianShift.belongsTo(UserAccount, {
    as: "technician",
    foreignKey: "technician_id",
  });
  UserAccount.hasMany(TechnicianShift, {
    as: "shifts",
    foreignKey: "technician_id",
  });
  RepairVisit.hasMany(ScheduleChangeHistory, {
    as: "schedule_changes",
    foreignKey: "visit_id",
  });
  ScheduleChangeHistory.belongsTo(RepairVisit, {
    as: "visit",
    foreignKey: "visit_id",
  });
  ScheduleChangeHistory.belongsTo(TechnicianAssignment, {
    as: "assignment",
    foreignKey: "assignment_id",
  });
  TechnicianAssignment.belongsTo(UserAccount, {
    as: "technician",
    foreignKey: "technician_id",
  });

  // Duyệt kết quả, nghiệm thu, hóa đơn, tệp đính kèm
  RepairVisit.hasMany(RepairResultReview, {
    as: "result_reviews",
    foreignKey: "visit_id",
  });
  RepairResultReview.belongsTo(RepairVisit, {
    as: "visit",
    foreignKey: "visit_id",
  });
  ServiceRequest.hasMany(AcceptanceRecord, {
    as: "acceptances",
    foreignKey: "request_id",
  });
  AcceptanceRecord.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  ServiceRequest.hasMany(InvoiceRecord, {
    as: "invoices",
    foreignKey: "request_id",
  });
  InvoiceRecord.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  ServiceRequest.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "request_id",
  });
  RepairVisit.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "visit_id",
  });
  Diagnosis.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "diagnosis_id",
  });
  AcceptanceRecord.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "acceptance_id",
  });
  InvoiceRecord.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "invoice_id",
  });

  // Thanh toán, bàn giao tiền, công nợ
  ServiceRequest.hasMany(Payment, { as: "payments", foreignKey: "request_id" });
  Payment.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  Payment.hasOne(OnlinePaymentTransaction, {
    as: "online_transaction",
    foreignKey: "payment_id",
  });
  OnlinePaymentTransaction.belongsTo(Payment, {
    as: "payment",
    foreignKey: "payment_id",
  });
  ServiceRequest.hasMany(OnlinePaymentTransaction, {
    as: "online_transactions",
    foreignKey: "request_id",
  });
  CollectionHandover.belongsTo(UserAccount, {
    as: "technician",
    foreignKey: "technician_id",
  });
  CollectionHandover.hasMany(CollectionHandoverItem, {
    as: "items",
    foreignKey: "handover_id",
  });
  CollectionHandoverItem.belongsTo(CollectionHandover, {
    as: "handover",
    foreignKey: "handover_id",
  });
  CollectionHandoverItem.belongsTo(Payment, {
    as: "payment",
    foreignKey: "payment_id",
  });
  ServiceRequest.hasMany(ReceivableFollowUp, {
    as: "receivable_follow_ups",
    foreignKey: "request_id",
  });
  ReceivableFollowUp.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });

  // App Khách hàng & Thợ
  ServiceRequest.hasMany(OpenRequestDecline, {
    as: "declines",
    foreignKey: "request_id",
  });
  RepairVisit.hasMany(RepairProgressUpdate, {
    as: "progress_updates",
    foreignKey: "visit_id",
  });
  RepairProgressUpdate.belongsTo(RepairVisit, {
    as: "visit",
    foreignKey: "visit_id",
  });
  Notification.belongsTo(UserAccount, {
    as: "recipient",
    foreignKey: "recipient_id",
  });
  Notification.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });

  ServiceRequest.belongsTo(Voucher, { as: "voucher", foreignKey: "voucher_id" });
  ServiceRequest.belongsTo(CustomerVoucher, { as: "wallet_voucher", foreignKey: "customer_voucher_id" });
  Customer.hasMany(CustomerVoucher, { as: "vouchers", foreignKey: "customer_id" });
  CustomerVoucher.belongsTo(Customer, { as: "customer", foreignKey: "customer_id" });
  CustomerVoucher.belongsTo(Voucher, { as: "voucher", foreignKey: "voucher_id" });
  Customer.hasMany(LoyaltyPointTransaction, { as: "point_transactions", foreignKey: "customer_id" });
  LoyaltyPointTransaction.belongsTo(Customer, { as: "customer", foreignKey: "customer_id" });
  LoyaltyPointTransaction.belongsTo(ServiceRequest, { as: "request", foreignKey: "request_id" });
  LoyaltyPointTransaction.belongsTo(CustomerVoucher, { as: "wallet_voucher", foreignKey: "customer_voucher_id" });

  const models = {
    role: Role,
    permission: Permission,
    role_permission: RolePermission,
    menu: Menu,
    user_account: UserAccount,
    user_information: UserInformation,
    user_location_state: UserLocationState,
    position: Position,
    service_category: ServiceCategory,
    service: Service,
    technician_specialty: TechnicianSpecialty,
    customer: Customer,
    service_address: ServiceAddress,
    service_request: ServiceRequest,
    service_request_service: ServiceRequestService,
    request_status_history: RequestStatusHistory,
    repair_visit: RepairVisit,
    technician_assignment: TechnicianAssignment,
    diagnosis: Diagnosis,
    material: Material,
    material_usage: MaterialUsage,
    quotation: Quotation,
    quotation_item: QuotationItem,
    material_warranty: MaterialWarranty,
    customer_review: CustomerReview,
    technician_shift: TechnicianShift,
    schedule_change_history: ScheduleChangeHistory,
    repair_result_review: RepairResultReview,
    acceptance_record: AcceptanceRecord,
    invoice_record: InvoiceRecord,
    attachment: Attachment,
    payment: Payment,
    online_payment_transaction: OnlinePaymentTransaction,
    collection_handover: CollectionHandover,
    collection_handover_item: CollectionHandoverItem,
    receivable_follow_up: ReceivableFollowUp,
    open_request_decline: OpenRequestDecline,
    repair_progress_update: RepairProgressUpdate,
    notification: Notification,
    voucher: Voucher,
    customer_voucher: CustomerVoucher,
    loyalty_point_transaction: LoyaltyPointTransaction,
    service_image: ServiceImage,
    service_procedure_step: ServiceProcedureStep,
    request_procedure_step: RequestProcedureStep,
  };
  registry.set(database, models);
  return models;
}
