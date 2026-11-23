import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createAttendanceRepository } from './attendance.repository.js';
import { toShift } from './attendance.mapper.js';
import { idParams, shiftCreateSchema, shiftUpdateSchema } from './attendance.validator.js';

// log: logger con 'WorkShifts'; notFound: lỗi 404; isUnique (23505 = trùng mã ca); isFkBlocked (23503 = ca đang có lượt chấm).
const log = logger.child('WorkShifts');
const notFound = () => new AppError(404, 'SHIFT_NOT_FOUND', 'Shift not found.');
// Lỗi UNIQUE của PostgreSQL (23505), ở đây là trùng mã ca.
const isUnique = (error) => error?.parent?.code === '23505' || error?.original?.code === '23505';
// Lỗi khóa ngoại (23503): ca đã được tham chiếu bởi lượt chấm.
const isFkBlocked = (error) => error?.parent?.code === '23503' || error?.original?.code === '23503';

/**
 * Danh mục ca văn phòng (/shifts), như VietHaShop. Ca đã có lượt chấm thì không xóa được (422 SHIFT_IN_USE),
 * chỉ tắt. Sửa giờ ca chỉ áp dụng cho lượt chấm sau: lượt cũ đã chụp mã / tên / giờ lúc chấm.
 */
export function createWorkShiftsService({ transaction = withTransaction, repository = createAttendanceRepository } = {}) {
  const parseId = (raw) => parseOrThrow(idParams, { id: String(raw ?? '') }, 'Invalid shift ID.', 'id').id;

  return {
    // Toàn bộ danh mục ca (kể cả ca đã tắt).
    async list() {
      return (await repository().listShifts()).map(toShift);
    },

    // Một ca theo ID; không có -> 404.
    async get(rawId) {
      const shift = await repository().findShift(parseId(rawId));
      if (!shift) throw notFound();
      return toShift(shift);
    },

    // Tạo ca; không gửi sortOrder thì xếp cuối. Trùng mã -> 409 SHIFT_CODE_EXISTS.
    async create(actorId, input) {
      const data = parseOrThrow(shiftCreateSchema, input ?? {}, 'Invalid shift.');
      try {
        const shift = await transaction(async (client) => {
          const repo = repository(client);
          const id = await repo.insertShift({
            shift_code: data.code, shift_name: data.name, start_time: data.startTime, end_time: data.endTime,
            sort_order: data.sortOrder ?? await repo.nextSortOrder(), is_active: data.isActive ?? true,
            created_by: actorId, updated_by: actorId,
          });
          return repo.findShift(id);
        });
        log.operation('CREATE', 'work_shift', { shiftId: Number(shift.shift_id), code: shift.shift_code });
        return toShift(shift);
      } catch (error) {
        if (isUnique(error)) throw new AppError(409, 'SHIFT_CODE_EXISTS', 'Shift code already exists.', [{ field: 'code', message: 'Shift code already exists.' }]);
        throw error;
      }
    },

    // Sửa ca một phần; ghép giờ mới với giờ cũ rồi kiểm tra giờ bắt đầu khác giờ kết thúc.
    async update(actorId, rawId, input) {
      const shiftId = parseId(rawId);
      const data = parseOrThrow(shiftUpdateSchema, input ?? {}, 'Invalid shift.');
      try {
        const shift = await transaction(async (client) => {
          const repo = repository(client);
          const current = await repo.findShift(shiftId);
          if (!current) throw notFound();
          const start = data.startTime ?? current.start_hhmm;
          const end = data.endTime ?? current.end_hhmm;
          if (start === end) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid shift.', [{ field: 'endTime', message: 'endTime must differ from startTime.' }]);
          await repo.updateShift(shiftId, {
            shift_code: data.code, shift_name: data.name, start_time: data.startTime, end_time: data.endTime,
            sort_order: data.sortOrder, is_active: data.isActive, updated_by: actorId,
          });
          return repo.findShift(shiftId);
        });
        log.operation('UPDATE', 'work_shift', { shiftId: Number(shiftId) });
        return toShift(shift);
      } catch (error) {
        if (isUnique(error)) throw new AppError(409, 'SHIFT_CODE_EXISTS', 'Shift code already exists.', [{ field: 'code', message: 'Shift code already exists.' }]);
        throw error;
      }
    },

    // Xóa cứng ca chưa có lượt chấm nào; đã có -> 422 SHIFT_IN_USE (chỉ tắt được).
    async remove(rawId) {
      const shiftId = parseId(rawId);
      try {
        await transaction(async (client) => {
          const repo = repository(client);
          const current = await repo.findShift(shiftId);
          if (!current) throw notFound();
          if (Number(current.attendance_count) > 0)
            throw new AppError(422, 'SHIFT_IN_USE', 'This shift already has attendance records. Deactivate it instead.');
          await repo.deleteShift(shiftId);
        });
      } catch (error) {
        // Có lượt chấm vừa ghi song song: khóa ngoại RESTRICT chặn.
        if (isFkBlocked(error)) throw new AppError(422, 'SHIFT_IN_USE', 'This shift already has attendance records. Deactivate it instead.');
        throw error;
      }
      log.operation('DELETE', 'work_shift', { shiftId: Number(shiftId) });
    },
  };
}
