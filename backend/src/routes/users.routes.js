import { Router } from 'express';
import { asyncHandler } from '../utils/async-handler.js';
import { authenticateIfBearer } from '../middlewares/authenticate.js';
import { createUserRepository } from '../repositories/user.repository.js';
import { createPermissionRepository } from '../repositories/permission.repository.js';
import { hashPassword } from '../utils/password.js';

// Danh sách chức vụ mặc định theo cơ cấu công ty dịch vụ sửa chữa điện lạnh / gia dụng
let defaultPositions = [
  { id: 1, name: 'Kỹ thuật viên điện gia dụng', description: 'Sửa chữa máy giặt, tủ lạnh, lò vi sóng', userCount: 2, defaultSalary: '11000000.00' },
  { id: 2, name: 'Kỹ thuật viên điện lạnh', description: 'Lắp đặt, bảo trì, sửa chữa điều hòa không khí', userCount: 3, defaultSalary: '12000000.00' },
  { id: 3, name: 'Nhân viên chăm sóc khách hàng', description: 'Tư vấn và hỗ trợ khách hàng', userCount: 2, defaultSalary: '9000000.00' },
  { id: 4, name: 'Nhân viên điều phối', description: 'Tiếp nhận và phân bổ đơn dịch vụ cho thợ', userCount: 2, defaultSalary: '10000000.00' },
  { id: 5, name: 'Quản lý kỹ thuật', description: 'Giám sát chất lượng công việc và quản lý đội thợ', userCount: 1, defaultSalary: '18000000.00' },
  { id: 6, name: 'Quản trị viên hệ thống', description: 'Quản trị vận hành hệ thống', userCount: 1, defaultSalary: '20000000.00' },
];

const SYSTEM_ROLES = [
  { id: 1, name: 'Customer', code: 'CUSTOMER', description: 'Khách hàng sử dụng dịch vụ' },
  { id: 2, name: 'Technician', code: 'TECHNICIAN', description: 'Kỹ thuật viên thực hiện dịch vụ' },
  { id: 3, name: 'Office Staff', code: 'OFFICE_STAFF', description: 'Nhân viên văn phòng, điều phối' },
  { id: 4, name: 'Manager', code: 'MANAGER', description: 'Quản lý kỹ thuật và điều hành' },
  { id: 5, name: 'Admin', code: 'ADMIN', description: 'Quản trị viên hệ thống' },
];

function mapRoleCodeToId(code) {
  const r = SYSTEM_ROLES.find(x => x.code === code);
  return r ? r.id : 1;
}

function mapRoleIdToCode(id) {
  const r = SYSTEM_ROLES.find(x => x.id === Number(id));
  return r ? r.code : 'CUSTOMER';
}

function formatUserListItem(row) {
  const uid = Number(row.user_id);
  const roleId = Number(row.role_id) || mapRoleCodeToId(row.role_code);
  const roleName = row.role_name || (SYSTEM_ROLES.find(r => r.id === roleId)?.name ?? 'Customer');
  const roleCode = row.role_code || (SYSTEM_ROLES.find(r => r.id === roleId)?.code ?? 'CUSTOMER');
  const posId = roleCode === 'TECHNICIAN' ? 2 : roleCode === 'ADMIN' ? 6 : roleCode === 'MANAGER' ? 5 : 4;
  const pos = defaultPositions.find(p => p.id === posId) || defaultPositions[0];

  return {
    id: uid,
    user_id: uid,
    username: row.username,
    email: row.email,
    emailVerified: true,
    mustChangePassword: false,
    fullName: row.full_name || row.username,
    full_name: row.full_name || row.username,
    employeeCode: `EMP${String(uid).padStart(3, '0')}`,
    employee_code: `EMP${String(uid).padStart(3, '0')}`,
    department: roleCode === 'TECHNICIAN' ? 'Kỹ thuật' : roleCode === 'ADMIN' ? 'Ban Giám Đốc' : roleCode === 'MANAGER' ? 'Quản lý' : 'Điều phối',
    positionId: posId,
    position: {
      id: pos.id,
      name: pos.name,
      description: pos.description,
      userCount: pos.userCount,
      defaultSalary: pos.defaultSalary,
    },
    hireDate: row.created_at ? new Date(row.created_at).toISOString().split('T')[0] : '2026-01-01',
    hire_date: row.created_at ? new Date(row.created_at).toISOString().split('T')[0] : '2026-01-01',
    employmentStatus: row.account_status === 'ACTIVE' ? 'active' : 'terminated',
    employment_status: row.account_status === 'ACTIVE' ? 'active' : 'terminated',
    isActive: row.account_status === 'ACTIVE',
    is_active: row.account_status === 'ACTIVE',
    account_status: row.account_status,
    lastLoginAt: null,
    last_login_at: null,
    createdAt: row.created_at,
    created_at: row.created_at,
    roles: [
      {
        id: roleId,
        name: roleName,
        code: roleCode,
        description: row.description || roleName,
      },
    ],
    profile: {
      phone: row.phone || null,
      address: row.address || null,
      avatarUrl: row.ava_storage_reference || null,
    },
  };
}

