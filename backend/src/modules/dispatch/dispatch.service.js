import { z } from 'zod';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { parseOrThrow, idParam, ID_PATTERN } from '../../shared/utils/validation.js';
import { toId, toIsoTimestamp } from '../../shared/utils/format.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { withTransaction } from '../../db/transaction.js';
import { TECH_POLICY } from '../technician-jobs/technician-jobs.policy.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { createDispatchRepository } from './dispatch.repository.js';
import { rankCandidates, planTeam, INELIGIBLE } from './dispatch.policy.js';
import { workNotices } from '../notifications/work-notices.js';
import { createSystemSettingsRepository } from '../system-settings/system-settings.repository.js';
import { isAutoAssignEnabled } from '../system-settings/system-settings.service.js';

const log = logger.child('Dispatch');

const idSchema = z.object({ id: idParam });
const idValue = z.union([z.number().int().positive(), z.string().regex(ID_PATTERN)]).transform(String);
// reason: lý do gán / đổi thợ của văn phòng (tùy chọn), chỉ nội bộ văn phòng: lưu vào technician_assignment.office_note
// của phân công mới (xem qua GET /office/requests/:id/assignments). KHÔNG ghi vào timeline (khách xem được),
// job.notes của thợ hay end_reason của phân công cũ — các chỗ đó giữ câu mặc định.
const assignSchema = z.object({
  technician_id: idValue,
  reason: z.string().trim().max(500, 'Reason must be at most 500 characters.').optional().nullable(),
}).strict();
// Thêm thợ phụ: category_ids bỏ trống = mọi danh mục thợ phủ được mà đội chưa có ai phụ trách.
const supportSchema = z.object({
  technician_id: idValue,
  category_ids: z.array(idValue).min(1, 'Select at least 1 category.').max(20).optional(),
}).strict();
// Gán cả đội một lần: thợ chính + 0..10 thợ phụ (mỗi thợ một lần, không trùng thợ chính); note = ghi chú điều phối.
const teamSchema = z.object({
  lead_technician_id: idValue,
  supports: z.array(supportSchema).max(10, 'At most 10 support technicians.').default([]),
  note: z.string().trim().max(1000, 'Note must be at most 1000 characters.').optional().nullable(),
}).strict().superRefine((data, ctx) => {
  const seen = new Set([data.lead_technician_id]);
  data.supports.forEach((s, i) => {
    if (seen.has(s.technician_id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['supports', i, 'technician_id'], message: 'Each technician can only appear once in the team.' });
    }
    seen.add(s.technician_id);
  });
});
const supportParamsSchema = z.object({
  id: idParam,
  technicianId: z.string().regex(ID_PATTERN, 'Technician ID must be a valid positive integer.'),
});

// Thông báo cho khách khi đơn đã có thợ (hệ thống / văn phòng gán, hoặc thợ tự nhận).
export const techAssignedNotice = (requestCode) => ({
  type: 'TECH_ASSIGNED', icon: '🧑‍🔧', title: `Đã có thợ nhận đơn · ${requestCode ?? ''}`.trim(),
  body: 'Thợ sẽ liên hệ và đến đúng khung giờ hẹn.',
});

/**
 * Phân việc trong transaction của nơi gọi (đặt đơn, thợ trả việc, văn phòng duyệt bảo hành).
 * autoAssign: chọn thợ đủ điều kiện điểm cao nhất (thợ khách chỉ định được ưu tiên) và gán thẳng;
 * không có ai -> mở đơn cho thợ tự nhận và báo các thợ đúng chuyên môn đang nhận việc.
 */
