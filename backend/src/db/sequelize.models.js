import { DataTypes } from 'sequelize';
import { sequelize } from '../config/sequelize.js';

const registry = new WeakMap();
// Khai báo kiểu dữ liệu và quan hệ theo schema hiện có; DB vẫn quản lý identity, default và trigger.
export function getModels(database = sequelize) {
  if (registry.has(database)) return registry.get(database);
  const id = (autoIncrement = false) => ({ type: DataTypes.BIGINT, primaryKey: true, autoIncrement });
  const times = { created_at: DataTypes.DATE, updated_at: DataTypes.DATE };
  const Role = database.define('role', {
    role_id: id(true), role_code: DataTypes.STRING(40), role_name: DataTypes.STRING(100), description: DataTypes.TEXT, ...times,
  });
  const Permission = database.define('permission', {
    permission_id: id(true), permission_code: DataTypes.STRING(100), description: DataTypes.TEXT, ...times,
  });
  const RolePermission = database.define('role_permission', {
    role_id: id(), permission_id: id(), ...times,
  });
  const Position = database.define('position', {
    position_id: id(true), name: DataTypes.STRING(100), description: DataTypes.TEXT,
    default_salary: DataTypes.DECIMAL(12, 2), is_active: DataTypes.BOOLEAN, ...times,
  });
  const UserAccount = database.define('user_account', {
    user_id: id(true), role_id: DataTypes.BIGINT, username: DataTypes.STRING(100), email: DataTypes.STRING(254),
    password_hash: DataTypes.STRING(255), account_status: DataTypes.STRING(30),
    employee_code: DataTypes.STRING(50), last_login_at: DataTypes.DATE, ...times,
  }, { defaultScope: { attributes: { exclude: ['password_hash'] } } });
  const UserInformation = database.define('user_information', {
    user_id: id(), full_name: DataTypes.STRING(200), address: DataTypes.TEXT, phone: DataTypes.STRING(30),
    ava_storage_reference: DataTypes.STRING(255), position_id: DataTypes.BIGINT,
    department: DataTypes.STRING(100), hire_date: DataTypes.DATEONLY,
    employment_status: DataTypes.STRING(30), id_card_number: DataTypes.STRING(30),
    date_of_birth: DataTypes.DATEONLY, bank_account: DataTypes.STRING(50),
    bank_name: DataTypes.STRING(100), ...times,
  });
  const UserLocationState = database.define('user_location_state', {
    user_id: id(), location_sharing_enabled: DataTypes.BOOLEAN, latitude: DataTypes.DECIMAL(10, 7),
    longitude: DataTypes.DECIMAL(10, 7), location_accuracy: DataTypes.DECIMAL(10, 2),
    location_recorded_at: DataTypes.DATE, location_received_at: DataTypes.DATE,
    location_session_expires_at: DataTypes.DATE, location_state_version: DataTypes.BIGINT, ...times,
  }, { defaultScope: { attributes: ['user_id', 'created_at', 'updated_at'] } });
  const ServiceCategory = database.define('service_category', {
    category_id: id(true), category_name: DataTypes.STRING(200), description: DataTypes.TEXT,
    is_active: DataTypes.BOOLEAN, type_icon: DataTypes.STRING(50), ...times,
  });
  const Service =database.define('service', {
    service_id: id(true), category_id: DataTypes.BIGINT, service_name: DataTypes.STRING(200),
    description: DataTypes.TEXT, base_price: DataTypes.DECIMAL(15, 2), is_active: DataTypes.BOOLEAN, ...times,
  });
  // Khóa chính kép (technician_id, category_id); maintained_by là ADMIN gán gần nhất.
  const TechnicianSpecialty = database.define('technician_specialty', {
    technician_id: id(), category_id: id(), maintained_by: DataTypes.BIGINT, ...times,
  });

  // Phân hệ Khách hàng & Sổ địa chỉ
  const Customer = database.define('customer', {
    customer_id: id(true), user_id: DataTypes.BIGINT, customer_name: DataTypes.STRING(200),
    phone: DataTypes.STRING(30), email: DataTypes.STRING(254), notes: DataTypes.TEXT, ...times,
  });
  const ServiceAddress = database.define('service_address', {
    address_id: id(true), customer_id: DataTypes.BIGINT, address_text: DataTypes.TEXT,
    contact_name: DataTypes.STRING(200), contact_phone: DataTypes.STRING(30),
    is_default: DataTypes.BOOLEAN, ...times,
  });

  // Phân hệ Yêu cầu dịch vụ & Lịch sử
  const ServiceRequest = database.define('service_request', {
    request_id: id(true), request_code: DataTypes.STRING(50), customer_id: DataTypes.BIGINT,
    created_by: DataTypes.BIGINT, request_type: DataTypes.STRING(20), original_request_id: DataTypes.BIGINT,
    problem_description: DataTypes.TEXT, service_address_snapshot: DataTypes.TEXT,
    contact_name_snapshot: DataTypes.STRING(200), contact_phone_snapshot: DataTypes.STRING(30),
    preferred_time: DataTypes.DATE, request_status: DataTypes.STRING(40),
    payment_due_date: DataTypes.DATEONLY, warranty_start_date: DataTypes.DATEONLY, warranty_end_date: DataTypes.DATEONLY,
    ...times,
  });
  const ServiceRequestService = database.define('service_request_service', {
    request_service_id: id(true), request_id: DataTypes.BIGINT, service_id: DataTypes.BIGINT,
    service_name_snapshot: DataTypes.STRING(200), selected_price: DataTypes.DECIMAL(15, 2),
    notes: DataTypes.TEXT, ...times,
  });
  const RequestStatusHistory = database.define('request_status_history', {
    history_id: id(true), request_id: DataTypes.BIGINT, changed_by: DataTypes.BIGINT,
    previous_status: DataTypes.STRING(40), new_status: DataTypes.STRING(40),
    reason: DataTypes.TEXT, changed_at: DataTypes.DATE, created_at: DataTypes.DATE,
  });
  const RepairVisit = database.define('repair_visit', {
    visit_id: id(true), request_id: DataTypes.BIGINT, visit_number: DataTypes.BIGINT,
    scheduled_start: DataTypes.DATE, scheduled_end: DataTypes.DATE, visit_status: DataTypes.STRING(40),
    follow_up_reason: DataTypes.TEXT, remaining_work: DataTypes.TEXT, work_performed: DataTypes.TEXT,
    testing_result: DataTypes.TEXT, handover_result: DataTypes.TEXT,
    // Hoàn tất kỹ thuật toàn visit và đề nghị kéo dài gần nhất (RP3 RepairVisit).
    technical_completed_at: DataTypes.DATE,
    extension_requested_by: DataTypes.BIGINT, extension_requested_at: DataTypes.DATE,
    proposed_end: DataTypes.DATE, extension_reason: DataTypes.TEXT, extension_status: DataTypes.STRING(20),
    extension_decided_by: DataTypes.BIGINT, extension_decided_at: DataTypes.DATE,
    extension_decision_notes: DataTypes.TEXT, ...times,
  });

  // Phân hệ Điều phối thợ & Chẩn đoán hiện trường
  const TechnicianAssignment = database.define('technician_assignment', {
    assignment_id: id(true), visit_id: DataTypes.BIGINT, technician_id: DataTypes.BIGINT,
    // ended_at = kết thúc hành chính (đổi/hủy thợ); completed_at = thợ tự xác nhận xong phần việc (RP3).
    assigned_by: DataTypes.BIGINT, assigned_at: DataTypes.DATE, ended_at: DataTypes.DATE,
    assignment_status: DataTypes.STRING(40), notes: DataTypes.TEXT,
    planned_start: DataTypes.DATE, planned_end: DataTypes.DATE,
    started_at: DataTypes.DATE, completed_at: DataTypes.DATE, completion_note: DataTypes.TEXT,
    // MANAGER = Manager phân công; SELF_ACCEPT = thợ tự nhận đơn được mở trên app.
    assignment_source: DataTypes.STRING(20), end_reason: DataTypes.TEXT, ...times,
  });
  const Diagnosis = database.define('diagnosis', {
    diagnosis_id: id(true), visit_id: DataTypes.BIGINT, recorded_by: DataTypes.BIGINT,
    symptoms: DataTypes.TEXT, findings: DataTypes.TEXT, repair_recommendation: DataTypes.TEXT,
    recorded_at: DataTypes.DATE, ...times,
  });
  const Material = database.define('material', {
    material_id: id(true), material_name: DataTypes.STRING(200), unit_of_measure: DataTypes.STRING(50), ...times,
  });
  const MaterialUsage = database.define('material_usage', {
    usage_id: id(true), visit_id: DataTypes.BIGINT, material_id: DataTypes.BIGINT,
    recorded_by: DataTypes.BIGINT, used_quantity: DataTypes.DECIMAL(12, 3), notes: DataTypes.TEXT,
    recorded_at: DataTypes.DATE, ...times,
  });
  const Quotation = database.define('quotation', {
    quotation_id: id(true), quotation_code: DataTypes.STRING(50), request_id: DataTypes.BIGINT,
    created_by: DataTypes.BIGINT, quotation_type: DataTypes.STRING(30), quotation_status: DataTypes.STRING(30),
    total_amount: DataTypes.DECIMAL(15, 2), sent_at: DataTypes.DATE, customer_decision: DataTypes.STRING(20),
    decided_at: DataTypes.DATE, decision_method: DataTypes.STRING(30), decision_recorded_by: DataTypes.BIGINT,
    rejection_reason: DataTypes.TEXT, ...times,
  });
  const QuotationItem = database.define('quotation_item', {
    quotation_item_id: id(true), quotation_id: DataTypes.BIGINT, request_service_id: DataTypes.BIGINT,
    material_id: DataTypes.BIGINT, item_type: DataTypes.STRING(30), description_snapshot: DataTypes.STRING(255),
    quantity: DataTypes.DECIMAL(12, 3), unit_price: DataTypes.DECIMAL(15, 2), ...times,
  });
  const CustomerReview = database.define('customer_review', {
    review_id: id(true), request_id: DataTypes.BIGINT, customer_id: DataTypes.BIGINT,
    technician_id: DataTypes.BIGINT, rating: DataTypes.INTEGER, review_text: DataTypes.TEXT,
    punctuality_rating: DataTypes.INTEGER, attitude_rating: DataTypes.INTEGER,
    expertise_rating: DataTypes.INTEGER, ...times,
  });

  TechnicianAssignment.belongsTo(RepairVisit, { as: 'visit', foreignKey: 'visit_id' });
  RepairVisit.hasMany(TechnicianAssignment, { as: 'assignments', foreignKey: 'visit_id' });
  RepairVisit.hasMany(Diagnosis, { as: 'diagnoses', foreignKey: 'visit_id' });
  Diagnosis.belongsTo(RepairVisit, { as: 'visit', foreignKey: 'visit_id' });
  RepairVisit.hasMany(MaterialUsage, { as: 'material_usages', foreignKey: 'visit_id' });
  MaterialUsage.belongsTo(RepairVisit, { as: 'visit', foreignKey: 'visit_id' });
  MaterialUsage.belongsTo(Material, { as: 'material', foreignKey: 'material_id' });
  ServiceRequest.hasMany(Quotation, { as: 'quotations', foreignKey: 'request_id' });
  Quotation.belongsTo(ServiceRequest, { as: 'request', foreignKey: 'request_id' });
  Quotation.hasMany(QuotationItem, { as: 'items', foreignKey: 'quotation_id' });
  QuotationItem.belongsTo(Quotation, { as: 'quotation', foreignKey: 'quotation_id' });
  ServiceRequest.hasOne(CustomerReview, { as: 'review', foreignKey: 'request_id' });
  CustomerReview.belongsTo(ServiceRequest, { as: 'request', foreignKey: 'request_id' });

  UserAccount.belongsTo(Role, { as: 'role', foreignKey: 'role_id' });
  UserAccount.hasOne(UserInformation, { as: 'profile', foreignKey: 'user_id' });
  UserInformation.belongsTo(Position, { as: 'position', foreignKey: 'position_id' });
  Position.hasMany(UserInformation, { as: 'employees', foreignKey: 'position_id' });
  Role.belongsToMany(Permission, { as: 'permissions', through: RolePermission, foreignKey: 'role_id', otherKey: 'permission_id' });
  Service.belongsTo(ServiceCategory, { as: 'category', foreignKey: 'category_id' });
  ServiceCategory.hasMany(Service, { as: 'services', foreignKey: 'category_id' });
  TechnicianSpecialty.belongsTo(ServiceCategory, { as: 'category', foreignKey: 'category_id' });

  // Quan hệ Customer & Service Request
  Customer.belongsTo(UserAccount, { as: 'account', foreignKey: 'user_id' });
  UserAccount.hasOne(Customer, { as: 'customer', foreignKey: 'user_id' });
  Customer.hasMany(ServiceAddress, { as: 'addresses', foreignKey: 'customer_id' });
  ServiceAddress.belongsTo(Customer, { as: 'customer', foreignKey: 'customer_id' });

  ServiceRequest.belongsTo(Customer, { as: 'customer', foreignKey: 'customer_id' });
  Customer.hasMany(ServiceRequest, { as: 'requests', foreignKey: 'customer_id' });
  ServiceRequest.belongsTo(UserAccount, { as: 'creator', foreignKey: 'created_by' });

  ServiceRequest.hasMany(ServiceRequestService, { as: 'items', foreignKey: 'request_id' });
  ServiceRequestService.belongsTo(ServiceRequest, { as: 'request', foreignKey: 'request_id' });
  ServiceRequestService.belongsTo(Service, { as: 'service', foreignKey: 'service_id' });

  ServiceRequest.hasMany(RepairVisit, { as: 'visits', foreignKey: 'request_id' });
  RepairVisit.belongsTo(ServiceRequest, { as: 'request', foreignKey: 'request_id' });

  ServiceRequest.hasMany(RequestStatusHistory, { as: 'status_history', foreignKey: 'request_id' });
  RequestStatusHistory.belongsTo(ServiceRequest, { as: 'request', foreignKey: 'request_id' });
  RequestStatusHistory.belongsTo(UserAccount, { as: 'author', foreignKey: 'changed_by' });

  const models = {
    role: Role,
    permission: Permission,
    role_permission: RolePermission,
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
    customer_review: CustomerReview,
  };
  registry.set(database, models);
  return models;
}
