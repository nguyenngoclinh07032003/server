import { z } from 'zod';
import { getModels } from '../../db/sequelize.models.js';
import { sequelize } from '../../config/sequelize.js';
import { hashPassword } from '../../shared/utils/password.js';
import { AppError } from '../../shared/utils/app-error.js';
import { formatUser, formatUserListItem, formatRole, formatPosition } from './users.mapper.js';
import { createUsersRepository } from './users.repository.js';
import { userIdSchema } from './user-query.validator.js';
import { storageReferenceSchema } from '../auth/auth.validator.js';
import { PERMISSIONS } from '../../shared/constants/permissions.js';
import { createAccountScope, assertPermission } from '../roles/account-scope.js';
import { createImageStorage } from '../../shared/utils/image-storage.js';
import { isMediaUrl, isStorageKey } from '../../shared/utils/media-url.js';
import { detectImageMime } from '../uploads/uploads.validator.js';
import { logger } from '../../shared/utils/logger.js';
import { env } from '../../config/env.js';
import { createTechnicianSpecialtyRepository } from '../technician-specialties/technician-specialty.repository.js';
import { syncSpecialties } from '../technician-specialties/technician-specialty.service.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { accountNotices } from '../notifications/account-notices.js';
import { parseOrThrow } from '../../shared/utils/validation.js';

const log = logger.child('Users');
// Avatar cắt vuông 512x512, lưu UPLOAD_DIR/avatars/<user_id>/<uuid>.webp, key ghi vào ava_storage_reference.
const AVATAR_SIZE = 512;

// ID nhận chuỗi số hoặc số nguyên dương, chuẩn hóa về chuỗi.
const id = z.union([userIdSchema, z.number().int().positive().safe()]).transform(String);
// Chuỗi tùy chọn, cho phép null, tối đa max ký tự.
const optionalText = max => z.string().trim().max(max).nullable().optional();
// FE gửi lại nguyên URL xem ảnh (/api/v1/media/...) thì bỏ qua; đổi avatar bằng file ở trường "avatar".
const ignoreMediaUrl = value => isMediaUrl(value) ? undefined : value;
// PATCH /users/me: người dùng chỉ tự sửa SĐT, avatar, địa chỉ, ngày sinh.
const ownProfileSchema = z.object({ profile: z.object({
  phone: optionalText(30), avatarUrl: z.preprocess(ignoreMediaUrl, storageReferenceSchema.nullable().optional()),
  address: optionalText(500), dateOfBirth: z.string().date().nullable().optional(),
}).strict().optional() }).strict();
// POST /users: tạo tài khoản nhân sự (strict, từ chối trường lạ).
const createSchema = z.object({
  // Đăng nhập tìm theo username HOẶC email: username chứa @ có thể trùng email người khác -> chặn như auth.validator.js.
  username: z.string().trim().toLowerCase().min(1).max(100)
    .refine(value => !value.includes('@'), 'Tên đăng nhập không được chứa ký tự @.'),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(64), fullName: optionalText(200), employeeCode: optionalText(50),
  department: optionalText(100), positionId: id.nullable().optional(),
  hireDate: z.string().date().nullable().optional(),
  employmentStatus: z.enum(['active', 'terminated', 'on_leave']).optional(),
  roleIds: z.array(id).max(1).optional(),
  // Chuyên môn thợ (technician_specialty): 1 hoặc nhiều category_id, chỉ cho tài khoản TECHNICIAN.
  categoryIds: z.array(id).max(100).optional(),
  profile: z.object({ phone: optionalText(30), address: optionalText(500),
    idCardNumber: optionalText(30), dateOfBirth: z.string().date().nullable().optional(),
    bankAccount: optionalText(50), bankName: optionalText(100) }).strict().optional(),
}).strict();
// FE gửi chuỗi rỗng khi xóa trường ngày/chức vụ; coi như null. Bỏ qua trường lạ để FE gửi cả object vẫn dùng được.
const blankToNull = schema => z.preprocess(value => value === '' ? null : value, schema);
const optionalDate = blankToNull(z.string().date().nullable().optional());
// PATCH /users/:id: không strict, trường lạ bị bỏ qua thay vì 400.
const updateSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  fullName: optionalText(200), employeeCode: optionalText(50), department: optionalText(100),
  positionId: blankToNull(id.nullable().optional()), hireDate: optionalDate,
  // Thay TOÀN BỘ chuyên môn thợ; [] = bỏ hết; không gửi = giữ nguyên.
  categoryIds: z.array(id).max(100).optional(),
  profile: z.object({ phone: optionalText(30), address: optionalText(500), idCardNumber: optionalText(30),
    dateOfBirth: optionalDate, bankAccount: optionalText(50), bankName: optionalText(100),
    // Chỉ null có tác dụng (xóa avatar); chuỗi FE gửi lại được bỏ qua, đổi ảnh bằng file "avatar".
    avatarUrl: z.unknown().optional() }).optional(),
});
// NUMERIC(14,2) >= 0; nhận số hoặc chuỗi số như trước.
const salary = blankToNull(z.union([z.number(), z.string().trim().regex(/^\d+(\.\d{1,2})?$/).transform(Number)])
  .pipe(z.number().min(0).max(999999999999.99)).nullable().optional());
