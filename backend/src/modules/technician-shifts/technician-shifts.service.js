import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../shared/utils/app-error.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { parseOrThrow } from '../../shared/utils/validation.js';
import { createTechnicianShiftsRepository } from './technician-shifts.repository.js';
import {
  MAX_SHIFT_HOURS, shiftParamsSchema, createShiftSchema, updateShiftSchema, shiftListQuerySchema,
  officeScheduleQuerySchema, technicianScheduleQuerySchema,
} from './technician-shifts.validator.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { workNotices } from '../notifications/work-notices.js';

// log: logger con gắn nhãn 'TechnicianShifts'.
const log = logger.child('TechnicianShifts');

// DAY_MS: 1 ngày tính theo ms; VN_OFFSET_MS: độ lệch múi giờ Việt Nam (+7 giờ).
const DAY_MS = 86_400_000;
const VN_OFFSET_MS = 7 * 3600_000;
// Làm sạch văn bản người dùng nhập; rỗng -> null.
const clean = (v) => (v ? sanitizeRichText(v) : null);
// Ngày hôm nay theo giờ VN, dạng YYYY-MM-DD.
const vnToday = (now) => new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
// [00:00 ngày from, 00:00 ngày sau to) theo giờ VN, dạng UTC — dùng làm khoảng lọc truy vấn DB.
const vnRange = (from, to = from) => ({
  start: new Date(`${from}T00:00:00+07:00`),
  end: new Date(new Date(`${to}T00:00:00+07:00`).getTime() + DAY_MS),
});

// Thông tin thợ trả cho FE; không join được tài khoản thì chỉ có ID.
const toTechnician = (t, fallbackId) => (t
  ? { technician_id: toId(t.user_id), full_name: t.profile?.full_name ?? t.username, employee_code: t.employee_code ?? null }
  : { technician_id: toId(fallbackId), full_name: null, employee_code: null });

// Một ca dạng trả cho FE.
const toShift = (s) => ({
  shift_id: toId(s.shift_id),
  technician: toTechnician(s.technician, s.technician_id),
  starts_at: toIsoTimestamp(s.starts_at),
  ends_at: toIsoTimestamp(s.ends_at),
  shift_status: s.shift_status,
  status_reason: s.status_reason ?? null,
});

// Một việc đã hẹn (phân công + lượt đến + đơn) dạng trả cho FE.
const toJob = (a) => ({
  assignment_id: toId(a.assignment_id),
  assignment_status: a.assignment_status,
  request_id: toId(a.visit.request.request_id),
  request_code: a.visit.request.request_code,
  request_status: a.visit.request.request_status,
  visit_number: toId(a.visit.visit_number),
  visit_status: a.visit.visit_status,
  scheduled_start: toIsoTimestamp(a.visit.scheduled_start),
  scheduled_end: toIsoTimestamp(a.visit.scheduled_end),
});

// Lỗi 400 về giờ ca, gắn vào trường ends_at.
const timeIssue = (message) => new AppError(400, 'VALIDATION_ERROR', 'Invalid shift.', [{ field: 'ends_at', message }]);
// Giờ kết thúc phải sau giờ bắt đầu và ca không dài quá MAX_SHIFT_HOURS.
function checkTimes(start, end) {
  if (end <= start) throw timeIssue('ends_at must be after starts_at.');
  if (end - start > MAX_SHIFT_HOURS * 3600_000) throw timeIssue(`A shift must be at most ${MAX_SHIFT_HOURS} hours.`);
}

