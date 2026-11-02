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
    is_active: DataTypes.BOOLEAN, ...times,
  });
  const Service = database.define('service', {
    service_id: id(true), category_id: DataTypes.BIGINT, service_name: DataTypes.STRING(200),
    description: DataTypes.TEXT, base_price: DataTypes.DECIMAL(15, 2), is_active: DataTypes.BOOLEAN, ...times,
  });
  const TechnicianSpecialty = database.define('technician_specialty', {
    technician_id: id(), category_id: id(), maintained_by: DataTypes.BIGINT, ...times,
  });
  UserAccount.belongsTo(Role, { as: 'role', foreignKey: 'role_id' });
  UserAccount.hasOne(UserInformation, { as: 'profile', foreignKey: 'user_id' });
  UserInformation.belongsTo(Position, { as: 'position', foreignKey: 'position_id' });
  Position.hasMany(UserInformation, { as: 'employees', foreignKey: 'position_id' });
  Role.belongsToMany(Permission, { as: 'permissions', through: RolePermission, foreignKey: 'role_id', otherKey: 'permission_id' });
  ServiceCategory.hasMany(Service, { as: 'services', foreignKey: 'category_id' });
  Service.belongsTo(ServiceCategory, { as: 'category', foreignKey: 'category_id' });
  TechnicianSpecialty.belongsTo(ServiceCategory, { as: 'category', foreignKey: 'category_id' });
  TechnicianSpecialty.belongsTo(UserAccount, { as: 'technician', foreignKey: 'technician_id' });
  TechnicianSpecialty.belongsTo(UserAccount, { as: 'maintainer', foreignKey: 'maintained_by' });
  UserAccount.hasMany(TechnicianSpecialty, { as: 'technician_specialties', foreignKey: 'technician_id' });
  ServiceCategory.hasMany(TechnicianSpecialty, { as: 'specialties', foreignKey: 'category_id' });
  const models = { role: Role, permission: Permission, role_permission: RolePermission,
    user_account: UserAccount, user_information: UserInformation, user_location_state: UserLocationState,
    position: Position, service_category: ServiceCategory, service: Service,
    technician_specialty: TechnicianSpecialty };
  registry.set(database, models);
  return models;
}