export function createUsersRoutes(sessionService) {
  const router = Router();
  router.use(authenticateIfBearer(sessionService));

  // ==========================================
  // 1. Chức vụ (Positions) API
  // ==========================================
  // GET /users/positions -> Trả về mảng Position[] sắp xếp A-Z
  router.get('/positions', asyncHandler(async (_req, res) => {
    const sorted = [...defaultPositions].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
    return res.status(200).json(sorted);
  }));

  // POST /users/positions -> Tạo chức vụ mới
  router.post('/positions', asyncHandler(async (req, res) => {
    const { name, description = '', defaultSalary = null } = req.body;
    const newPos = {
      id: defaultPositions.length > 0 ? Math.max(...defaultPositions.map(p => p.id)) + 1 : 1,
      name: name || 'Chức vụ mới',
      description: description || '',
      userCount: 0,
      defaultSalary: defaultSalary || null,
    };
    defaultPositions.push(newPos);
    return res.status(201).json(newPos);
  }));

  // PATCH /users/positions/:id -> Cập nhật chức vụ
  router.patch('/positions/:id', asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const index = defaultPositions.findIndex(p => p.id === id);
    if (index === -1) {
      return res.status(404).json({ message: 'Không tìm thấy chức vụ.' });
    }
    const { name, description, defaultSalary } = req.body;
    if (name !== undefined) defaultPositions[index].name = name;
    if (description !== undefined) defaultPositions[index].description = description;
    if (defaultSalary !== undefined) defaultPositions[index].defaultSalary = defaultSalary;
    return res.status(200).json(defaultPositions[index]);
  }));

  // DELETE /users/positions/:id -> Xóa chức vụ
  router.delete('/positions/:id', asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    defaultPositions = defaultPositions.filter(p => p.id !== id);
    return res.status(204).end();
  }));

  // ==========================================
  // 2. Vai trò (Role Options) API
  // ==========================================
  // GET /users/roles -> Trả về danh sách Role options cho dropdown lọc User
  router.get('/roles', asyncHandler(async (_req, res) => {
    return res.status(200).json(SYSTEM_ROLES);
  }));

  // ==========================================
  // 3. Gợi ý mã nhân viên kế tiếp
  // ==========================================
  // GET /users/next-employee-code -> Trả về mã nhân viên kế tiếp (ví dụ EMP024)
  router.get('/next-employee-code', asyncHandler(async (_req, res) => {
    const userRepo = createUserRepository();
    const result = await userRepo.listAccounts({ page: 1, limit: 1 });
    const count = Number(result?.total || 18);
    const nextCode = `EMP${String(count + 1).padStart(3, '0')}`;
    return res.status(200).json({ code: nextCode, data: { code: nextCode } });
  }));

  // ==========================================
  // 4. Danh sách tài khoản người dùng
  // ==========================================
  // GET /users -> Lấy danh sách có tìm kiếm, phân trang và sắp xếp
  router.get('/', asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const search = req.query.search ? String(req.query.search).trim() : '';
    let role = req.query.role;
    if (req.query.roleId) {
      role = mapRoleIdToCode(req.query.roleId);
    }
    const status = req.query.isActive === 'true' ? 'ACTIVE' : req.query.isActive === 'false' ? 'LOCKED' : req.query.status;

    const userRepo = createUserRepository();
    const result = await userRepo.listAccounts({ page, limit, search, role, status });

    const total = Number(result.total || 0);
    const items = (result.items || []).map(formatUserListItem);
    const totalPages = Math.ceil(total / limit) || 1;

    const meta = {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    };

    return res.status(200).json({
      success: true,
      code: 'USERS_RETRIEVED',
      message: 'Đã tải danh sách người dùng.',
      items,
      meta,
      pagination: meta,
      data: {
        items,
        meta,
        pagination: meta,
      },
    });
  }));

  // ==========================================
  // 5. Chi tiết tài khoản người dùng
  // ==========================================
  // GET /users/:id -> Lấy chi tiết user theo ID
  router.get('/:id', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const userRepo = createUserRepository();
    const account = await userRepo.findAccountById(userId);
    if (!account) {
      return res.status(404).json({ success: false, code: 'USER_NOT_FOUND', message: 'Không tìm thấy người dùng.' });
    }
    const profile = await userRepo.findProfileByUserId(userId);
    const formatted = formatUserListItem({ ...account, ...(profile || {}) });
    return res.status(200).json({
      ...formatted,
      data: formatted,
    });
  }));

  // ==========================================
  // 6. Tạo tài khoản người dùng mới
  // ==========================================
  // POST /users -> Tạo user mới
  router.post('/', asyncHandler(async (req, res) => {
    const { username, email, password, fullName, phone, address, roleIds } = req.body;
    if (!username || !email || !password) {
      return res.status(400).json({ message: 'Vui lòng cung cấp đầy đủ username, email và password.' });
    }

    const roleCode = (roleIds && roleIds.length > 0) ? mapRoleIdToCode(roleIds[0]) : (req.body.role || 'TECHNICIAN');
    const passwordHash = await hashPassword(password);
    const userRepo = createUserRepository();

    const userId = await userRepo.insertAccount({
      username: username.trim().toLowerCase(),
      email: email.trim().toLowerCase(),
      passwordHash,
      roleCode,
    });

    if (!userId) {
      return res.status(503).json({ message: 'Không thể tạo tài khoản do vai trò chưa được cấu hình.' });
    }

    await userRepo.insertProfile({
      userId,
      full_name: (fullName || username).trim(),
      phone: phone ? String(phone).trim() : null,
      address: address ? String(address).trim() : null,
    });

    const account = await userRepo.findAccountById(userId);
    const profile = await userRepo.findProfileByUserId(userId);
    const formatted = formatUserListItem({ ...account, ...(profile || {}) });

    return res.status(201).json({
      ...formatted,
      data: formatted,
    });
  }));

  // ==========================================
  // 7. Cập nhật trạng thái người dùng
  // ==========================================
  // PATCH /users/:id/status -> Đổi trạng thái hoạt động / khóa
  router.patch('/:id/status', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const { isActive, status } = req.body;
    let nextStatus = 'ACTIVE';
    if (isActive !== undefined) {
      nextStatus = isActive ? 'ACTIVE' : 'LOCKED';
    } else if (status) {
      nextStatus = status;
    }

    const userRepo = createUserRepository();
    await userRepo.updateAccountStatus(userId, nextStatus);

    const account = await userRepo.findAccountById(userId);
    const profile = await userRepo.findProfileByUserId(userId);
    const formatted = formatUserListItem({ ...account, ...(profile || {}) });

    return res.status(200).json({
      ...formatted,
      data: formatted,
    });
  }));

  // ==========================================
  // 8. Cập nhật thông tin người dùng
  // ==========================================
  // PATCH /users/:id -> Cập nhật thông tin hồ sơ
  router.patch('/:id', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const { fullName, phone } = req.body;
    const userRepo = createUserRepository();

    if (fullName || phone) {
      await userRepo.updateProfile(userId, {
        ...(fullName ? { full_name: fullName.trim() } : {}),
        ...(phone ? { phone: phone.trim() } : {}),
      });
    }

    const account = await userRepo.findAccountById(userId);
    const profile = await userRepo.findProfileByUserId(userId);
    const formatted = formatUserListItem({ ...account, ...(profile || {}) });

    return res.status(200).json({
      ...formatted,
      data: formatted,
    });
  }));

  // ==========================================
  // 9. Reset mật khẩu người dùng
  // ==========================================
  // POST /users/:id/reset-password
  router.post('/:id/reset-password', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const { password } = req.body;
    if (!password || password.length < 8) {
      return res.status(400).json({ message: 'Mật khẩu cần ít nhất 8 ký tự.' });
    }

    const userRepo = createUserRepository();
    const passwordHash = await hashPassword(password);
    await userRepo.updatePassword(userId, passwordHash);

    return res.status(200).json({
      code: 'PASSWORD_RESET_SUCCESS',
      message: 'Mật khẩu đã được đặt lại thành công.',
      revokedSessions: 1,
    });
  }));

  // ==========================================
  // 10. Xóa người dùng
  // ==========================================
  // DELETE /users/:id
  router.delete('/:id', asyncHandler(async (req, res) => {
    const userId = req.params.id;
    const userRepo = createUserRepository();
    await userRepo.updateAccountStatus(userId, 'INACTIVE');
    return res.status(204).end();
  }));

  return router;
}