// context: transaction của nơi gọi, để rời phòng realtime của thợ cũ chỉ sau khi commit.
// settings: đọc cờ dispatch.auto_assign_enabled (bảng system_setting). Không truyền = luôn tự động (hành vi cũ, dùng trong test).
export function createDispatchOps({ repo, notify, hub = realtimeHub, context, settings = null }) {
  // Báo thợ được giao việc mới và báo khách đơn đã có thợ.
  async function notifyAssigned(request, technicianId) {
    await notify.users([technicianId], {
      type: 'JOB_ASSIGNED', icon: '🧰', title: `Việc mới được giao · ${request.request_code}`,
      body: 'Bạn được giao một đơn mới. Mở app để xem giờ hẹn và địa chỉ.',
    }, request.request_id);
    await notify.requestCustomer(request.request_id, techAssignedNotice(request.request_code));
  }

  // Mọi thợ ACTIVE kèm điều kiện + điểm cho đơn, đã xếp hạng (đủ điều kiện, thợ khách chỉ định lên đầu).
  const candidates = async (requestId, options) => rankCandidates(await repo.candidateRows(requestId), options);
  // Như candidates, kèm danh sách danh mục của đơn (để ghép đội).
  const load = async (requestId) => {
    const rows = await repo.candidateRows(requestId);
    return { ranked: rankCandidates(rows), categoryIds: (rows[0]?.request_category_ids ?? []).map(String) };
  };

  // Chọn đội (planTeam), khóa từng thợ theo id tăng dần rồi kiểm tra lại số việc / trùng giờ SAU khi khóa
  // (lượt gán song song có thể vừa giao việc cho thợ đó); thợ không còn hợp lệ thì loại và chọn lại.
  // exclude: id thợ không được chọn (đã trong đội). Trả kết quả planTeam hoặc null.
  async function pickTeam(requestId, ranked, categoryIds, exclude = []) {
    const rejected = new Set(exclude.map(String));
    for (;;) {
      const plan = planTeam(ranked.filter((c) => !rejected.has(String(c.technician_id))), categoryIds);
      if (!plan) return null;
      const ids = plan.members.map((m) => m.candidate.technician_id);
      for (const id of [...ids].sort((a, b) => Number(a) - Number(b))) await repo.lockTechnician(id);
      const fresh = await candidates(requestId);
      const bad = [];
      for (const id of ids) {
        const again = fresh.find((x) => String(x.technician_id) === String(id));
        if (await repo.countActiveJobs(id) >= TECH_POLICY.maxActiveJobs || again?.reasons.includes(INELIGIBLE.TIME_CONFLICT)) bad.push(String(id));
      }
      if (!bad.length) return plan;
      bad.forEach((id) => rejected.add(id));
      ranked = fresh;
    }
  }

  // Tạo phân công thợ phụ cho từng thành viên và báo từng người (không báo khách: khách đã được báo khi có thợ chính).
  async function addSupports(request, members, { source = 'SYSTEM', staffId = null } = {}) {
    const added = [];
    for (const m of members) {
      const technicianId = m.candidate.technician_id;
      const assignmentId = await repo.addSupport({
        requestId: request.request_id, technicianId, assignedBy: source === 'SYSTEM' ? technicianId : staffId,
        source, note: 'Thợ phụ', categoryIds: m.category_ids,
      });
      if (!assignmentId) continue;
      await notify.users([technicianId], workNotices.supportAssigned(request.request_code), request.request_id);
      added.push({ technician_id: toId(technicianId), assignment_id: toId(assignmentId), category_ids: m.category_ids.map(toId) });
    }
    return added;
  }

  // Báo người điều phối còn danh mục chưa có thợ phụ trách.
  async function reportMissing(request, missing) {
    if (!missing.length) return;
    await notify.users(await repo.dispatcherIds(), workNotices.teamIncomplete(request.request_code, missing.length), request.request_id);
  }

  const ops = {
    candidates,
    addSupports,

    // Tự gán thợ cho đơn RECEIVED (xem mô tả ở đầu hàm factory). Đơn không còn RECEIVED thì không làm gì.
    // Lưu ý: khóa đơn và lần lượt khóa từng thợ (advisory lock) nên phải chạy trong transaction;
    // trả { assigned, opened_to_market, ... } chứ không ném lỗi khi không gán được.
    async autoAssign(requestId, { actorId }) {
      const request = await repo.findRequest(requestId, { forUpdate: true });
      if (!request || request.request_status !== 'RECEIVED') return { assigned: false, opened_to_market: false };
      // Tắt tự động bắn đơn: không gán, KHÔNG mở cho thợ tự nhận; báo người điều phối gán tay ngay.
      if (settings && !(await isAutoAssignEnabled(settings))) {
        await notify.users(await repo.dispatcherIds(), {
          type: 'REQUEST_NEEDS_DISPATCH', icon: '📋', title: `Đơn chờ phân công · ${request.request_code}`,
          body: 'Tự động bắn đơn đang tắt. Vui lòng chọn thợ cho đơn này.',
        }, request.request_id);
        return { assigned: false, opened_to_market: false, auto_assign_disabled: true };
      }
      const { ranked, categoryIds } = await load(requestId);
      const plan = await pickTeam(requestId, ranked, categoryIds);
      if (plan) {
        const [lead, ...supports] = plan.members;
        const c = lead.candidate;
        // SYSTEM: assigned_by phải là chính thợ (CHECK chk_assignment_source).
        const assignmentId = await repo.createAssignment({
          requestId, technicianId: c.technician_id, assignedBy: c.technician_id, source: 'SYSTEM', changedBy: actorId,
          note: 'Hệ thống tự động phân việc', reason: c.preferred ? 'Hệ thống gán thợ khách chỉ định' : 'Hệ thống tự động phân việc',
        });
        if (!assignmentId) return { assigned: false, opened_to_market: false };
        await notifyAssigned(request, c.technician_id);
        const added = await addSupports(request, supports);
        await reportMissing(request, plan.missing_category_ids);
        return {
          assigned: true, opened_to_market: false, technician_id: toId(c.technician_id), assignment_id: toId(assignmentId), preferred: c.preferred,
          ...(added.length ? { supports: added } : {}),
          ...(plan.missing_category_ids.length ? { missing_category_ids: plan.missing_category_ids.map(toId) } : {}),
        };
      }
      await repo.openToMarket(requestId);
      // Thợ chưa có vị trí (NO_LOCATION) vẫn được báo: mở app là gửi vị trí, gần thì nhận được; thợ xa hơn 20 km thì không báo.
      const market = ranked.filter((c) => !c.reasons.some((r) => [INELIGIBLE.NOT_ACCEPTING_JOBS, INELIGIBLE.SPECIALTY_MISMATCH, INELIGIBLE.DECLINED, INELIGIBLE.NO_SHIFT, INELIGIBLE.TOO_FAR].includes(r)));
      await notify.users(market.map((c) => c.technician_id), {
        type: 'NEW_OPEN_REQUEST', icon: '📢', title: `Có đơn mới cần thợ · ${request.request_code}`,
        body: 'Đơn đang chờ thợ nhận. Mở danh sách việc mới để xem.',
      }, request.request_id);
      return { assigned: false, opened_to_market: true };
    },

    notifyAssigned,

    // Kiểm tra 1 thợ cho đơn (đã khóa theo thợ để đếm số việc đúng). Trả { candidate, reasons } (reasons rỗng = được)
    // hoặc null nếu không phải thợ đang hoạt động. ignore: lý do văn phòng được bỏ qua (mặc định: thợ từng từ chối đơn).
    // partial = true (văn phòng ghép đội): thợ phủ được ít nhất 1 danh mục của đơn thì không tính SPECIALTY_MISMATCH.
    async check(requestId, technicianId, { ignore = [INELIGIBLE.DECLINED], partial = false } = {}) {
      // Khóa theo thợ TRƯỚC khi tính trùng giờ: 2 văn phòng giao cùng thợ cho 2 đơn trùng giờ cùng lúc thì lượt sau thấy lượt trước.
      await repo.lockTechnician(technicianId);
      const candidate = (await candidates(requestId, { ignore })).find((c) => String(c.technician_id) === String(technicianId));
      if (!candidate) return null;
      const reasons = candidate.reasons.filter((r) => !ignore.includes(r)
        && !(partial && r === INELIGIBLE.SPECIALTY_MISMATCH && candidate.covered_category_ids.length > 0));
      if (await repo.countActiveJobs(technicianId) >= TECH_POLICY.maxActiveJobs && !reasons.includes(INELIGIBLE.MAX_ACTIVE_JOBS)) {
        reasons.push(INELIGIBLE.MAX_ACTIVE_JOBS);
      }
      return { candidate, reasons };
    },

    // Như check nhưng chỉ trả lý do: null = không phải thợ đang hoạt động; [] = được.
    async eligibility(requestId, technicianId, options) {
      const result = await ops.check(requestId, technicianId, options);
      return result ? result.reasons : null;
    },

    // Tìm thợ phụ mới cho các danh mục categoryIds của đơn (thợ phụ trả việc / trùng lịch sau khi khách đổi giờ).
    // Không chọn thợ đang trong đội. Danh mục không tìm được ai thì báo người điều phối. Trả danh sách thợ phụ vừa thêm.
    // exclude: thêm id thợ không được chọn (ngoài các thợ đang trong đội).
    async fillSupports(request, categoryIds, { exclude = [] } = {}) {
      if (!categoryIds.length) return [];
      const team = await repo.findActiveTeam(request.request_id);
      const { ranked } = await load(request.request_id);
      const plan = await pickTeam(request.request_id, ranked, categoryIds, [...team.map((a) => a.technician_id), ...exclude]);
      const added = plan ? await addSupports(request, plan.members) : [];
      const covered = new Set(added.flatMap((a) => a.category_ids.map(String)));
      await reportMissing(request, categoryIds.map(String).filter((id) => !covered.has(id)));
      return added;
    },

    // Bù thợ phụ cho các danh mục của đơn đang "hở": không thuộc chuyên môn thợ chính và chưa thợ phụ nào giữ
    // (sau khi đổi thợ chính, gỡ thợ phụ, cử thợ cho đơn khắc phục). Chỉ chạy khi lượt đến của thợ chính chưa xong.
    // Trả danh sách thợ phụ vừa thêm; danh mục không tìm được ai thì fillSupports báo người điều phối.
    // exclude: thợ không được chọn lại (vd. thợ phụ văn phòng vừa gỡ).
    async refillMissing(request, { exclude = [] } = {}) {
      const team = await repo.findActiveTeam(request.request_id);
      const lead = team.find((a) => a.assignment_role === 'LEAD');
      if (!lead || !['SCHEDULED', 'IN_PROGRESS'].includes(lead.visit?.visit_status)) return [];
      const { ranked, categoryIds } = await load(request.request_id);
      const leadCovered = ranked.find((c) => String(c.technician_id) === String(lead.technician_id))?.covered_category_ids ?? [];
      const taken = new Set([...leadCovered, ...team.flatMap((a) => (a.support_category_ids ?? []).map(String))]);
      return ops.fillSupports(request, categoryIds.filter((id) => !taken.has(id)), { exclude });
    },

    // Kết thúc cả đội đang làm đơn (thợ chính + thợ phụ): hủy phân công, rời phòng realtime, báo từng thợ.
    async endTeam(request, reason, notice) {
      const team = await repo.findActiveTeam(request.request_id);
      for (const a of team) {
        await repo.endAssignment(a.assignment_id, reason);
        hub.leaveRequest(a.technician_id, request.request_id, context);
        await notify.users([a.technician_id], notice, request.request_id);
      }
      return team;
    },

    // Văn phòng gán đơn cho 1 thợ (đã kiểm tra eligibility). Trả assignment_id, null nếu đơn vừa có người nhận.
    // officeNote: lý do nội bộ của văn phòng (chỉ văn phòng xem), không lẫn vào note (thợ xem) / reason (timeline khách xem).
    async assign(request, technicianId, { staffId, from = 'RECEIVED', note = 'Văn phòng phân công', reason = 'Văn phòng phân công thợ', officeNote = null }) {
      const assignmentId = await repo.createAssignment({
        requestId: request.request_id, technicianId, assignedBy: staffId, source: 'MANAGER', changedBy: staffId, note, reason, from,
        ...(officeNote ? { officeNote } : {}),
      });
      if (assignmentId) await notifyAssigned(request, technicianId);
      return assignmentId;
    },

    // Phân công đang chạy của thợ chính (kèm travel_started_at, visit.visit_status) hoặc null.
    // travel_started_at lấy theo người xuất phát sớm nhất trong đội: thợ phụ đã đi thì khách cũng không tự hủy / sửa đơn.
    async activeAssignment(requestId) {
      const lead = await repo.findActiveAssignment(requestId);
      if (!lead || lead.travel_started_at) return lead;
      const traveled = (await repo.findActiveTeam(requestId)).find((a) => a.travel_started_at);
      return traveled ? { ...lead, travel_started_at: traveled.travel_started_at } : lead;
    },

    // Khách vừa đổi giờ hẹn của đơn đã có thợ. Thợ chính không trùng lịch ở giờ mới thì giữ, báo giờ mới;
    // thợ phụ nào trùng lịch thì gỡ và tìm thợ phụ khác cho phần của họ. Thợ chính trùng lịch thì gỡ cả đội,
    // trả đơn về RECEIVED và tự gán lại. Trả { kept, reassigned }.
    // Lưu ý: phải gọi SAU khi đã lưu giờ hẹn mới vào đơn (truy vấn ứng viên đọc preferred_time từ DB).
    async afterReschedule(requestId, { actorId, timeText }) {
      const request = await repo.findRequest(requestId);
      const current = await repo.findActiveAssignment(requestId);
      if (!current) return { kept: false, reassigned: false };
      const ranked = await candidates(requestId);
      const clashes = (technicianId) => {
        const c = ranked.find((x) => String(x.technician_id) === String(technicianId));
        return !c || c.reasons.includes(INELIGIBLE.TIME_CONFLICT);
      };
      const moved = (body) => ({
        type: 'JOB_REASSIGNED', icon: '↩️', title: `Đơn ${request.request_code} đã chuyển cho thợ khác`, body,
      });
      const team = await repo.findActiveTeam(requestId);
      if (!clashes(current.technician_id)) {
        const supports = team.filter((a) => a.assignment_role === 'SUPPORT');
        const freed = [];
        for (const a of supports.filter((s) => clashes(s.technician_id))) {
          await repo.endAssignment(a.assignment_id, 'Khách đổi giờ hẹn, thợ phụ trùng lịch');
          hub.leaveRequest(a.technician_id, requestId, context);
          await notify.users([a.technician_id], moved(`Khách đổi giờ hẹn sang ${timeText}, trùng lịch của bạn. Bạn không cần đến nữa.`), requestId);
          freed.push(...(a.support_category_ids ?? []).map(String));
        }
        const keep = team.filter((a) => !supports.includes(a) || !clashes(a.technician_id)).map((a) => a.technician_id);
        await notify.users(keep, {
          type: 'JOB_RESCHEDULED', icon: '🕒', title: `Khách đổi giờ hẹn · ${request.request_code}`,
          body: `Giờ hẹn mới: ${timeText}.`,
        }, requestId);
        await ops.fillSupports(request, freed);
        return { kept: true, reassigned: false };
      }
      await ops.endTeam(request, 'Khách đổi giờ hẹn, thợ trùng lịch',
        moved(`Khách đổi giờ hẹn sang ${timeText}, trùng lịch của thợ chính. Bạn không cần đến nữa.`));
      await repo.reopen(requestId, { changedBy: actorId, reason: 'Khách đổi giờ hẹn, thợ cũ trùng lịch nên phân lại thợ' });
      const again = await ops.autoAssign(requestId, { actorId });
      return { kept: false, reassigned: again.assigned };
    },
  };
  return ops;
}

