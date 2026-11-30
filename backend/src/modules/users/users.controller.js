import { asyncHandler } from '../../shared/utils/async-handler.js';
import { formatPosition } from './users.mapper.js';

// Chuyển HTTP sang service; giữ nguyên định dạng phản hồi FE đang dùng cho /users.
export function createUsersController(service) {
  // Lưu ý: /users trả JSON thô (không qua success()), khác envelope chung của API.
  return {
    // Hồ sơ của chính mình / tự sửa hồ sơ (kèm file avatar nếu có).
    me: asyncHandler(async (req, res) => res.json(await service.getMe(req.auth.account.user_id))),

    updateMe: asyncHandler(async (req, res) =>
      res.json(await service.updateMe(req.auth.account.user_id, req.body, req.files?.[0]))),

    // Dữ liệu cho bộ lọc/form: vai trò, chức vụ, mã NV gợi ý.
    roles: asyncHandler(async (_req, res) => res.status(200).json(await service.listRoles())),

    positions: asyncHandler(async (req, res) => res.status(200).json(await service.listPositions(req.query))),

    nextEmployeeCode: asyncHandler(async (_req, res) => res.status(200).json(await service.getNextEmployeeCode())),

    // Danh sách nhân sự có lọc/phân trang.
    list: asyncHandler(async (req, res) =>
      res.status(200).json(await service.listUsers(req.query))),

    // Chi tiết một người, che CCCD/ngân hàng theo role người xem; không có thì 404 dạng { message }.
    detail: asyncHandler(async (req, res) => {
      const user = await service.getUser(req.params.id, req.auth.account.role.role_code);
      if (!user) return res.status(404).json({ message: 'Không tìm thấy người dùng.' });
      return res.status(200).json(user);
    }),

    // Tạo / sửa / ẩn chức vụ.
    createPosition: asyncHandler(async (req, res) => {
      const created = await service.createPosition(req.auth.account.user_id, req.body);
      return res.status(201).json(formatPosition(created));
    }),

    updatePosition: asyncHandler(async (req, res) => {
      const position = await service.updatePosition(req.auth.account.user_id, req.params.id, req.body);
      return res.status(200).json(formatPosition(position));
    }),

    deactivatePosition: asyncHandler(async (req, res) => {
      await service.deactivatePosition(req.auth.account.user_id, req.params.id);
      return res.status(204).send();
    }),

    // Tạo tài khoản nhân sự (kèm file avatar nếu có), trả 201.
    create: asyncHandler(async (req, res) =>
      res.status(201).json(await service.create(req.auth.account.user_id, req.body, req.files?.[0]))),

    // Khóa/mở tài khoản, đổi tình trạng làm việc.
    updateStatus: asyncHandler(async (req, res) =>
      res.json(await service.updateStatus(req.auth.account.user_id, req.params.id, req.body))),

    // Sửa thông tin nhân sự (kèm file avatar nếu có).
    update: asyncHandler(async (req, res) =>
      res.status(200).json(await service.update(req.auth.account.user_id, req.params.id, req.body, req.files?.[0]))),

    // Đặt lại mật khẩu cho người khác.
    resetPassword: asyncHandler(async (req, res) =>
      res.json(await service.resetPassword(req.auth.account.user_id, req.params.id, req.body))),

    // Đổi vai trò (và có thể đổi chức vụ cùng lúc).
    assignRole: asyncHandler(async (req, res) =>
      res.json(await service.assignRole(req.auth.account.user_id, req.params.id, req.body))),

    // Xóa mềm (khóa tài khoản), trả 204.
    deactivate: asyncHandler(async (req, res) => {
      await service.deactivate(req.auth.account.user_id, req.params.id);
      return res.status(204).send();
    }),
  };
}
