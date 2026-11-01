import { Router } from 'express';
import { Op } from 'sequelize';
import { getModels } from '../models/sequelize.models.js';
import { asyncHandler } from '../utils/async-handler.js';
import { hashPassword } from '../utils/password.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireRole, requireAnyRole } from '../middlewares/authorize.js';
import { AppError } from '../utils/app-error.js';

export function createUsersRoutes(sessionService) {
  const router = Router();
  const models = getModels();

  // Helper format user item
  function formatUser(u) {
    const prof = u.profile || {};
    const pos = prof.position;
    const empCode = u.employee_code || `NV${String(u.user_id).padStart(3, '0')}`;
    return {
      id: Number(u.user_id),
      username: u.username,
      email: u.email || '',
      emailVerified: true,
      mustChangePassword: false,
      fullName: prof.full_name || u.username,
      employeeCode: empCode,
      department: prof.department || null,
      positionId: prof.position_id ? Number(prof.position_id) : null,
      position: pos ? {
        id: Number(pos.position_id),
        name: pos.name,
        description: pos.description,
        defaultSalary: pos.default_salary ? String(pos.default_salary) : null,
      } : null,
      hireDate: prof.hire_date || null,
      employmentStatus: prof.employment_status || 'active',
      isActive: u.account_status === 'ACTIVE',
      lastLoginAt: u.last_login_at || null,
      createdAt: u.created_at,
      roles: u.role ? [{
        id: Number(u.role.role_id),
        name: u.role.role_code,
        description: u.role.role_name,
      }] : [],
      profile: {
        phone: prof.phone || null,
        address: prof.address || null,
        idCardNumber: prof.id_card_number || null,
        dateOfBirth: prof.date_of_birth || null,
        bankAccount: prof.bank_account || null,
        bankName: prof.bank_name || null,
      },
    };
  }

  // =========================================================================
  // TẦNG 1: BẮT BUỘC ĐĂNG NHẬP (AUTHENTICATION)
  // Mọi request vào /users bắt buộc phải có Bearer Token phiên đăng nhập còn hạn.
  // Chưa đăng nhập -> Trả ngay mã 401 UNAUTHENTICATED.
  // =========================================================================
  router.use(authenticate(sessionService));

  // =========================================================================
  // TẦNG 2: PHÂN QUYỀN ĐỌC DỮ LIỆU (READ RBAC)
  // Chỉ cho phép ADMIN và MANAGER xem thông tin danh sách nhân viên, chức vụ, vai trò.
  // Các vai trò khác như CUSTOMER hoặc TECHNICIAN táy máy gọi URL sẽ bị chặn với mã 403 FORBIDDEN.
  // =========================================================================

  // 1. GET /users/roles - Danh sách vai trò cho bộ lọc
  router.get('/roles', requireAnyRole('ADMIN', 'MANAGER'), asyncHandler(async (_req, res) => {
    const roles = await models.role.findAll({
      order: [['role_id', 'ASC']],
    });
    const result = roles.map(r => ({
      id: Number(r.role_id),
      name: r.role_code,
      description: r.role_name || r.description,
    }));
    return res.status(200).json(result);
  }));

  // 2. GET /users/positions - Danh sách chức vụ
  router.get('/positions', requireAnyRole('ADMIN', 'MANAGER'), asyncHandler(async (_req, res) => {
    const positions = await models.position.findAll({
      where: { is_active: true },
      order: [['name', 'ASC']],
    });

    const profiles = await models.user_information.findAll({
      attributes: ['position_id'],
      where: { position_id: { [Op.ne]: null } },
      raw: true,
    });
    const countMap = {};
    for (const p of profiles) {
      const pid = String(p.position_id);
      countMap[pid] = (countMap[pid] || 0) + 1;
    }

    const result = positions.map(p => ({
      id: Number(p.position_id),
      name: p.name,
      description: p.description,
      userCount: countMap[String(p.position_id)] || 0,
      defaultSalary: p.default_salary ? String(p.default_salary) : null,
    }));
    return res.status(200).json(result);
  }));

  // 3. GET /users/next-employee-code - Gợi ý mã NV tiếp theo
  router.get('/next-employee-code', requireAnyRole('ADMIN', 'MANAGER'), asyncHandler(async (_req, res) => {
    const users = await models.user_account.findAll({
      attributes: ['user_id', 'employee_code'],
      raw: true,
    });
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
    const nextCode = `NV${String(maxNum + 1).padStart(3, '0')}`;
    return res.status(200).json({ code: nextCode });
  }));

  // 4. GET /users - Lấy danh sách nhân sự (Hỗ trợ phân trang, lọc, tìm kiếm)
  router.get('/', requireAnyRole('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(10, parseInt(req.query.limit, 10) || 20));
    const offset = (page - 1) * limit;

    const where = {};
    if (req.query.isActive !== undefined && req.query.isActive !== '') {
      const active = req.query.isActive === 'true' || req.query.isActive === true;
      where.account_status = active ? 'ACTIVE' : { [Op.ne]: 'ACTIVE' };
    }
    if (req.query.roleId && req.query.roleId !== 'all') {
      where.role_id = req.query.roleId;
    }

    const profileWhere = {};
    if (req.query.employmentStatus && req.query.employmentStatus !== 'all') {
      profileWhere.employment_status = req.query.employmentStatus;
    }

    if (req.query.search) {
      const pattern = `%${req.query.search.trim()}%`;
      where[Op.or] = [
        { username: { [Op.iLike]: pattern } },
        { email: { [Op.iLike]: pattern } },
        { employee_code: { [Op.iLike]: pattern } },
        { '$profile.full_name$': { [Op.iLike]: pattern } },
        { '$profile.department$': { [Op.iLike]: pattern } },
        { '$profile.phone$': { [Op.iLike]: pattern } },
      ];
    }

    const sortOrder = (req.query.order || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const sortField = req.query.sortBy || 'created_at';

    let order = [['created_at', sortOrder]];
    if (sortField === 'username') order = [['username', sortOrder]];
    else if (sortField === 'employee_code') order = [['employee_code', sortOrder]];
    else if (sortField === 'full_name') order = [[{ model: models.user_information, as: 'profile' }, 'full_name', sortOrder]];
    else if (sortField === 'department') order = [[{ model: models.user_information, as: 'profile' }, 'department', sortOrder]];
    else if (sortField === 'hire_date') order = [[{ model: models.user_information, as: 'profile' }, 'hire_date', sortOrder]];
    else if (sortField === 'last_login_at') order = [['last_login_at', sortOrder]];

    const { count, rows } = await models.user_account.findAndCountAll({
      where,
      include: [
        { model: models.role, as: 'role', attributes: ['role_id', 'role_code', 'role_name'] },
        {
          model: models.user_information,
          as: 'profile',
          where: Object.keys(profileWhere).length ? profileWhere : undefined,
          required: false,
          include: [
            { model: models.position, as: 'position', attributes: ['position_id', 'name', 'description', 'default_salary'] },
          ],
        },
      ],
      order,
      limit,
      offset,
      distinct: true,
    });

    const items = rows.map(formatUser);
    const totalPages = Math.ceil(count / limit) || 1;

    const response = {
      items,
      meta: {
        page,
        limit,
        total: count,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
      success: true,
      code: 'USERS_RETRIEVED',
      message: 'Đã tải danh sách nhân sự thành công.',
      data: {
        items,
        meta: {
          page,
          limit,
          total: count,
          totalPages,
          hasNext: page < totalPages,
          hasPrev: page > 1,
        },
      },
    };

    return res.status(200).json(response);
  }));

  // 5. GET /users/:id - Chi tiết nhân sự
  router.get('/:id', requireAnyRole('ADMIN', 'MANAGER'), asyncHandler(async (req, res) => {
    const u = await models.user_account.findByPk(req.params.id, {
      include: [
        { model: models.role, as: 'role' },
        {
          model: models.user_information,
          as: 'profile',
          include: [{ model: models.position, as: 'position' }],
        },
      ],
    });
    if (!u) return res.status(404).json({ message: 'Không tìm thấy người dùng.' });
    return res.status(200).json(formatUser(u));
  }));

  // =========================================================================
  // TẦNG 3: PHÂN QUYỀN THAO TÁC GHI / XÓA / ĐỔI MẬT KHẨU (MUTATE RBAC)
  // BẮT BUỘC DUY NHẤT VAI TRÒ ADMIN MỚI ĐƯỢC PHÉP THỰC HIỆN!
  // =========================================================================

  // 6. POST /users/positions - Tạo chức vụ mới
  router.post('/positions', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const { name, description, defaultSalary } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ message: 'Tên chức vụ không được để trống.' });
    }
    const created = await models.position.create({
      name: name.trim(),
      description: description?.trim() || null,
      default_salary: defaultSalary ? Number(defaultSalary) : null,
      is_active: true,
    });
    return res.status(201).json({
      id: Number(created.position_id),
      name: created.name,
      description: created.description,
      userCount: 0,
      defaultSalary: created.default_salary ? String(created.default_salary) : null,
    });
  }));

  // 7. PATCH /users/positions/:id - Cập nhật chức vụ
  router.patch('/positions/:id', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const { name, description, defaultSalary } = req.body;
    const pos = await models.position.findByPk(req.params.id);
    if (!pos) return res.status(404).json({ message: 'Không tìm thấy chức vụ.' });

    const updates = {};
    if (name !== undefined) updates.name = name.trim();
    if (description !== undefined) updates.description = description ? description.trim() : null;
    if (defaultSalary !== undefined) updates.default_salary = defaultSalary ? Number(defaultSalary) : null;

    await pos.update(updates);
    return res.status(200).json({
      id: Number(pos.position_id),
      name: pos.name,
      description: pos.description,
      userCount: 0,
      defaultSalary: pos.default_salary ? String(pos.default_salary) : null,
    });
  }));

  // 8. DELETE /users/positions/:id - Xóa / Ẩn chức vụ
  router.delete('/positions/:id', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const pos = await models.position.findByPk(req.params.id);
    if (!pos) return res.status(404).json({ message: 'Không tìm thấy chức vụ.' });

    const inUse = await models.user_information.count({ where: { position_id: req.params.id } });
    if (inUse > 0) {
      return res.status(422).json({ code: 'POSITION_IN_USE', message: 'Chức vụ đang có nhân sự đảm nhiệm, không thể xóa.' });
    }
    await pos.update({ is_active: false });
    return res.status(204).send();
  }));

  // 9. POST /users - Tạo nhân sự mới
  router.post('/', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const {
      username, password, email, fullName, employeeCode,
      department, positionId, hireDate, employmentStatus, roleIds, profile,
    } = req.body;

    if (!username || !password) {
      return res.status(400).json({ message: 'Username và mật khẩu là bắt buộc.' });
    }

    const existing = await models.user_account.findOne({
      where: { [Op.or]: [{ username: username.toLowerCase().trim() }, { email: (email || '').toLowerCase().trim() }] },
    });
    if (existing) {
      return res.status(409).json({ message: 'Tên đăng nhập hoặc email đã tồn tại.' });
    }

    const passwordHash = await hashPassword(password);
    const roleId = (Array.isArray(roleIds) && roleIds.length > 0) ? roleIds[0] : 4; // Mặc định KTV

    const account = await models.user_account.create({
      username: username.toLowerCase().trim(),
      email: (email || '').toLowerCase().trim(),
      password_hash: passwordHash,
      role_id: roleId,
      account_status: 'ACTIVE',
      employee_code: employeeCode?.trim() || null,
    });

    await models.user_information.create({
      user_id: account.user_id,
      full_name: fullName?.trim() || username,
      department: department?.trim() || 'Kỹ thuật',
      position_id: positionId ? Number(positionId) : null,
      hire_date: hireDate || null,
      employment_status: employmentStatus || 'active',
      phone: profile?.phone || null,
      address: profile?.address || null,
      id_card_number: profile?.idCardNumber || null,
      date_of_birth: profile?.dateOfBirth || null,
      bank_account: profile?.bankAccount || null,
      bank_name: profile?.bankName || null,
    });

    const fullUser = await models.user_account.findByPk(account.user_id, {
      include: [
        { model: models.role, as: 'role' },
        { model: models.user_information, as: 'profile', include: [{ model: models.position, as: 'position' }] },
      ],
    });
    return res.status(201).json(formatUser(fullUser));
  }));

  // 10. PATCH /users/:id/status - Cập nhật trạng thái (Khóa / Mở khóa)
  router.patch('/:id/status', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const { isActive, employmentStatus } = req.body;
    const u = await models.user_account.findByPk(req.params.id, {
      include: [{ model: models.role, as: 'role' }],
    });
    if (!u) return res.status(404).json({ message: 'Không tìm thấy người dùng.' });

    // Bảo vệ không cho khóa Quản trị viên (ADMIN) cuối cùng
    if (isActive !== undefined && !isActive && u.role?.role_code === 'ADMIN') {
      const activeAdmins = await models.user_account.count({
        where: { account_status: 'ACTIVE' },
        include: [{ model: models.role, as: 'role', where: { role_code: 'ADMIN' } }],
      });
      if (activeAdmins <= 1) {
        throw new AppError(400, 'CANNOT_LOCK_LAST_ADMIN', 'Không thể vô hiệu hóa Quản trị viên (ADMIN) cuối cùng.');
      }
    }

    if (isActive !== undefined) {
      await u.update({ account_status: isActive ? 'ACTIVE' : 'LOCKED' });
    }

    if (employmentStatus !== undefined) {
      await models.user_information.update(
        { employment_status: employmentStatus },
        { where: { user_id: req.params.id } },
      );
    }

    const updated = await models.user_account.findByPk(req.params.id, {
      include: [
        { model: models.role, as: 'role' },
        { model: models.user_information, as: 'profile', include: [{ model: models.position, as: 'position' }] },
      ],
    });
    return res.status(200).json(formatUser(updated));
  }));

  // 11. PATCH /users/:id - Cập nhật thông tin nhân sự
  router.patch('/:id', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const { email, fullName, employeeCode, department, positionId, hireDate, profile } = req.body;
    const u = await models.user_account.findByPk(req.params.id);
    if (!u) return res.status(404).json({ message: 'Không tìm thấy người dùng.' });

    const accountUpdates = {};
    if (email !== undefined) accountUpdates.email = email.toLowerCase().trim();
    if (employeeCode !== undefined) accountUpdates.employee_code = employeeCode ? employeeCode.trim() : null;
    if (Object.keys(accountUpdates).length > 0) {
      await u.update(accountUpdates);
    }

    const infoUpdates = {};
    if (fullName !== undefined) infoUpdates.full_name = fullName ? fullName.trim() : u.username;
    if (department !== undefined) infoUpdates.department = department ? department.trim() : null;
    if (positionId !== undefined) infoUpdates.position_id = positionId ? Number(positionId) : null;
    if (hireDate !== undefined) infoUpdates.hire_date = hireDate || null;
    if (profile?.phone !== undefined) infoUpdates.phone = profile.phone || null;
    if (profile?.address !== undefined) infoUpdates.address = profile.address || null;
    if (profile?.idCardNumber !== undefined) infoUpdates.id_card_number = profile.idCardNumber || null;
    if (profile?.dateOfBirth !== undefined) infoUpdates.date_of_birth = profile.dateOfBirth || null;
    if (profile?.bankAccount !== undefined) infoUpdates.bank_account = profile.bankAccount || null;
    if (profile?.bankName !== undefined) infoUpdates.bank_name = profile.bankName || null;

    if (Object.keys(infoUpdates).length > 0) {
      await models.user_information.update(infoUpdates, { where: { user_id: req.params.id } });
    }

    const updated = await models.user_account.findByPk(req.params.id, {
      include: [
        { model: models.role, as: 'role' },
        { model: models.user_information, as: 'profile', include: [{ model: models.position, as: 'position' }] },
      ],
    });
    return res.status(200).json(formatUser(updated));
  }));

  // 12. POST /users/:id/reset-password - Đặt lại mật khẩu
  router.post('/:id/reset-password', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const { password } = req.body;
    if (!password) return res.status(400).json({ message: 'Mật khẩu mới là bắt buộc.' });

    const u = await models.user_account.findByPk(req.params.id);
    if (!u) return res.status(404).json({ message: 'Không tìm thấy người dùng.' });

    const passwordHash = await hashPassword(password);
    await u.update({ password_hash: passwordHash });

    return res.status(200).json({
      code: 'PASSWORD_RESET_SUCCESS',
      message: 'Đặt lại mật khẩu thành công.',
      revokedSessions: 1,
    });
  }));

  // 13. POST /users/:id/roles - Gán vai trò
  router.post('/:id/roles', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const { roleId } = req.body;
    const u = await models.user_account.findByPk(req.params.id);
    if (!u) return res.status(404).json({ message: 'Không tìm thấy người dùng.' });
    if (roleId) {
      await u.update({ role_id: roleId });
    }
    return res.status(200).json({ success: true, message: 'Đã gán vai trò thành công.' });
  }));

  // 14. DELETE /users/:id - Xóa người dùng (Vô hiệu hóa)
  router.delete('/:id', requireRole('ADMIN'), asyncHandler(async (req, res) => {
    const u = await models.user_account.findByPk(req.params.id, {
      include: [{ model: models.role, as: 'role' }],
    });
    if (!u) return res.status(404).json({ message: 'Không tìm thấy người dùng.' });

    if (u.role?.role_code === 'ADMIN') {
      const activeAdmins = await models.user_account.count({
        where: { account_status: 'ACTIVE' },
        include: [{ model: models.role, as: 'role', where: { role_code: 'ADMIN' } }],
      });
      if (activeAdmins <= 1) {
        throw new AppError(400, 'CANNOT_DELETE_LAST_ADMIN', 'Không thể xóa Quản trị viên (ADMIN) cuối cùng.');
      }
    }

    await u.update({ account_status: 'LOCKED' });
    return res.status(204).send();
  }));

  return router;
}
