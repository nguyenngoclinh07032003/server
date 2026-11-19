import { asyncHandler } from '../../shared/utils/async-handler.js';
import { formatPosition } from './users.mapper.js';

// Chuyển HTTP sang service; giữ nguyên định dạng phản hồi FE đang dùng cho /users.
export function createUsersController(service) {
  return {
    me: asyncHandler(async (req, res) => res.json(await service.getMe(req.auth.account.user_id))),

    updateMe: asyncHandler(async (req, res) =>
      res.json(await service.updateMe(req.auth.account.user_id, req.body, req.files?.[0]))),

    roles: asyncHandler(async (_req, res) => res.status(200).json(await service.listRoles())),

    positions: asyncHandler(async (req, res) => res.status(200).json(await service.listPositions(req.query))),

    nextEmployeeCode: asyncHandler(async (_req, res) => res.status(200).json(await service.getNextEmployeeCode())),

    list: asyncHandler(async (req, res) =>
      res.status(200).json(await service.listUsers(req.query))),

    detail: asyncHandler(async (req, res) => {
      const user = await service.getUser(req.params.id, req.auth.account.role.role_code);
      if (!user) return res.status(404).json({ message: 'User not found.' });
      return res.status(200).json(user);
    }),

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

    create: asyncHandler(async (req, res) =>
      res.status(201).json(await service.create(req.auth.account.user_id, req.body, req.files?.[0]))),

    updateStatus: asyncHandler(async (req, res) =>
      res.json(await service.updateStatus(req.auth.account.user_id, req.params.id, req.body))),

    update: asyncHandler(async (req, res) =>
      res.status(200).json(await service.update(req.auth.account.user_id, req.params.id, req.body, req.files?.[0]))),

    resetPassword: asyncHandler(async (req, res) =>
      res.json(await service.resetPassword(req.auth.account.user_id, req.params.id, req.body))),

    assignRole: asyncHandler(async (req, res) =>
      res.json(await service.assignRole(req.auth.account.user_id, req.params.id, req.body))),

    deactivate: asyncHandler(async (req, res) => {
      await service.deactivate(req.auth.account.user_id, req.params.id);
      return res.status(204).send();
    }),
  };
}