// Ca làm việc của thợ (RP3 I.3.3, SUC-038). Chỉ để xem lịch: tự giao thợ (dispatch) KHÔNG dựa vào ca.
// Không xóa cứng: hủy ca = shift_status CANCELLED kèm lý do.
export function createTechnicianShiftsService({
  transaction = withTransaction,
  repository = createTechnicianShiftsRepository,
  now = () => new Date(),
  notifier = defaultNotifier,
} = {}) {
  // Khóa tài khoản thợ để tạo / sửa ca tuần tự; không phải thợ hoặc không có -> 404.
  async function lockTechnician(repo, technicianId) {
    const tech = await repo.lockTechnician(technicianId);
    if (!tech) throw new AppError(404, 'TECHNICIAN_NOT_FOUND', 'Technician not found.');
    return tech;
  }

  // Báo 409 SHIFT_OVERLAP nếu thợ đã có ca chưa hủy chồng giờ (trừ ca đang sửa).
  async function assertNoOverlap(repo, technicianId, start, end, exceptShiftId = null) {
    const clash = await repo.findOverlap(technicianId, start, end, exceptShiftId);
    if (clash) {
      throw new AppError(409, 'SHIFT_OVERLAP', 'The technician already has a shift in this time range.',
        [{ field: 'starts_at', message: `Overlaps shift ${toId(clash.shift_id)}.` }]);
    }
  }

  // Ghép ca + việc theo thợ, thứ tự: thợ có ca / việc sớm nhất trước.
  function groupByTechnician(shifts, jobs) {
    const byTech = new Map();
    const entry = (techId, tech) => {
      const key = String(techId);
      if (!byTech.has(key)) byTech.set(key, { technician: toTechnician(tech, techId), shifts: [], jobs: [] });
      return byTech.get(key);
    };
    for (const s of shifts) entry(s.technician_id, s.technician).shifts.push(toShift(s));
    for (const j of jobs) entry(j.technician_id, j.technician).jobs.push(toJob(j));
    return [...byTech.values()];
  }

  return {
    // GET /office/shifts?from=&to=&technician_id=&include_cancelled= — ca trong khoảng ngày (giờ VN).
    async listShifts(query) {
      const q = parseOrThrow(shiftListQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const { start, end } = vnRange(q.from, q.to);
      const rows = await repository().listShifts({
        start, end, technicianIds: q.technician_id ? [q.technician_id] : null, includeCancelled: q.include_cancelled === 'true',
      });
      return { from: q.from, to: q.to, items: rows.map(toShift) };
    },

    // POST /office/shifts — tạo ca cho thợ đang ACTIVE, không chồng ca cũ, rồi báo cho thợ.
    async createShift(actorId, input) {
      const data = parseOrThrow(createShiftSchema, input ?? {}, 'Invalid shift.');
      const start = new Date(data.starts_at);
      const end = new Date(data.ends_at);
      checkTimes(start, end);
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const tech = await lockTechnician(repo, data.technician_id);
        if (tech.account_status !== 'ACTIVE') throw new AppError(409, 'TECHNICIAN_INACTIVE', 'The technician account is not active.');
        await assertNoOverlap(repo, data.technician_id, start, end);
        const created = await repo.insertShift({
          technician_id: data.technician_id, starts_at: start, ends_at: end, shift_status: data.shift_status,
          status_reason: data.shift_status === 'AVAILABLE' ? null : clean(data.status_reason),
          created_by: actorId, updated_by: actorId,
        });
        await notifier(client).users([data.technician_id], workNotices.shiftAssigned(start, end));
        return { shift: toShift(await repo.getShift(created.shift_id)) };
      });
      log.operation('CREATE', 'technician_shift', { shiftId: result.shift.shift_id, technicianId: Number(data.technician_id) });
      return result;
    },

    // PATCH /office/shifts/:id — đổi giờ / trạng thái; hủy ca = shift_status CANCELLED. Ca đã hủy không sửa được.
    async updateShift(actorId, rawId, input) {
      const { id } = parseOrThrow(shiftParamsSchema, { id: String(rawId ?? '') }, 'Invalid shift ID.', 'id');
      const data = parseOrThrow(updateShiftSchema, input ?? {}, 'Invalid shift.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const found = await repo.findShift(id);
        if (!found) throw new AppError(404, 'SHIFT_NOT_FOUND', 'Shift not found.');
        await lockTechnician(repo, found.technician_id);
        const shift = await repo.findShift(id, { forUpdate: true });
        if (shift.shift_status === 'CANCELLED') throw new AppError(409, 'SHIFT_CANCELLED', 'A cancelled shift cannot be changed.');
        const status = data.shift_status ?? shift.shift_status;
        // Đổi sang trạng thái cần lý do mà không gửi lý do: dùng lại lý do cũ nếu có.
        const reason = status === 'AVAILABLE' ? null : (('status_reason' in data) ? clean(data.status_reason) : shift.status_reason);
        if (status !== 'AVAILABLE' && !reason) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid shift.', [{ field: 'status_reason', message: 'A reason is required when the shift is not AVAILABLE.' }]);
        }
        const start = data.starts_at ? new Date(data.starts_at) : new Date(shift.starts_at);
        const end = data.ends_at ? new Date(data.ends_at) : new Date(shift.ends_at);
        checkTimes(start, end);
        if (status !== 'CANCELLED') await assertNoOverlap(repo, shift.technician_id, start, end, shift.shift_id);
        await repo.updateShift(shift.shift_id, { starts_at: start, ends_at: end, shift_status: status, status_reason: reason, updated_by: actorId });
        await notifier(client).users([shift.technician_id], status === 'CANCELLED'
          ? workNotices.shiftCancelled(start, end, reason)
          : workNotices.shiftUpdated(start, end, status));
        return { shift: toShift(await repo.getShift(shift.shift_id)) };
      });
      log.operation('UPDATE', 'technician_shift', { shiftId: result.shift.shift_id, status: result.shift.shift_status });
      return result;
    },

    // GET /office/shifts/schedule?date=&technician_id= — lịch theo ngày của đội thợ: ca + việc đã hẹn (SUC-038).
    async officeSchedule(query) {
      const q = parseOrThrow(officeScheduleQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const date = q.date ?? vnToday(now());
      const { start, end } = vnRange(date);
      const technicianIds = q.technician_id ? [q.technician_id] : null;
      const repo = repository();
      const [shifts, jobs] = await Promise.all([repo.listShifts({ start, end, technicianIds }), repo.listJobs({ start, end, technicianIds })]);
      return { date, technicians: groupByTechnician(shifts, jobs) };
    },

    // GET /technician/schedule?date= — lịch trong ngày của chính thợ.
    async technicianSchedule(technicianId, query) {
      const q = parseOrThrow(technicianScheduleQuerySchema, query ?? {}, 'Invalid parameters.', 'query');
      const date = q.date ?? vnToday(now());
      const { start, end } = vnRange(date);
      const repo = repository();
      const ids = [String(technicianId)];
      const [shifts, jobs] = await Promise.all([repo.listShifts({ start, end, technicianIds: ids }), repo.listJobs({ start, end, technicianIds: ids })]);
      return { date, shifts: shifts.map(toShift), jobs: jobs.map(toJob) };
    },
  };
}