// Bộ phân việc mặc định gắn với client / transaction của nơi gọi (repo thật, notifier thật, đọc cờ tự động bắn đơn).
export const defaultDispatch = (client) => createDispatchOps({
  repo: createDispatchRepository(client), notify: defaultNotifier(client), context: client,
  settings: createSystemSettingsRepository(client),
});
// Dùng trong test: không gán, không mở chợ việc.
export const noopDispatch = () => ({
  async autoAssign() { return { assigned: false, opened_to_market: false }; },
  async activeAssignment() { return null; },
  async afterReschedule() { return { kept: true, reassigned: false }; },
  async fillSupports() { return []; },
  async refillMissing() { return []; },
  async endTeam() { return []; },
});

// API văn phòng: xem thợ phù hợp cho 1 đơn, gán / đổi thợ.
export function createDispatchService({
  transaction = withTransaction,
  repository = createDispatchRepository,
  notifier = defaultNotifier,
  hub = realtimeHub,
  settings = createSystemSettingsRepository,
} = {}) {
  // Kiểm tra id đơn trên URL, trả về chuỗi id.
  const parseId = (raw) => parseOrThrow(idSchema, { id: String(raw ?? '') }, 'Invalid request ID.', 'params').id;
  // Tạo bộ phân việc dùng chung client / transaction đang chạy.
  const opsFor = (client) => createDispatchOps({ repo: repository(client), notify: notifier(client), hub, context: client, settings: settings(client) });

  return {
    // GET /office/requests/:id/candidates — danh sách thợ đã xếp hạng kèm lý do không đủ điều kiện (bỏ last_assigned_at).
    // Chỉ đọc, không khóa; DECLINED vẫn hiện trong reasons dù văn phòng được bỏ qua khi gán.
    async listCandidates(rawRequestId) {
      const requestId = parseId(rawRequestId);
      const request = await repository().findRequest(requestId);
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
      const rows = await repository().candidateRows(requestId);
      const candidates = rankCandidates(rows);
      const categoryIds = (rows[0]?.request_category_ids ?? []).map(String);
      // Đội gợi ý theo cùng luật tự gán (chưa khóa, chỉ để văn phòng tham khảo).
      const plan = planTeam(candidates, categoryIds);
      return {
        request_id: toId(request.request_id),
        request_status: request.request_status,
        category_ids: categoryIds.map(toId),
        candidates: candidates.map(({ last_assigned_at: _omit, ...c }) => ({
          ...c, technician_id: toId(c.technician_id), covered_category_ids: c.covered_category_ids.map(toId),
        })),
        suggested_team: plan ? {
          members: plan.members.map((m, i) => ({
            technician_id: toId(m.candidate.technician_id), role: i === 0 ? 'LEAD' : 'SUPPORT', category_ids: m.category_ids.map(toId),
          })),
          missing_category_ids: plan.missing_category_ids.map(toId),
        } : null,
      };
    },

    // GET /office/requests/:id/assignments — lịch sử phân công của đơn (thợ chính + thợ phụ, mọi lượt đến, cả phân công
    // đã hủy / kết thúc), cũ trước. Chỉ văn phòng điều phối: có office_note là lý do nội bộ, không trả cho khách / thợ.
    async listAssignments(rawRequestId) {
      const requestId = parseId(rawRequestId);
      const repo = repository();
      const request = await repo.findRequest(requestId);
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
      const rows = await repo.listAssignments(requestId);
      return {
        items: rows.map((r) => ({
          assignment_id: toId(r.assignment_id),
          visit_id: toId(r.visit_id),
          visit_number: r.visit_number ?? null,
          technician_id: toId(r.technician_id),
          technician_name: r.technician_name ?? null,
          employee_code: r.employee_code ?? null,
          assignment_role: r.assignment_role,
          assignment_status: r.assignment_status,
          assignment_source: r.assignment_source ?? null,
          assigned_by_id: toId(r.assigned_by_id),
          assigned_by_name: r.assigned_by_name ?? null,
          assigned_at: toIsoTimestamp(r.assigned_at),
          ended_at: toIsoTimestamp(r.ended_at),
          end_reason: r.end_reason ?? null,
          office_note: r.office_note ?? null,
        })),
      };
    },

    // Gán thợ CHÍNH: RECEIVED -> gán; ASSIGNED mà thợ chính cũ chưa xuất phát -> đổi thợ chính (thợ phụ giữ nguyên).
    // Văn phòng được bỏ qua việc thợ từng từ chối đơn, và được chọn thợ chỉ phủ một phần danh mục (rồi thêm thợ phụ).
    async assignTechnician(staffId, rawRequestId, input) {
      const requestId = parseId(rawRequestId);
      const data = parseOrThrow(assignSchema, input, 'Invalid assignment data.', 'body');
      const technicianId = data.technician_id;
      // Bỏ thẻ / script khỏi lý do; rỗng sau khi lọc thì không lưu office_note.
      const reason = data.reason ? sanitizeRichText(data.reason) || null : null;
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const dispatch = opsFor(client);
        const request = await repo.findRequest(requestId, { forUpdate: true });
        if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');

        let previous = null;
        if (request.request_status === 'ASSIGNED') {
          previous = await repo.findActiveAssignment(requestId);
          if (previous && String(previous.technician_id) === technicianId) {
            throw new AppError(409, 'ALREADY_ASSIGNED', 'This technician is already assigned to the request.');
          }
          if (previous && (previous.travel_started_at || previous.visit.visit_status !== 'SCHEDULED')) {
            throw new AppError(409, 'CANNOT_REASSIGN', 'The technician has already departed or started; the job cannot be reassigned.');
          }
        } else if (request.request_status !== 'RECEIVED') {
          throw new AppError(409, 'INVALID_REQUEST_STATE', 'Only requests awaiting a technician or not yet started can be assigned.');
        }
        if ((await repo.findActiveTeam(requestId)).some((a) => String(a.technician_id) === technicianId)) {
          throw new AppError(409, 'ALREADY_ASSIGNED', 'This technician is already assigned to the request.');
        }

        const reasons = await dispatch.eligibility(requestId, technicianId, { partial: true });
        if (!reasons) throw new AppError(404, 'TECHNICIAN_NOT_FOUND', 'Active technician not found.');
        if (reasons.length) {
          throw new AppError(409, 'TECHNICIAN_NOT_ELIGIBLE', 'The technician cannot take this request.',
            reasons.map((r) => ({ field: 'technician_id', message: r })));
        }

        if (previous) {
          // end_reason cố định: thợ cũ có thể xem lại, lý do tự do của văn phòng chỉ nằm ở office_note.
          await repo.endAssignment(previous.assignment_id, 'Văn phòng đổi thợ');
          hub.leaveRequest(previous.technician_id, request.request_id, client);
          await notifier(client).users([previous.technician_id], {
            type: 'JOB_REASSIGNED', icon: '↩️', title: `Đơn ${request.request_code} đã chuyển cho thợ khác`,
            body: 'Văn phòng đã đổi thợ cho đơn này. Bạn không cần đến nữa.',
          }, request.request_id);
        }
        const assignmentId = await dispatch.assign(request, technicianId, {
          staffId, from: previous ? 'ASSIGNED' : 'RECEIVED', officeNote: reason,
        });
        if (!assignmentId) throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'The request was just taken by another technician.');
        // Thợ chính mới có thể phủ ít danh mục hơn: tự bù thợ phụ cho phần còn hở.
        const supports = await dispatch.refillMissing(request);
        return {
          request_id: toId(request.request_id), request_status: 'ASSIGNED', assignment_id: toId(assignmentId),
          technician_id: toId(technicianId), assignment_source: 'MANAGER', reassigned: Boolean(previous),
          ...(supports.length ? { supports } : {}),
        };
      });
      log.operation('CREATE', 'technician_assignment', { action: result.reassigned ? 'office_reassign' : 'office_assign', serviceRequestId: result.request_id, assignmentId: result.assignment_id });
      return result;
    },

    // POST /office/requests/:id/assign-team — văn phòng chọn cả đội cho đơn chờ thợ (RECEIVED) trong 1 transaction:
    // thợ nào không hợp lệ thì không gán ai. Có chọn thợ phụ thì KHÔNG tự bù thêm (trả missing_category_ids để FE cảnh báo);
    // chỉ chọn thợ chính thì tự bù thợ phụ cho phần còn hở như /assign. Đổi đội của đơn đã có thợ: dùng /assign và /support-technicians.
    async assignTeam(staffId, rawRequestId, input) {
      const requestId = parseId(rawRequestId);
      const data = parseOrThrow(teamSchema, input, 'Invalid team assignment data.', 'body');
      const leadId = data.lead_technician_id;
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const dispatch = opsFor(client);
        const request = await repo.findRequest(requestId, { forUpdate: true });
        if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
        if (request.request_status !== 'RECEIVED') {
          throw new AppError(409, 'INVALID_REQUEST_STATE', 'Only requests awaiting a technician can be assigned a team; use /assign and /support-technicians to change an existing team.');
        }

        // Khóa mọi thợ theo id tăng dần (cùng thứ tự với tự gán) rồi mới kiểm tra số việc / trùng giờ.
        const ids = [leadId, ...data.supports.map((s) => s.technician_id)];
        for (const id of [...ids].sort((a, b) => Number(a) - Number(b))) await repo.lockTechnician(id);
        const checkOne = async (technicianId, field) => {
          const checked = await dispatch.check(requestId, technicianId, { partial: true });
          if (!checked) throw new AppError(404, 'TECHNICIAN_NOT_FOUND', 'Active technician not found.', [{ field, message: 'Technician not found or inactive.' }]);
          if (checked.reasons.length) {
            throw new AppError(409, 'TECHNICIAN_NOT_ELIGIBLE', 'The technician cannot take this request.',
              checked.reasons.map((r) => ({ field, message: r })));
          }
          return checked.candidate;
        };

        const lead = await checkOne(leadId, 'lead_technician_id');
        const taken = new Set(lead.covered_category_ids);
        const members = [];
        for (const [i, s] of data.supports.entries()) {
          const field = `supports.${i}`;
          const covered = (await checkOne(s.technician_id, `${field}.technician_id`)).covered_category_ids;
          let categoryIds;
          if (s.category_ids) {
            const outside = s.category_ids.filter((id) => !covered.includes(id));
            if (outside.length) {
              throw new AppError(409, 'TECHNICIAN_NOT_ELIGIBLE', 'The technician has no specialty for some selected categories.',
                outside.map((id) => ({ field: `${field}.category_ids`, message: `SPECIALTY_MISMATCH:${id}` })));
            }
            categoryIds = [...new Set(s.category_ids)];
          } else {
            // Không chọn danh mục: phần thợ phủ được mà thợ chính / thợ phụ trước đó chưa giữ.
            categoryIds = covered.filter((id) => !taken.has(id));
            if (!categoryIds.length) {
              throw new AppError(409, 'NO_CATEGORY_TO_SUPPORT', 'Every category this technician covers already has a technician; pass category_ids explicitly.',
                [{ field: `${field}.technician_id`, message: s.technician_id }]);
            }
          }
          categoryIds.forEach((id) => taken.add(id));
          members.push({ candidate: { technician_id: s.technician_id }, category_ids: categoryIds });
        }

        const note = data.note ? sanitizeRichText(data.note) : null;
        const assignmentId = await dispatch.assign(request, leadId, { staffId, ...(note ? { note } : {}) });
        if (!assignmentId) throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'The request was just taken by another technician.');
        let supports;
        if (members.length) {
          supports = await dispatch.addSupports(request, members, { source: 'MANAGER', staffId });
          if (supports.length !== members.length) {
            throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'The request team changed; please reload and try again.');
          }
        } else {
          supports = await dispatch.refillMissing(request);
        }
        const categoryIds = ((await repo.candidateRows(requestId))[0]?.request_category_ids ?? []).map(String);
        const covered = new Set([...lead.covered_category_ids, ...supports.flatMap((s) => s.category_ids.map(String))]);
        const missing = categoryIds.filter((id) => !covered.has(id));
        return {
          request_id: toId(request.request_id), request_status: 'ASSIGNED', assignment_id: toId(assignmentId),
          technician_id: toId(leadId), assignment_source: 'MANAGER', supports,
          missing_category_ids: missing.map(toId),
        };
      });
      log.operation('CREATE', 'technician_assignment', { action: 'office_assign_team', serviceRequestId: result.request_id, assignmentId: result.assignment_id, supports: result.supports.length });
      return result;
    },

    // POST /office/requests/:id/support-technicians — thêm thợ phụ cho đơn đã có thợ chính, lượt đến chưa xong.
    // Thợ phụ phải phủ được các danh mục được giao; không truyền category_ids = phần đội chưa ai phụ trách.
    async addSupportTechnician(staffId, rawRequestId, input) {
      const requestId = parseId(rawRequestId);
      const data = parseOrThrow(supportSchema, input, 'Invalid support technician data.', 'body');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const dispatch = opsFor(client);
        const request = await repo.findRequest(requestId, { forUpdate: true });
        if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
        const team = await repo.findActiveTeam(requestId);
        const lead = team.find((a) => a.assignment_role === 'LEAD');
        if (!lead || !['SCHEDULED', 'IN_PROGRESS'].includes(lead.visit.visit_status)) {
          throw new AppError(409, 'INVALID_REQUEST_STATE', 'Support technicians can only be added while the lead technician has an unfinished visit.');
        }
        if (team.some((a) => String(a.technician_id) === data.technician_id)) {
          throw new AppError(409, 'ALREADY_ASSIGNED', 'This technician is already assigned to the request.');
        }
        const checked = await dispatch.check(requestId, data.technician_id, { partial: true });
        if (!checked) throw new AppError(404, 'TECHNICIAN_NOT_FOUND', 'Active technician not found.');
        if (checked.reasons.length) {
          throw new AppError(409, 'TECHNICIAN_NOT_ELIGIBLE', 'The technician cannot take this request.',
            checked.reasons.map((r) => ({ field: 'technician_id', message: r })));
        }
        const covered = checked.candidate.covered_category_ids;
        let categoryIds;
        if (data.category_ids) {
          const outside = data.category_ids.filter((id) => !covered.includes(id));
          if (outside.length) {
            throw new AppError(409, 'TECHNICIAN_NOT_ELIGIBLE', 'The technician has no specialty for some selected categories.',
              outside.map((id) => ({ field: 'category_ids', message: `SPECIALTY_MISMATCH:${id}` })));
          }
          categoryIds = [...new Set(data.category_ids)];
        } else {
          // Danh mục thợ chính phủ được + danh mục thợ phụ khác đang giữ = đã có người phụ trách.
          const leadCovered = (await dispatch.candidates(requestId)).find((c) => String(c.technician_id) === String(lead.technician_id))?.covered_category_ids ?? [];
          const taken = new Set([...leadCovered, ...team.flatMap((a) => (a.support_category_ids ?? []).map(String))]);
          categoryIds = covered.filter((id) => !taken.has(id));
          if (!categoryIds.length) {
            throw new AppError(409, 'NO_CATEGORY_TO_SUPPORT', 'Every category this technician covers already has a technician; pass category_ids explicitly.');
          }
        }
        const [added] = await dispatch.addSupports(request, [{ candidate: { technician_id: data.technician_id }, category_ids: categoryIds }],
          { source: 'MANAGER', staffId });
        if (!added) throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'The request team changed; please reload and try again.');
        return { request_id: toId(request.request_id), role: 'SUPPORT', ...added };
      });
      log.operation('CREATE', 'technician_assignment', { action: 'office_add_support', serviceRequestId: result.request_id, assignmentId: result.assignment_id });
      return result;
    },

    // DELETE /office/requests/:id/support-technicians/:technicianId — gỡ thợ phụ đang làm đơn.
    async removeSupportTechnician(staffId, params) {
      const { id: requestId, technicianId } = parseOrThrow(supportParamsSchema, params, 'Invalid support technician ID.', 'params');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const request = await repo.findRequest(requestId, { forUpdate: true });
        if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
        const support = (await repo.findActiveTeam(requestId))
          .find((a) => a.assignment_role === 'SUPPORT' && String(a.technician_id) === technicianId);
        if (!support) throw new AppError(404, 'SUPPORT_NOT_FOUND', 'This technician is not a support technician of the request.');
        await repo.endAssignment(support.assignment_id, 'Văn phòng gỡ thợ phụ');
        hub.leaveRequest(support.technician_id, request.request_id, client);
        await notifier(client).users([support.technician_id], workNotices.supportRemoved(request.request_code), request.request_id);
        // Tự tìm thợ phụ khác cho phần vừa hở (không ai thì báo người điều phối).
        const replacements = await opsFor(client).refillMissing(request, { exclude: [support.technician_id] });
        return {
          request_id: toId(request.request_id), technician_id: toId(technicianId), assignment_id: toId(support.assignment_id),
          removed: true, replacements,
        };
      });
      log.operation('UPDATE', 'technician_assignment', { action: 'office_remove_support', serviceRequestId: result.request_id, assignmentId: result.assignment_id, staffId: toId(staffId) });
      return result;
    },
  };
}