// Tạo/sửa chức vụ (sửa dùng .partial()).
const positionSchema = z.object({ name: z.string().trim().min(1).max(150),
  description: optionalText(5000), defaultSalary: salary,
  // Role mà chức vụ thuộc về; null/'' = không gắn role (gán cho role nào cũng được).
  roleId: blankToNull(id.nullable().optional()) });
// Lọc chức vụ dùng được cho một role: ?role=TECHNICIAN hoặc ?roleId=2. Không truyền = tất cả.
const positionQuerySchema = z.object({ role: z.string().trim().toUpperCase().max(50).optional(),
  roleId: userIdSchema.optional() });
// Query GET /users: page/limit/sort để dạng chuỗi, service tự đổi và rơi về mặc định khi sai.
const listQuerySchema = z.object({ page: z.string().optional(), limit: z.string().optional(),
  isActive: z.string().optional(), roleId: z.union([z.literal('all'), userIdSchema]).optional(),
  employmentStatus: z.enum(['all', 'active', 'terminated', 'on_leave']).or(z.literal('')).optional(),
  search: z.string().max(254).optional(), sortBy: z.string().optional(), order: z.string().optional(),
  // staff = tài khoản nội bộ (trang Quản lý nhân viên), customer = khách hàng; bỏ trống/all = tất cả như cũ.
  type: z.enum(['all', 'staff', 'customer']).optional() });
// Đổi trạng thái: isActive (khóa/mở tài khoản) và/hoặc employmentStatus (tình trạng làm việc), ít nhất một trường.
const statusSchema = z.object({ isActive: z.boolean().optional(),
  employmentStatus: z.enum(['active', 'terminated', 'on_leave']).optional(),
}).strict().refine(value => Object.keys(value).length > 0);
// Parse input bằng Zod; sai thì ném 400 VALIDATION_ERROR kèm danh sách field lỗi.
function parse(schema, input) {
  return parseOrThrow(schema, input, 'Dữ liệu không hợp lệ.', '');
}

// Nghiệp vụ quản trị nhân sự; mọi truy vấn đi qua repository, transaction và khóa ADMIN giữ tại service.
export function createUsersService({ models = getModels(), database = sequelize, sessionService,
  repository = createUsersRepository({ models }), accountScope = createAccountScope(),
  storage = createImageStorage({ rootDir: env.UPLOAD_DIR }),
  specialtyRepository = createTechnicianSpecialtyRepository, notifier = defaultNotifier } = {}) {
  // viewerRole: role người thao tác (che CCCD/ngân hàng theo formatUser); bỏ trống = hồ sơ của chính mình.
  async function read(userId, transaction, viewerRole) {
    const user = await repository.findUserById(userId, transaction);
    if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy người dùng.');
    return formatUser(user, viewerRole);
  }
  // Dùng cùng khóa role ADMIN với admin-account service để bảo vệ giữa cả hai nhóm API.
  // Kiểm tra lại QUYỀN trong transaction (không chỉ ở route): đọc lại người thao tác và quyền theo
  // role hiện tại của họ. work nhận actor = { account, roleCode, permissions } để kiểm tra phạm vi.
  async function adminTransaction(actorId, permission, work) {
    return database.transaction(async transaction => {
      await repository.lockAdminRole(transaction);
      const account = await repository.findAccountForShare(parse(id, actorId), transaction);
      if (!account || account.account_status !== 'ACTIVE') throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
      const actor = { ...(await accountScope.actorOf(account)), account };
      assertPermission(actor, permission);
      return work(transaction, actor);
    });
  }
  // Tài khoản bị thao tác, khóa dòng FOR UPDATE trong transaction; không có thì 404.
  async function target(userId, transaction) {
    const user = await repository.findAccountForUpdate(parse(id, userId), transaction);
    if (!user) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy người dùng.');
    return user;
  }
  // Chức vụ theo id (kể cả đã ẩn); không có thì 404.
  async function findPosition(positionId, transaction) {
    const position = await repository.findPositionById(parse(id, positionId), transaction);
    if (!position) throw new AppError(404, 'POSITION_NOT_FOUND', 'Không tìm thấy chức vụ.');
    return position;
  }
  /**
   * Chức vụ gán cho nhân sự phải đang dùng và thuộc đúng role của người đó (hoặc chưa gắn role).
   * Role quyết định quyền, chức vụ quyết định lương: lệch nhau thì bảng lương tính sai người.
   */
  async function checkPositionForRole(positionId, roleId, transaction) {
    const position = await repository.findPositionById(positionId, transaction);
    if (!position || position.is_active === false) throw new AppError(400, 'POSITION_NOT_FOUND', 'Chức vụ không hợp lệ.');
    if (position.role_id && String(position.role_id) !== String(roleId))
      throw new AppError(400, 'POSITION_ROLE_MISMATCH',
        `Chức vụ "${position.name}" thuộc vai trò ${position.role?.role_code ?? position.role_id}; vui lòng chọn chức vụ thuộc vai trò của tài khoản.`,
        [{ field: 'positionId', message: 'Chức vụ không thuộc vai trò của tài khoản.' }]);
    return position;
  }
  // Role của chức vụ: phải tồn tại và là role nội bộ (khách hàng không có chức vụ).
  async function checkPositionRole(roleId, transaction) {
    if (!roleId) return null;
    const role = await repository.findRoleById(roleId, transaction);
    if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không hợp lệ.');
    if (role.role_code === 'CUSTOMER')
      throw new AppError(400, 'POSITION_ROLE_INVALID', 'Chức vụ không thể gắn với vai trò khách hàng (CUSTOMER).');
    return role;
  }
  // Chỉ thao tác trên tài khoản / role nằm dưới mình (xem roles/account-scope.js); ADMIN không bị giới hạn.
  const ensureScope = (actor, roleCodes, message) => accountScope.assertCanManage(actor, roleCodes, message);
  // Không cho tự khóa/vô hiệu hóa chính mình (đồng nhất với /admin/accounts).
  function preventSelfLock(actor, user) {
    if (String(actor.account.user_id) === String(user.user_id))
      throw new AppError(409, 'CANNOT_LOCK_SELF', 'Bạn không thể khóa hoặc ngừng hoạt động tài khoản của chính mình.');
  }
  // Kiểm tra đúng là ảnh (theo byte đầu file), cắt vuông, nén WebP rồi ghi đĩa; trả storage_key.
  async function saveAvatar(userId, file) {
    if (!detectImageMime(file.buffer)) throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Chỉ chấp nhận ảnh JPEG, PNG hoặc WebP.');
    const { storage_key: key } = await storage.saveImage(file.buffer, `avatars/${userId}`, { square: AVATAR_SIZE });
    return key;
  }
  // Chỉ xóa file avatar do server lưu trong thư mục của chính user đó (không đụng link ngoài/ảnh người khác).
  async function removeAvatar(userId, key) {
    if (!isStorageKey(key) || !key.startsWith(`avatars/${userId}/`)) return;
    await storage.remove(key).catch(error => log.warn('Could not delete the avatar file', { storageKey: key, error: error.message }));
  }
  // run(setAvatar) chạy transaction. setAvatar(userId, transaction, file, value = null) trả giá trị mới cho
  // ava_storage_reference: key của file vừa lưu, hoặc value khi không có file (null = xóa avatar).
  // Transaction lỗi thì xóa file vừa ghi; thành công mới xóa avatar cũ để rollback không làm mất ảnh đang dùng.
  async function avatarTransaction(run) {
    const written = [];
    const replaced = [];
    const setAvatar = async (userId, transaction, file, value = null) => {
      const previous = await currentAvatar(userId, transaction);
      const next = file ? await saveAvatar(userId, file) : value;
      if (file) written.push({ userId, key: next });
      if (previous !== next) replaced.push({ userId, key: previous });
      return next;
    };
    let result;
    try {
      result = await run(setAvatar);
    } catch (error) {
      await Promise.all(written.map(entry => removeAvatar(entry.userId, entry.key)));
      throw error;
    }
    await Promise.all(replaced.map(entry => removeAvatar(entry.userId, entry.key)));
    return result;
  }
  // Avatar hiện tại, đọc trong transaction đang khóa tài khoản.
  async function currentAvatar(userId, transaction) {
    return (await repository.findUserById(userId, transaction))?.profile?.ava_storage_reference ?? null;
  }
  // categoryIds chỉ hợp lệ với thợ và cần quyền specialty.manage (như PUT /admin/technicians/:id/specialties).
  function checkSpecialtyInput(actor, roleCode, categoryIds) {
    if (categoryIds === undefined) return;
    if (roleCode !== 'TECHNICIAN') throw new AppError(400, 'NOT_TECHNICIAN', 'Chỉ có thể đặt chuyên môn cho tài khoản thợ.');
    assertPermission(actor, PERMISSIONS.SPECIALTY_MANAGE);
  }
  // Thay toàn bộ chuyên môn của thợ (bỏ id trùng) trong transaction đang chạy.
  const saveSpecialties = (actor, technicianId, categoryIds, transaction) => syncSpecialties(
    specialtyRepository(transaction), String(technicianId), [...new Set(categoryIds)], String(actor.account.user_id));
  // Gọi SAU khi transaction đã commit.
  const logSpecialties = (technicianId, categoryIds) => {
    if (categoryIds) log.operation('UPDATE', 'technician_specialty', { technicianId, categoryIds: [...new Set(categoryIds)] });
  };
  // Bảo vệ ADMIN cuối (AIAS Level 1, không tự sửa): nếu thao tác làm mất một ADMIN đang ACTIVE
  // mà chỉ còn ≤ 1 ADMIN ACTIVE thì 409. Lưu ý: chỉ đúng khi đã giữ khóa role ADMIN (adminTransaction).
  async function protectLastAdmin(user, removingAdmin, transaction) {
    if (!removingAdmin || user.role?.role_code !== 'ADMIN' || user.account_status !== 'ACTIVE') return;
    const count = await repository.countActiveAdmins(transaction);
    if (count <= 1) throw new AppError(409, 'LAST_ADMIN_PROTECTED', 'Không thể ngừng hoạt động tài khoản ADMIN cuối cùng.');
  }
  return {
    // Hồ sơ đầy đủ của chính mình (không che CCCD/ngân hàng).
    getMe: userId => read(parse(id, userId)),
    // Tự sửa hồ sơ của mình (SĐT, địa chỉ, ngày sinh, avatar); tài khoản không ACTIVE thì 401.
    // avatar: file ảnh gửi kèm (multipart); có file thì bỏ qua profile.avatarUrl.
    async updateMe(userId, input, avatar) {
      const { profile = {} } = parse(ownProfileSchema, input);
      if (!avatar && Object.keys(profile).length === 0) throw new AppError(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ.',
        [{ field: 'profile', message: 'Vui lòng cung cấp ít nhất một trường cần cập nhật.' }]);
      const fields = {};
      for (const [key, column] of Object.entries({ phone: 'phone', avatarUrl: 'ava_storage_reference',
        dateOfBirth: 'date_of_birth', address: 'address' })) {
        if (profile[key] !== undefined) fields[column] = profile[key];
      }
      return avatarTransaction(setAvatar => database.transaction(async transaction => {
        const user = await target(userId, transaction);
        if (user.account_status !== 'ACTIVE') throw new AppError(401, 'UNAUTHENTICATED', 'Tài khoản không khả dụng.');
        if (avatar || fields.ava_storage_reference !== undefined) {
          fields.ava_storage_reference = await setAvatar(user.user_id, transaction, avatar, fields.ava_storage_reference);
        }
        if (Object.keys(fields).length > 0) {
          const updated = await repository.updateProfile(user.user_id, fields, transaction);
          if (!updated) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Không tìm thấy hồ sơ.');
        }
        return read(user.user_id, transaction);
      }));
    },
    // Danh sách vai trò cho bộ lọc FE.
    async listRoles() {
      return (await repository.listRoles()).map(formatRole);
    },
    // Chức vụ đang dùng kèm số nhân sự đảm nhiệm mỗi chức vụ. Lọc theo role để FE chỉ hiện
    // chức vụ hợp lệ sau khi chọn role (gồm cả chức vụ chưa gắn role).
    async listPositions(input = {}) {
      const query = parse(positionQuerySchema, input);
      let roleId = query.roleId;
      if (query.role) {
        const role = await repository.findRoleByCode(query.role);
        if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không hợp lệ.');
        roleId = String(role.role_id);
      }
      const positions = await repository.listActivePositions({ roleId });
      const profiles = await repository.listProfilePositionIds();
      const countMap = {};
      for (const p of profiles) {
        const pid = String(p.position_id);
        countMap[pid] = (countMap[pid] || 0) + 1;
      }
      return positions.map(p => formatPosition(p, countMap[String(p.position_id)] || 0));
    },
    // Gợi ý mã NV tiếp theo từ số lớn nhất trong mã NV hoặc user_id hiện có.
    async getNextEmployeeCode() {
      const users = await repository.listEmployeeCodes();
      let maxNum = 0;
      for (const u of users) {
        const code = u.employee_code || '';
        const match = code.match(/(\d+)/);
        if (match) {
          const n = parseInt(match[1], 10);
          if (n > maxNum) maxNum = n;
        }
        const uid = Number(u.user_id);
        if (uid > maxNum) maxNum = uid;
      }
      return { code: `NV${String(maxNum + 1).padStart(3, '0')}` };
    },
    // Kiểm tra kiểu dữ liệu query danh sách; giá trị page/limit/sort sai vẫn dùng mặc định như trước.
    // Lưu ý: limit bị ép vào khoảng 10–100 (gửi limit=5 vẫn nhận 10 dòng).
    async listUsers(input) {
      const query = parse(listQuerySchema, input);
      const page = Math.max(1, parseInt(query.page, 10) || 1);
      const limit = Math.min(100, Math.max(10, parseInt(query.limit, 10) || 20));
      const { count, rows } = await repository.listUsers({
        isActive: query.isActive !== undefined && query.isActive !== '' ? query.isActive === 'true' : undefined,
        roleId: query.roleId && query.roleId !== 'all' ? query.roleId : undefined,
        internal: query.type === 'staff' ? true : query.type === 'customer' ? false : undefined,
        employmentStatus: query.employmentStatus && query.employmentStatus !== 'all' ? query.employmentStatus : undefined,
        search: query.search?.trim() || '',
        sortBy: query.sortBy || 'created_at',
        sortOrder: (query.order || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC',
        limit,
        offset: (page - 1) * limit,
      });
      const items = rows.map(formatUserListItem);
      const totalPages = Math.ceil(count / limit) || 1;
      const meta = () => ({ page, limit, total: count, totalPages, hasNext: page < totalPages, hasPrev: page > 1 });
      // Giữ cả items/meta ở gốc và trong data như hợp đồng FE hiện tại.
      return { items, meta: meta(), success: true, code: 'USERS_RETRIEVED',
        message: 'Đã lấy danh sách nhân viên.', data: { items, meta: meta() } };
    },
    // Trả null khi không có người dùng; controller giữ phản hồi 404 cũ.
    // CCCD/ngân hàng bị che theo viewerRole (xem formatUser).
    async getUser(userId, viewerRole) {
      const user = await repository.findUserById(parse(id, userId));
      return user ? formatUser(user, viewerRole) : null;
    },
    // Người có user.manage sửa thông tin nhân sự (trong phạm vi role của mình); account và profile cập nhật trong cùng transaction.
    // avatar: file ảnh mới (thay ảnh cũ); profile.avatarUrl = null để xóa avatar.
    async update(actorId, userId, input, avatar) {
      const data = parse(updateSchema, input);
      const removeAvatarRequested = data.profile?.avatarUrl === null;
      const result = await avatarTransaction(setAvatar => adminTransaction(actorId, PERMISSIONS.USER_MANAGE, async (transaction, actor) => {
        const user = await target(userId, transaction);
        await ensureScope(actor, [user.role?.role_code]);
        checkSpecialtyInput(actor, user.role?.role_code, data.categoryIds);
        if (data.positionId) await checkPositionForRole(data.positionId, user.role_id, transaction);
        // Chức vụ trước khi sửa (đọc TRƯỚC khi ghi) để biết có thật sự đổi hay không.
        const previousPositionId = data.positionId === undefined ? undefined
          : (await repository.findUserById(user.user_id, transaction))?.profile?.position_id ?? null;
        const accountUpdates = {};
        if (data.email !== undefined) accountUpdates.email = data.email;
        // Email mới chưa được xác thực (cờ này chặn đặt đơn của khách) -> bắt xác thực lại.
        if (data.email !== undefined && data.email !== user.email) accountUpdates.email_verified = false;
        if (data.employeeCode !== undefined) accountUpdates.employee_code = data.employeeCode || null;
        if (Object.keys(accountUpdates).length > 0) await repository.updateRecord(user, accountUpdates, transaction);
        const profile = data.profile ?? {};
        const infoUpdates = {};
        if (data.fullName !== undefined) infoUpdates.full_name = data.fullName || user.username;
        if (data.department !== undefined) infoUpdates.department = data.department || null;
        if (data.positionId !== undefined) infoUpdates.position_id = data.positionId;
        if (data.hireDate !== undefined) infoUpdates.hire_date = data.hireDate;
        for (const [key, column] of Object.entries({ phone: 'phone', address: 'address', idCardNumber: 'id_card_number',
          dateOfBirth: 'date_of_birth', bankAccount: 'bank_account', bankName: 'bank_name' })) {
          if (profile[key] !== undefined) infoUpdates[column] = profile[key] || null;
        }
        const changingAvatar = Boolean(avatar) || removeAvatarRequested;
        if (changingAvatar) infoUpdates.ava_storage_reference = await setAvatar(user.user_id, transaction, avatar);
        if (Object.keys(infoUpdates).length > 0) {
          const updated = await repository.updateProfile(user.user_id, infoUpdates, transaction);
          if (!updated && changingAvatar) throw new AppError(404, 'PROFILE_NOT_FOUND', 'Không tìm thấy hồ sơ.');
        }
        if (data.categoryIds) await saveSpecialties(actor, user.user_id, data.categoryIds, transaction);
        // Đổi chức vụ của người khác -> báo người đó.
        if (data.positionId !== undefined && String(user.user_id) !== String(actor.account.user_id)
          && String(previousPositionId ?? '') !== String(data.positionId ?? '')) {
          const position = data.positionId ? await repository.findPositionById(data.positionId, transaction) : null;
          await notifier(transaction).users([user.user_id], accountNotices.positionChanged(position?.name ?? null));
        }
        return read(user.user_id, transaction, actor.roleCode);
      }));
      logSpecialties(result.id, data.categoryIds);
      return result;
    },
    // Tạo chức vụ (có thể gắn role nội bộ, không được là CUSTOMER).
    async createPosition(actorId, input) {
      const data = parse(positionSchema, input);
      return adminTransaction(actorId, PERMISSIONS.POSITION_MANAGE, async transaction => {
        const role = await checkPositionRole(data.roleId, transaction);
        const created = await repository.createPosition({ name: data.name, description: data.description || null,
          default_salary: data.defaultSalary ?? null, role_id: role?.role_id ?? null, is_active: true }, transaction);
        // Đọc lại kèm role để phản hồi có roleCode.
        return (await repository.findPositionById(created.position_id, transaction)) ?? created;
      });
    },
    // Sửa chức vụ; đổi role của chức vụ thì chặn 409 nếu đang có người role khác giữ chức vụ này.
    async updatePosition(actorId, positionId, input) {
      const data = parse(positionSchema.partial(), input);
      return adminTransaction(actorId, PERMISSIONS.POSITION_MANAGE, async transaction => {
        const position = await findPosition(positionId, transaction);
        const updates = {};
        if (data.name !== undefined) updates.name = data.name;
        if (data.description !== undefined) updates.description = data.description || null;
        if (data.defaultSalary !== undefined) updates.default_salary = data.defaultSalary;
        if (data.roleId !== undefined && String(data.roleId ?? '') !== String(position.role_id ?? '')) {
          const role = await checkPositionRole(data.roleId, transaction);
          // Gắn chức vụ vào role X khi đang có người role khác giữ nó -> dữ liệu lệch; bắt chuyển người trước.
          if (role) {
            const others = await repository.countHoldersWithOtherRole(position.position_id, role.role_id, transaction);
            if (others > 0) throw new AppError(409, 'POSITION_IN_USE_BY_OTHER_ROLE',
              `Có ${others} nhân viên giữ chức vụ này đang có vai trò khác ${role.role_code}. Vui lòng đổi chức vụ của họ trước.`);
          }
          updates.role_id = role?.role_id ?? null;
        }
        await repository.updateRecord(position, updates, transaction);
        return (await repository.findPositionById(position.position_id, transaction)) ?? position;
      });
    },
    // Ẩn chức vụ (is_active=false) khi không còn nhân sự đảm nhiệm.
    async deactivatePosition(actorId, positionId) {
      return adminTransaction(actorId, PERMISSIONS.POSITION_MANAGE, async transaction => {
        const position = await findPosition(positionId, transaction);
        const inUse = await repository.countProfilesByPosition(position.position_id, transaction);
        if (inUse > 0) throw new AppError(422, 'POSITION_IN_USE', 'Chức vụ đang được gán cho nhân viên nên không thể xóa.');
        await repository.updateRecord(position, { is_active: false }, transaction);
      });
    },
    // Tạo tài khoản nhân sự + hồ sơ (+ chuyên môn nếu là thợ) trong một transaction.
    // Không gửi roleIds thì mặc định role TECHNICIAN; không gửi department thì mặc định 'Kỹ thuật'.
    // avatar: file ảnh gửi kèm (multipart), lưu sau khi có user_id, trong cùng transaction tạo tài khoản.
    async create(actorId, input, avatar) {
      const data = parse(createSchema, input);
      const passwordHash = await hashPassword(data.password);
      const result = await avatarTransaction(setAvatar => adminTransaction(actorId, PERMISSIONS.USER_CREATE, async (transaction, actor) => {
        const role = data.roleIds?.length ? await repository.findRoleById(data.roleIds[0], transaction)
          : await repository.findRoleByCode('TECHNICIAN', transaction);
        if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không hợp lệ.');
        await ensureScope(actor, [role.role_code], 'Bạn chỉ có thể tạo tài khoản có vai trò thấp hơn vai trò của mình.');
        checkSpecialtyInput(actor, role.role_code, data.categoryIds);
        if (data.positionId) await checkPositionForRole(data.positionId, role.role_id, transaction);
        const account = await repository.createAccount({ username: data.username, email: data.email,
          password_hash: passwordHash, role_id: role.role_id, account_status: 'ACTIVE',
          employee_code: data.employeeCode || null }, transaction);
        const profile = data.profile || {};
        const avatarKey = avatar ? await setAvatar(account.user_id, transaction, avatar) : null;
        await repository.createProfile({ user_id: account.user_id, full_name: data.fullName || data.username,
          department: data.department || 'Kỹ thuật', position_id: data.positionId || null,
          hire_date: data.hireDate || null, employment_status: data.employmentStatus || 'active',
          phone: profile.phone || null, address: profile.address || null,
          id_card_number: profile.idCardNumber || null, date_of_birth: profile.dateOfBirth || null,
          bank_account: profile.bankAccount || null, bank_name: profile.bankName || null,
          ...(avatarKey && { ava_storage_reference: avatarKey }) }, transaction);
        if (data.categoryIds?.length) await saveSpecialties(actor, account.user_id, data.categoryIds, transaction);
        return read(account.user_id, transaction, actor.roleCode);
      }));
      if (data.categoryIds?.length) logSpecialties(result.id, data.categoryIds);
      return result;
    },
    // Khóa (LOCKED) / mở (ACTIVE) tài khoản và/hoặc đổi tình trạng làm việc.
    // Lưu ý: khóa thì thu hồi mọi phiên ngay (Redis lỗi -> rollback); không tự khóa mình, không khóa ADMIN cuối.
    async updateStatus(actorId, userId, input) {
      const data = parse(statusSchema, input);
      return adminTransaction(actorId, PERMISSIONS.USER_MANAGE, async (transaction, actor) => {
        const user = await target(userId, transaction);
        await ensureScope(actor, [user.role?.role_code]);
        if (data.isActive === false) preventSelfLock(actor, user);
        await protectLastAdmin(user, data.isActive === false, transaction);
        const wasActive = user.account_status === 'ACTIVE';
        if (data.isActive !== undefined) {
          await repository.updateRecord(user, { account_status: data.isActive ? 'ACTIVE' : 'LOCKED' }, transaction);
        }
        // Mở lại tài khoản đang khóa -> báo người đó. Khóa thì không báo (bị đăng xuất ngay, không đọc được).
        if (data.isActive === true && !wasActive) await notifier(transaction).users([user.user_id], accountNotices.unlocked());
        if (data.employmentStatus !== undefined) {
          await repository.updateProfile(user.user_id, { employment_status: data.employmentStatus }, transaction);
        }
        if (data.isActive === false) await sessionService.logoutAll(String(user.user_id));
        return read(user.user_id, transaction, actor.roleCode);
      });
    },
    // Quản trị đặt mật khẩu mới cho người khác, thu hồi mọi phiên của họ và gửi thông báo (trừ khi tự đặt cho mình).
    async resetPassword(actorId, userId, input) {
      const { password } = parse(z.object({ password: z.string().min(8).max(64) }).strict(), input);
      const passwordHash = await hashPassword(password);
      return adminTransaction(actorId, PERMISSIONS.USER_MANAGE, async (transaction, actor) => {
        const user = await target(userId, transaction);
        await ensureScope(actor, [user.role?.role_code]);
        await repository.updateRecord(user, { password_hash: passwordHash }, transaction);
        const revokedSessions = await sessionService.logoutAll(String(user.user_id));
        if (String(user.user_id) !== String(actor.account.user_id))
          await notifier(transaction).users([user.user_id], accountNotices.passwordReset());
        return { code: 'PASSWORD_RESET_SUCCESS', message: 'Đã đặt lại mật khẩu.', revokedSessions };
      });
    },
    /**
     * Đổi role. positionId (tùy chọn) = chức vụ mới thuộc role mới, gửi kèm để đổi cả hai một lần.
     * Không gửi mà chức vụ hiện tại thuộc role khác -> bỏ chức vụ (positionCleared: true) để FE bắt chọn lại,
     * thay vì để một thợ mang chức vụ "Kế toán" và bị tính lương sai.
     */
    // Lưu ý: role thật sự đổi thì thu hồi mọi phiên của người đó (đăng nhập lại để nhận quyền mới).
    async assignRole(actorId, userId, input) {
      const { roleId, positionId } = parse(z.object({ roleId: id,
        positionId: blankToNull(id.nullable().optional()) }).strict(), input);
      return adminTransaction(actorId, PERMISSIONS.USER_ROLE_ASSIGN, async (transaction, actor) => {
        const user = await target(userId, transaction);
        const role = await repository.findRoleById(roleId, transaction);
        if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không hợp lệ.');
        // Cả role hiện tại lẫn role mới phải nằm dưới người thao tác: không tự nâng ai lên ngang/vượt mình.
        await ensureScope(actor, [user.role?.role_code, role.role_code],
          'Bạn chỉ có thể gán vai trò thấp hơn vai trò của mình.');
        await protectLastAdmin(user, role.role_code !== 'ADMIN', transaction);
        let positionCleared = false;
        let positionChanged = false;
        if (positionId !== undefined) {
          // Đổi chức vụ cũng là sửa hồ sơ nhân sự -> cần thêm user.manage.
          assertPermission(actor, PERMISSIONS.USER_MANAGE);
          const before = (await repository.findUserById(user.user_id, transaction))?.profile?.position_id ?? null;
          positionChanged = String(before ?? '') !== String(positionId ?? '');
          if (positionId) await checkPositionForRole(positionId, role.role_id, transaction);
          await repository.updateProfile(user.user_id, { position_id: positionId }, transaction);
        } else {
          const current = (await repository.findUserById(user.user_id, transaction))?.profile?.position;
          if (current?.role_id && String(current.role_id) !== String(role.role_id)) {
            await repository.updateProfile(user.user_id, { position_id: null }, transaction);
            positionCleared = true;
          }
        }
        if (String(user.role_id) !== String(role.role_id)) {
          await repository.updateRecord(user, { role_id: role.role_id }, transaction);
          await sessionService.logoutAll(String(user.user_id));
          await notifier(transaction).users([user.user_id], accountNotices.roleChanged(role.role_name ?? role.role_code, positionCleared));
        } else if (positionChanged) {
          // Chỉ đổi chức vụ (role giữ nguyên).
          const position = positionId ? await repository.findPositionById(positionId, transaction) : null;
          await notifier(transaction).users([user.user_id], accountNotices.positionChanged(position?.name ?? null));
        }
        return { success: true, message: 'Đã gán vai trò.', positionCleared };
      });
    },
    // Xóa mềm (LOCKED), chỉ trên tài khoản thuộc role thấp hơn người thao tác.
    async deactivate(actorId, userId) {
      return adminTransaction(actorId, PERMISSIONS.USER_UPDATE, async (transaction, actor) => {
        const user = await target(userId, transaction);
        preventSelfLock(actor, user);
        await ensureScope(actor, [user.role?.role_code], 'Bạn chỉ có thể khóa tài khoản có vai trò thấp hơn vai trò của mình.');
        await protectLastAdmin(user, true, transaction);
        await repository.updateRecord(user, { account_status: 'LOCKED' }, transaction);
        await sessionService.logoutAll(String(user.user_id));
      });
    },
  };
}
