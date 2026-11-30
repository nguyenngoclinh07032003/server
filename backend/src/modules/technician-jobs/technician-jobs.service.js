import { randomInt } from 'node:crypto';
import { logger } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { sanitizeOrNull } from '../../shared/utils/security.js';
import { createTechnicianJobsRepository } from './technician-jobs.repository.js';
import { toTechnicianJob, maskPhone, areaOnlyAddress } from './technician-jobs.mapper.js';
import { toProcedure } from '../customer-requests/customer-requests.mapper.js';
import {
  assignmentIdSchema,
  jobListQuerySchema,
  diagnosisSchema,
  diagnosisParamsSchema,
  updateDiagnosisSchema,
  completeVisitSchema,
  materialUsageSchema,
  submitQuotationSchema,
  locationUpdateSchema,
  reasonSchema,
  releaseSchema,
  arriveSchema,
  progressSchema,
  progressParamsSchema,
  updateProgressSchema,
  reviewListQuerySchema,
  workAreaSchema,
  availabilitySchema,
  materialUsageParamsSchema,
  quotationItemParamsSchema,
  receiptSchema,
  materialQuantitySchema,
  outOfWarrantySchema,
  followUpSchema,
  extensionRequestSchema,
  procedureStepParamsSchema,
  procedureStepUpdateSchema,
  finishPartSchema,
  onSiteApprovalSchema,
} from './technician-jobs.validator.js';
import { TECH_POLICY, assessLateness, assessRelease, LATE_VOUCHER_PREFIX, RELEASE_VOUCHER_PREFIX } from './technician-jobs.policy.js';
import { generateWalletCode } from '../../shared/utils/voucher-code.js';
import { toGeoPoint, distanceMeters } from '../../shared/utils/geo.js';

import { env } from '../../config/env.js';
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
import { defaultDispatch, techAssignedNotice } from '../dispatch/dispatch.service.js';
import { LOCATION_FRESH_MS, MAX_DISTANCE_M } from '../dispatch/dispatch.policy.js';
import { toId } from '../../shared/utils/format.js';
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
import { workNotices } from '../notifications/work-notices.js';
import { createBillingOps } from '../billing/billing.service.js';
import { createBillingRepository } from '../billing/billing.repository.js';
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';
import { pageMeta } from '../../shared/utils/response.js';

// Nghiệp vụ hóa đơn dùng trong transaction của thợ (hoàn thành đơn, thu tiền mặt).
const defaultBilling = (client) => createBillingOps(createBillingRepository(client));

// Khoảng cách tối thiểu giữa 2 lần thợ nhắc khách duyệt báo giá (10 phút).
const REMIND_INTERVAL_MS = 10 * 60 * 1000;
// log: logger riêng của module này, mỗi dòng log có nhãn 'TechnicianJobs' để dễ lọc.
const log = logger.child('TechnicianJobs');
// Việc của thợ phụ (đội nhiều thợ): chỉ làm phần dịch vụ thuộc support_category_ids, không báo giá / thu tiền / hoàn thành đơn.
const isSupport = (job) => job.assignment_role === 'SUPPORT';

// Parse theo schema (input trống coi như {}); sai thì ném 400. Lưu ý: luôn gắn lỗi vào 'body', kể cả khi parse id / query.
const parseOrThrow = (schema, input, message) => sharedParse(schema, input ?? {}, message, 'body');


// Bản chẩn đoán mới nhất (diagnosis_id lớn nhất) của lượt đến có phải của chính thợ này và trùng hệt nội dung
// sắp ghi không. Giá trị so sánh đã qua sanitizeOrNull() như lúc lưu nên khớp với dữ liệu trong DB.
export function isSameAsLatestDiagnosis(diagnoses, technicianId, { symptoms, findings, recommendation }) {
  const latest = (diagnoses || []).reduce(
    (best, d) => (!best || BigInt(d.diagnosis_id) > BigInt(best.diagnosis_id) ? d : best),
    null,
  );
  if (!latest || latest.recorded_by == null || String(latest.recorded_by) !== String(technicianId)) return false;
  const same = (a, b) => (a || null) === (b || null);
  return same(latest.symptoms, symptoms)
    && same(latest.findings, findings)
    && same(latest.repair_recommendation, recommendation);
}
// So tên dịch vụ: bỏ khoảng trắng thừa, không phân biệt hoa thường.
const normalizeName = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
// "Dấu vân tay" các dòng báo giá (loại, tên, số lượng, đơn giá, mua ngoài; không phụ thuộc thứ tự dòng) để nhận ra
// báo giá phát sinh gửi lại y hệt báo giá đã duyệt (bấm gửi 2 lần / app tự gửi lại) -> khách bị tính tiền 2 lần.
const quotationItemsKey = (items = []) => items
  .map((it) => [it.item_type, normalizeName(it.description_snapshot), Number(it.quantity), Number(it.unit_price),
    Boolean(it.external_purchase ?? it.is_external_purchase)].join('|'))
  .sort().join('\n');

// Bộ lọc chuyên môn (đặc tả điều phối: "Chuyên môn — O.category ∈ t.skills"):
// đơn hợp với thợ khi MỌI dịch vụ trong đơn thuộc danh mục thợ có chuyên môn.
// Thợ chưa được gán chuyên môn nào (skills rỗng) -> không lọc, giữ hành vi cũ.
// Trả về hàm lọc nhận danh sách đơn (mỗi đơn là mảng service_id); chỉ 2 truy vấn cho cả danh sách.
async function specialtyFilter(repo, technicianId) {
  if (typeof repo.technicianCategoryIds !== 'function') return null;
  const skills = new Set(await repo.technicianCategoryIds(technicianId));
  if (!skills.size) return null;
  return async (serviceIdLists) => {
    const all = [...new Set(serviceIdLists.flat().map(String))];
    const categories = await repo.serviceCategoryMap(all);
    return serviceIdLists.map((ids) => ids.length > 0 && ids.every((id) => skills.has(categories.get(String(id)))));
  };
}
// Số đơn đang mở tối đa trả về cho một lần xem danh sách.
const OPEN_REQUEST_LIMIT = 50;

// Phát 1 mã voucher (mẫu code_prefix) vào ví khách của đơn. Mỗi đơn mỗi mẫu tối đa 1 lần.
// Mẫu không có / đã tắt -> bỏ qua (không chặn nghiệp vụ chính). Trả về { code, template } hoặc null.
async function issueRequestVoucher(repo, requestId, codePrefix, now = new Date()) {
  if (!codePrefix || typeof repo.findActiveVoucherTemplate !== 'function') return null;
  const template = await repo.findActiveVoucherTemplate(codePrefix);
  if (!template) return null;
  if (await repo.hasIssuedVoucher(requestId, template.voucher_id)) return null;
  const customerId = await repo.customerIdOfRequest(requestId);
  if (!customerId) return null;
  const code = await generateWalletCode(template.code_prefix, (c) => repo.walletCodeExists(c));
  if (!code) return null;
  await repo.insertWalletVoucher({
    customer_id: customerId,
    voucher_id: template.voucher_id,
    voucher_code: code,
    voucher_status: 'AVAILABLE',
    source_request_id: requestId,
    expires_at: template.valid_days ? new Date(now.getTime() + Number(template.valid_days) * 86400000) : null,
  });
  return { code, template };
}

// Nhãn dòng tiến độ khi thợ đổi trạng thái một bước thực hiện.
const STEP_STATUS_LABEL = Object.freeze({ DONE: 'Hoàn thành', SKIPPED: 'Bỏ qua', PENDING: 'Làm lại' });

// Kiểm tra dữ liệu thợ gửi cho một bước: bước bắt buộc không được bỏ qua và item phải thuộc bước.
function validateProcedureStep(step, data) {
  if (data.status === 'SKIPPED' && step.is_required)
    throw new AppError(409, 'STEP_REQUIRED', 'Không được bỏ qua bước bắt buộc.');
  const items = step.items || [];
  if ((data.checked_items || []).some((i) => !items.includes(i))) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Dữ liệu bước thực hiện không hợp lệ.',
      [{ field: 'checked_items', message: 'Các mục kiểm tra phải thuộc danh sách của bước này.' }]);
  }
}

// Nghiệp vụ hiện trường của Thợ: xem việc, bắt đầu, chẩn đoán, lập báo giá, ghi vật tư, cập nhật GPS, báo hoàn thành.
// Các tham số là "đồ nghề" truyền vào (mặc định dùng bản thật); test truyền bản giả để chạy không cần DB thật.
export function createTechnicianJobsService({
  transaction = withTransaction,
  repository = createTechnicianJobsRepository,
  notifier = defaultNotifier,
  billing = defaultBilling,
  checkInRadiusM = env.CHECKIN_RADIUS_M,
  realtime = realtimeHub,
  // Tự gán thợ khác khi thợ trả việc (module dispatch).
  dispatch = defaultDispatch,
} = {}) {
  // Khóa phân công và chặn IDOR: thợ chỉ thao tác trên việc ACTIVE của chính mình.
  // lead = true: thao tác chỉ thợ chính được làm (báo giá, chẩn đoán, hoàn thành...); thợ phụ nhận 403 LEAD_ONLY.
  async function lockOwnActiveJob(repo, technicianId, rawId, { lead = false } = {}) {
    const { id } = parseOrThrow(assignmentIdSchema, { id: rawId }, 'Mã việc không hợp lệ.');
    if (typeof repo.lockRequestOfAssignment === 'function') await repo.lockRequestOfAssignment(id);
    const job = await repo.findJob(id, { forUpdate: true });
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy việc.');
    // Việc của thợ khác trả 404 như không tồn tại (không lộ id), giống billing / uploads.
    if (String(job.technician_id) !== String(technicianId))
      throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy việc.');
    if (job.assignment_status !== 'ACTIVE')
      throw new AppError(409, 'JOB_NOT_ACTIVE', 'Việc đã kết thúc hoặc đã bị hủy.');
    if (lead && isSupport(job))
      throw new AppError(403, 'LEAD_ONLY', 'Chỉ thợ chính của đơn mới được thực hiện thao tác này.');
    return job;
  }

  // Thợ phụ chỉ được sửa / xóa dòng tiến độ, vật tư do chính mình ghi.
  function assertOwnRecord(job, row, technicianId) {
    if (isSupport(job) && String(row.recorded_by) !== String(technicianId))
      throw new AppError(403, 'NOT_OWN_RECORD', 'Thợ phụ chỉ được sửa các mục do chính mình tạo.');
  }

  // Trước khi xuất phát / check-in: báo giá trước khi đi phải được khách chốt. Đang chờ duyệt (SENT) hoặc khách yêu cầu
  // báo giá lại (INITIAL REVISION_REQUESTED) -> chặn; nếu không, đơn bị tính theo giá đã đặt, bỏ qua yêu cầu của khách.
  function assertQuotationSettled(job) {
    const quotes = job.visit.request.quotations || [];
    if (quotes.some((q) => q.quotation_status === 'SENT'))
      throw new AppError(409, 'QUOTATION_PENDING', 'Khách hàng chưa duyệt báo giá.');
    if (quotes.some((q) => q.quotation_type === 'INITIAL' && q.quotation_status === 'REVISION_REQUESTED'))
      throw new AppError(409, 'QUOTATION_REVISION_PENDING', 'Khách hàng yêu cầu sửa báo giá. Bạn hãy gửi báo giá mới trước.');
  }

  // visit SCHEDULED -> IN_PROGRESS, ghi started_at, đơn ASSIGNED/READY_FOR_REPAIR -> IN_PROGRESS.
  async function startVisit(repo, job, technicianId) {
    if (job.visit.visit_status !== 'SCHEDULED')
      throw new AppError(409, 'INVALID_VISIT_STATE', 'Lượt sửa không ở trạng thái chờ bắt đầu.');
    assertQuotationSettled(job);
    await repo.updateVisit(job.visit_id, { visit_status: 'IN_PROGRESS' });
    if (!job.started_at) await repo.updateAssignment(job.assignment_id, { started_at: new Date() });
    const reqStatus = job.visit.request.request_status;
    if (reqStatus === 'ASSIGNED' || reqStatus === 'READY_FOR_REPAIR') {
      await repo.changeRequestStatus({
        requestId: job.visit.request_id, from: reqStatus, to: 'IN_PROGRESS',
        changedBy: technicianId, reason: 'Thợ check-in tại địa chỉ khách hàng',
      });
    }
  }

  // Thợ phải ở trong bán kính checkInRadiusM quanh nhà khách (trừ sai số GPS, tối đa checkInAccuracyCapM).
  // Trả khoảng cách (mét); đơn chưa có tọa độ nhà khách hoặc bán kính 0 (tắt) -> null, không chặn.
  function checkInDistance(request, position) {
    const destination = toGeoPoint(request.service_latitude, request.service_longitude);
    if (!checkInRadiusM || !destination) return null;
    const distanceM = Math.round(distanceMeters(destination, position));
    const tolerance = Math.min(position.location_accuracy, TECH_POLICY.checkInAccuracyCapM);
    if (distanceM - tolerance > checkInRadiusM) {
      throw new AppError(409, 'TOO_FAR_FROM_CUSTOMER',
        `Bạn đang cách nhà khách hàng khoảng ${distanceM} m. Hãy check-in trong phạm vi ${checkInRadiusM} m.`,
        [{ field: 'latitude', message: `Khoảng cách đến nhà khách hàng: ${distanceM} m.` }]);
    }
    return distanceM;
  }

  // Lúc báo xong việc, thợ đang ở nhà khách: ghi lại vị trí (tọa độ check-in, thiếu thì tọa độ nhà khách)
  // với thời điểm hiện tại, để điều phối biết thợ vừa ở đâu (vị trí lúc check-in có thể đã cũ hơn 30 phút).
  async function refreshLocationAtSite(repo, technicianId, job) {
    const checkIn = toGeoPoint(job.check_in_latitude, job.check_in_longitude);
    const point = checkIn ?? toGeoPoint(job.visit.request.service_latitude, job.visit.request.service_longitude);
    if (!point) return;
    await repo.upsertTechnicianLocation({
      technicianId, latitude: point.latitude, longitude: point.longitude,
      accuracy: checkIn ? job.check_in_accuracy : null, sharingEnabled: true,
    });
  }

  // Đọc việc (không khóa) và chặn IDOR: chỉ thợ được giao mới xem được.
  async function findOwnJob(technicianId, rawId) {
    const { id } = parseOrThrow(assignmentIdSchema, { id: rawId }, 'Mã việc không hợp lệ.');
    const job = await repository().findJob(id);
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy việc.');
    if (String(job.technician_id) !== String(technicianId))
      throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy việc.');
    return job;
  }

  // Bước bắt buộc chưa DONE của đơn (đơn không có quy trình -> rỗng, không chặn).
  function unfinishedRequiredSteps(job) {
    return (job.visit.request.items || []).flatMap((it) => (it.procedure_steps || [])
      .filter((s) => s.is_required && s.step_status !== 'DONE')
      .map((s) => ({ field: `procedure.${s.step_id}`, message: `${it.service_name_snapshot} · Bước ${s.step_no}: ${s.title}` })));
  }

  // Linh kiện mua ngoài khách đã duyệt nhưng thợ chưa gắn ảnh biên lai.
  function externalPartsWithoutReceipt(job) {
    return (job.visit.request.quotations || []).filter((q) => q.quotation_status === 'APPROVED')
      .flatMap((q) => (q.items || []).filter((it) => it.is_external_purchase && !it.receipt_attachment_id))
      .map((it) => ({ field: `quotation_items.${it.quotation_item_id}`, message: it.description_snapshot }));
  }

  // Vật tư phải thuộc lần sửa của việc này và lần sửa đang diễn ra (thợ phụ: chỉ dòng do mình ghi).
  async function ownUsageInProgress(repo, job, usageId, technicianId) {
    if (job.visit.visit_status !== 'IN_PROGRESS')
      throw new AppError(409, 'INVALID_VISIT_STATE', 'Chỉ sửa được vật tư khi việc đang thực hiện.');
    const usage = await repo.findMaterialUsage(usageId, job.visit_id);
    if (!usage) throw new AppError(404, 'MATERIAL_USAGE_NOT_FOUND', 'Không tìm thấy vật tư đã ghi.');
    assertOwnRecord(job, usage, technicianId);
    return usage;
  }

  // Thợ phụ chỉ tick bước của dịch vụ thuộc danh mục mình phụ trách.
  async function assertStepInSupportScope(repo, job, step) {
    if (!isSupport(job)) return;
    const item = (job.visit.request.items || []).find((it) => String(it.request_service_id) === String(step.request_service_id));
    const categories = item ? await repo.serviceCategoryMap([String(item.service_id)]) : new Map();
    const category = item ? categories.get(String(item.service_id)) : null;
    if (!category || !(job.support_category_ids ?? []).map(String).includes(category))
      throw new AppError(403, 'OUTSIDE_SUPPORT_SCOPE', 'Bước này thuộc dịch vụ ngoài phần việc của bạn.');
  }

  // Khóa việc của thợ rồi lấy dòng tiến độ thuộc lượt đến đang làm; dùng khi sửa / xóa tiến độ.
  async function lockOwnProgress(repo, technicianId, rawId, progressId) {
    const job = await lockOwnActiveJob(repo, technicianId, rawId);
    if (job.visit.visit_status !== 'IN_PROGRESS')
      throw new AppError(409, 'INVALID_VISIT_STATE', 'Chỉ sửa được ghi chú tiến độ khi việc đang thực hiện.');
    const row = await repo.findProgress(progressId, job.visit_id);
    if (!row) throw new AppError(404, 'PROGRESS_NOT_FOUND', 'Không tìm thấy ghi chú tiến độ của việc này.');
    assertOwnRecord(job, row, technicianId);
    return { job, row };
  }

  return {
    // GET /technician/jobs — việc của thợ theo trạng thái phân công (mặc định ACTIVE), có phân trang.
    async listJobs(technicianId, query) {
      const f = parseOrThrow(jobListQuerySchema, query, 'Tham số không hợp lệ.');
      const result = await repository().listJobs({ technicianId, ...f });
      const total = Number(result.total);
      return {
        items: result.items.map(toTechnicianJob),
        pagination: pageMeta(f, total),
      };
    },

    // GET /technician/jobs/:id — chi tiết một việc của chính thợ (việc đã kết thúc thì SĐT / địa chỉ bị che).
    async getJob(technicianId, rawId) {
      return { job: toTechnicianJob(await findOwnJob(technicianId, rawId)) };
    },

    // Bắt đầu làm sau khi đã check-in (/arrive): visit SCHEDULED -> IN_PROGRESS, đơn ASSIGNED / READY_FOR_REPAIR -> IN_PROGRESS.
    // Nếu có báo giá đang chờ khách duyệt (SENT), thợ phải chờ khách đồng ý trước khi bắt đầu.
    async startJob(technicianId, rawId) {
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Bắt buộc check-in qua /arrive trước (kiểm tra bán kính GPS, ghi mức trễ, phát voucher bồi thường):
        // trước đây /start bắt đầu việc thẳng, thợ ở xa / đến muộn vẫn làm được mà không bị ghi trễ.
        if (!job.arrived_at)
          throw new AppError(409, 'CHECK_IN_REQUIRED', 'Bạn hãy check-in tại nhà khách hàng trước khi bắt đầu việc.');
        // Thợ phụ không tự bắt đầu lượt đến: phải chờ thợ chính check-in; sau đó chỉ ghi giờ bắt đầu phần việc của mình.
        if (isSupport(job)) {
          if (job.visit.visit_status !== 'IN_PROGRESS')
            throw new AppError(409, 'LEAD_NOT_STARTED', 'Bạn hãy chờ thợ chính check-in rồi mới bắt đầu phần việc của mình.');
          if (!job.started_at) await repo.updateAssignment(job.assignment_id, { started_at: new Date() });
        } else {
          await startVisit(repo, job, technicianId);
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'repair_visit', { action: 'start', assignmentId: Number(rawId) });
      return result;
    },

    // ---------------- Hành trình ----------------

    // Từ chối đơn đang mở (trước khi nhận): đơn không hiện lại cho thợ này.
    async declineOpenRequest(technicianId, rawRequestId, input) {
      const { id: requestId } = parseOrThrow(assignmentIdSchema, { id: rawRequestId }, 'Mã đơn không hợp lệ.');
      const data = parseOrThrow(reasonSchema, input, 'Dữ liệu không hợp lệ.');
      const repo = repository();
      const request = await repo.findRequestStatus(requestId);
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn.');
      if (request.request_status !== 'RECEIVED')
        throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'Đơn không còn chờ nhận.');
      await repo.insertDecline({ requestId, technicianId, reason: sanitizeOrNull(data.reason) });
      log.operation('CREATE', 'open_request_decline', { serviceRequestId: requestId });
      return { request_id: Number(requestId), declined: true };
    },

    // Xuất phát đến nhà khách. Báo giá trước khi đi đang chờ khách duyệt thì chưa được đi.
    // Gọi lại khi đã xuất phát thì không ghi đè giờ xuất phát và không báo khách lần nữa.
    async startTravel(technicianId, rawId) {
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Thợ phụ được xuất phát cả khi thợ chính đã bắt đầu lượt đến.
        const canDepart = job.visit.visit_status === 'SCHEDULED' || (isSupport(job) && job.visit.visit_status === 'IN_PROGRESS');
        if (!canDepart)
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Lượt sửa không ở trạng thái chờ xuất phát.');
        assertQuotationSettled(job);
        if (!job.travel_started_at) {
          await repo.updateAssignment(job.assignment_id, { travel_started_at: new Date() });
          // Chỉ báo khách theo hành trình của thợ chính.
          if (!isSupport(job)) await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'TECH_ON_THE_WAY', icon: '🛵', title: `Thợ đang đến · ${job.visit.request.request_code}`,
            body: 'Thợ đã xuất phát đến địa chỉ của bạn. Mở đơn để xem vị trí thợ.',
          });
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'repair_visit', { action: 'start_travel', assignmentId: Number(rawId) });
      return result;
    },

    // Đến nơi: lưu tọa độ check-in, ghi mức trễ giờ vào đơn, rồi bắt đầu công việc như /start.
    // Lưu ý: phải gọi /travel trước; chỉ check-in được 1 lần; ngoài bán kính check-in thì 409 TOO_FAR_FROM_CUSTOMER.
    async arrive(technicianId, rawId, input) {
      const data = parseOrThrow(arriveSchema, input, 'Tọa độ check-in không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (!job.travel_started_at)
          throw new AppError(409, 'TRAVEL_NOT_STARTED', 'Bạn hãy bấm "Đang đến" trước khi check-in.');
        if (job.arrived_at) throw new AppError(409, 'ALREADY_ARRIVED', 'Bạn đã check-in tại nhà khách hàng rồi.');
        const distanceM = checkInDistance(job.visit.request, data);
        const now = new Date();
        await repo.updateAssignment(job.assignment_id, {
          arrived_at: now,
          check_in_latitude: data.latitude,
          check_in_longitude: data.longitude,
          check_in_accuracy: data.location_accuracy,
        });
        await repo.upsertTechnicianLocation({
          technicianId, latitude: data.latitude, longitude: data.longitude, accuracy: data.location_accuracy, sharingEnabled: true,
        });

        // Thợ phụ: chỉ ghi check-in; không tính trễ / bồi thường / báo khách (đó là theo thợ chính).
        // Lượt đến chỉ bắt đầu (đơn sang IN_PROGRESS) khi THỢ CHÍNH check-in; thợ phụ đến trước thì chờ thợ chính.
        if (isSupport(job)) {
          if (job.visit.visit_status === 'IN_PROGRESS' && !job.started_at) await repo.updateAssignment(job.assignment_id, { started_at: now });
          return {
            job: toTechnicianJob(await repo.findJob(job.assignment_id)),
            lateness: { minutes_late: 0, tier: 'ok', compensation_voucher_issued: false },
            check_in_distance_m: distanceM,
          };
        }
        const late = assessLateness({
          scheduledStart: job.visit.scheduled_start || job.visit.request.preferred_time,
          scheduledEnd: job.visit.scheduled_end || job.visit.request.preferred_time_end,
          acceptedAt: job.assigned_at,
        }, now);
        if (late.tier !== 'ok') {
          // Chỉ ghi mức trễ; % bồi thường tiền cho khách do nhóm tự viết (AIAS Mức 1).
          await repo.updateRequest(job.visit.request_id, { late_minutes: late.minutesLate, late_tier: late.tier });
        }
        // Trễ vừa / nặng: phát voucher bồi thường vào ví khách và chụp mức bồi thường của mẫu vào đơn.
        const compensation = await issueRequestVoucher(repo, job.visit.request_id, LATE_VOUCHER_PREFIX[late.tier], now);
        if (compensation) {
          await repo.updateRequest(job.visit.request_id, {
            late_compensation_percent: compensation.template.discount_percent ?? 0,
            late_compensation_max: compensation.template.max_discount_amount ?? null,
          });
          await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'LATE_COMPENSATION', icon: '🎁', title: `Voucher bồi thường · ${job.visit.request.request_code}`,
            body: `Thợ đến muộn ${late.minutesLate} phút. Mã ${compensation.code} (${compensation.template.label}) đã vào ví voucher của bạn.`,
          });
        }
        if (job.visit.visit_status === 'SCHEDULED') await startVisit(repo, { ...job, started_at: job.started_at }, technicianId);
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'TECH_ARRIVED', icon: late.tier === 'ok' ? '🔍' : '⏰',
          title: late.tier === 'ok' ? `Thợ đã đến · ${job.visit.request.request_code}` : `Thợ đến muộn ${late.minutesLate} phút · ${job.visit.request.request_code}`,
          body: 'Thợ đã check-in tại địa chỉ của bạn và bắt đầu kiểm tra thiết bị.',
        });
        return {
          job: toTechnicianJob(await repo.findJob(job.assignment_id)),
          lateness: { minutes_late: late.minutesLate, tier: late.tier, compensation_voucher_issued: Boolean(compensation) },
          // Khoảng cách tới nhà khách lúc check-in; null = không kiểm tra (đơn chưa có tọa độ / tắt kiểm tra).
          check_in_distance_m: distanceM,
        };
      });
      log.operation('UPDATE', 'repair_visit', { action: 'arrive', assignmentId: Number(rawId) });
      return result;
    },

    // Trả việc sau khi đã nhận: kết thúc phân công (ghi mức + lý do vào end_reason), mở lại đơn cho thợ khác.
    // Đơn về RECEIVED, báo giá đang chờ bị từ chối, thợ được ghi "đã từ chối" để không bị gán lại đơn này.
    async releaseJob(technicianId, rawId, input) {
      const { reason } = parseOrThrow(releaseSchema, input, 'Dữ liệu trả việc không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status === 'WORK_COMPLETED')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Việc đã hoàn thành nên không thể trả việc.');
        const now = new Date();
        const cleanReason = sanitizeOrNull(reason);
        // Thợ phụ trả việc: chỉ rời đội; đơn, lượt đến, báo giá giữ nguyên; hệ thống tìm thợ phụ khác cho phần của họ.
        if (isSupport(job)) {
          await repo.updateAssignment(job.assignment_id, {
            assignment_status: 'CANCELLED', ended_at: now, end_reason: `Thợ phụ trả việc: ${cleanReason}`,
          });
          realtime.leaveRequest(technicianId, job.visit.request_id, client);
          await repo.insertDecline({ requestId: job.visit.request_id, technicianId, reason: cleanReason });
          const added = await dispatch(client).fillSupports(
            { request_id: job.visit.request_id, request_code: job.visit.request.request_code },
            (job.support_category_ids ?? []).map(String));
          return { release: { severity: 'SUPPORT', label: 'Thợ phụ trả việc', apology_voucher_issued: false, reassigned: added.length > 0 } };
        }
        const assess = assessRelease({
          assignedAt: job.assigned_at,
          scheduledStart: job.visit.scheduled_start || job.visit.request.preferred_time,
          onTheWay: Boolean(job.travel_started_at) || job.visit.visit_status === 'IN_PROGRESS',
        }, now);
        // Báo khách trước khi đóng phân công (sau đó đơn mở lại cho thợ khác).
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'TECH_RELEASED', icon: '↩️', title: `Đổi thợ · ${job.visit.request.request_code}`,
          body: 'Thợ không thể tiếp tục đơn của bạn. Hệ thống đang tìm thợ khác.',
        });
        await repo.updateAssignment(job.assignment_id, {
          assignment_status: 'CANCELLED', ended_at: now, end_reason: `${assess.label}: ${cleanReason}`,
        });
        if (job.visit.visit_status === 'IN_PROGRESS') await repo.updateVisit(job.visit_id, { visit_status: 'SCHEDULED' });
        const reqStatus = job.visit.request.request_status;
        if (reqStatus !== 'RECEIVED') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id, from: reqStatus, to: 'RECEIVED',
            changedBy: technicianId, reason: `Thợ trả việc: ${cleanReason}`,
          });
        }
        await repo.rejectPendingQuotations(job.visit.request_id, `Thợ trả việc: ${cleanReason}`);
        realtime.leaveRequest(technicianId, job.visit.request_id, client);
        await repo.insertDecline({ requestId: job.visit.request_id, technicianId, reason: cleanReason });
        // Thợ chính trả việc: các thợ phụ cũng dừng; lần tự gán dưới đây ghép lại cả đội.
        await dispatch(client).endTeam(
          { request_id: job.visit.request_id, request_code: job.visit.request.request_code },
          'Thợ chính trả việc', workNotices.supportRemoved(job.visit.request.request_code));
        // Trả việc khi đã đi / sát giờ hẹn: phát voucher xin lỗi cho khách như app.
        const apology = await issueRequestVoucher(repo, job.visit.request_id, RELEASE_VOUCHER_PREFIX[assess.severity], now);
        if (apology) {
          await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'APOLOGY_VOUCHER', icon: '🎁', title: `Voucher xin lỗi · ${job.visit.request.request_code}`,
            body: `Mã ${apology.code} (${apology.template.label}) đã vào ví voucher của bạn.`,
          });
        }
        // Đơn về RECEIVED -> hệ thống tự gán thợ khác (bỏ qua thợ vừa trả nhờ open_request_decline); không ai -> mở cho thợ tự nhận.
        const redispatch = await dispatch(client).autoAssign(job.visit.request_id, { actorId: technicianId });
        return { release: { severity: assess.severity, label: assess.label, apology_voucher_issued: Boolean(apology), reassigned: redispatch.assigned } };
      });
      log.operation('UPDATE', 'technician_assignment', { action: 'release', assignmentId: Number(rawId), severity: result.release.severity });
      return result;
    },

    // GET /technician/profile: khu vực, bật / tắt nhận việc và chuyên môn của chính thợ.
    // Chưa gán chuyên môn = nhận mọi loại đơn (accepts_all_categories).
    async getWorkArea(technicianId) {
      const repo = repository();
      const [row, specialties] = await Promise.all([repo.findWorkArea(technicianId), repo.listOwnSpecialties(technicianId)]);
      return {
        work_area: row?.work_area ?? null,
        is_accepting_jobs: row?.is_accepting_jobs ?? true,
        specialties: specialties.map((s) => ({
          category_id: toId(s.category_id), category_name: s.category.category_name, is_active: Boolean(s.category.is_active),
        })),
        accepts_all_categories: specialties.length === 0,
      };
    },

    // Thợ bật / tắt nhận việc: tắt thì không được tự gán, không nhận thông báo việc mới, không tự nhận đơn.
    async updateAvailability(technicianId, input) {
      const { is_accepting_jobs: value } = parseOrThrow(availabilitySchema, input, 'Dữ liệu không hợp lệ.');
      if (!await repository().updateAvailability(technicianId, value))
        throw new AppError(404, 'PROFILE_NOT_FOUND', 'Không tìm thấy hồ sơ thợ.');
      log.operation('UPDATE', 'user_information', { action: value ? 'accepting_jobs_on' : 'accepting_jobs_off' });
      return { is_accepting_jobs: value };
    },

    // PATCH /technician/profile — sửa khu vực làm việc của thợ.
    async updateWorkArea(technicianId, input) {
      const { work_area: workArea } = parseOrThrow(workAreaSchema, input, 'Dữ liệu không hợp lệ.');
      const value = sanitizeOrNull(workArea);
      if (!await repository().updateWorkArea(technicianId, value))
        throw new AppError(404, 'PROFILE_NOT_FOUND', 'Không tìm thấy hồ sơ thợ.');
      return { work_area: value };
    },

    // Đánh giá khách dành cho chính thợ: số sao trung bình, % hài lòng (5 sao / tổng), danh sách nhận xét.
    async listMyReviews(technicianId, query) {
      const f = parseOrThrow(reviewListQuerySchema, query, 'Tham số không hợp lệ.');
      const repo = repository();
      const [stats, { rows, count }] = await Promise.all([repo.reviewStats(technicianId), repo.listReviews(technicianId, f)]);
      const total = Number(stats?.count || 0);
      const five = Number(stats?.five_star || 0);
      const n = (v) => (v == null ? null : Number(v));
      return {
        summary: {
          rating_average: stats?.avg != null ? Math.round(Number(stats.avg) * 10) / 10 : null,
          rating_count: total,
          five_star_count: five,
          satisfaction_percent: total ? Math.round((five / total) * 100) : null,
        },
        items: rows.map((r) => ({
          review_id: n(r.review_id),
          request_id: n(r.request_id),
          request_code: r.request?.request_code ?? null,
          rating: n(r.rating),
          review_text: r.review_text ?? null,
          punctuality_rating: n(r.punctuality_rating),
          attitude_rating: n(r.attitude_rating),
          expertise_rating: n(r.expertise_rating),
          created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        })),
        pagination: pageMeta(f, Number(count)),
      };
    },

    // Nhắc khách duyệt báo giá đang chờ (app: remindQuote). Tối đa 1 lần / 10 phút mỗi đơn.
    async remindQuotation(technicianId, rawId) {
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        const pending = (job.visit.request.quotations || []).find((q) => q.quotation_status === 'SENT');
        if (!pending) throw new AppError(409, 'NO_PENDING_QUOTATION', 'Chỉ nhắc được khi báo giá đang chờ khách hàng duyệt.');
        const last = await repo.lastQuoteReminderAt(job.visit.request_id);
        if (last && Date.now() - new Date(last).getTime() < REMIND_INTERVAL_MS) {
          throw new AppError(429, 'REMIND_TOO_SOON', 'Bạn vừa gửi nhắc. Vui lòng chờ 10 phút rồi gửi lại.');
        }
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'QUOTE_REMINDER', icon: '⏰', title: `Nhắc duyệt báo giá · ${job.visit.request.request_code}`,
          body: 'Thợ đang chờ bạn duyệt báo giá để tiếp tục công việc.',
        });
        return { reminded: true };
      });
    },

    // Cập nhật tiến độ % trong lúc sửa, hoặc chỉ ghi chú (không gửi % thì giữ % gần nhất và báo khách ghi chú).
    async addProgress(technicianId, rawId, input) {
      const data = parseOrThrow(progressSchema, input, 'Dữ liệu tiến độ không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in trước khi cập nhật tiến độ.');
        const percent = data.progress_percent ?? await repo.lastProgressPercent(job.visit_id);
        await repo.insertProgress({
          visitId: job.visit_id, assignmentId: job.assignment_id, recordedBy: technicianId,
          percent, note: sanitizeOrNull(data.note),
        });
        // Ghi chú sửa chữa: báo khách như app (addRepairNote).
        if (data.progress_percent === undefined) {
          await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'REPAIR_NOTE', icon: '📝', title: `Thợ cập nhật ghi chú · ${job.visit.request.request_code}`,
            body: sanitizeOrNull(data.note).slice(0, 200),
          });
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('CREATE', 'repair_progress_update', { assignmentId: Number(rawId), percent: data.progress_percent });
      return result;
    },

    // Sửa ghi chú của một dòng tiến độ (PATCH /technician/jobs/:id/progress/:progressId).
    async updateProgress(technicianId, rawId, rawProgressId, input) {
      const { progressId } = parseOrThrow(progressParamsSchema, { id: rawId, progressId: rawProgressId }, 'Mã không hợp lệ.');
      const data = parseOrThrow(updateProgressSchema, input, 'Ghi chú tiến độ không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const { job, row } = await lockOwnProgress(repo, technicianId, rawId, progressId);
        await repo.updateProgress(row.progress_id, { note: sanitizeOrNull(data.note) });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'repair_progress_update', { assignmentId: Number(rawId), progressId: Number(rawProgressId) });
      return result;
    },

    // Xóa một dòng tiến độ (DELETE /technician/jobs/:id/progress/:progressId).
    async removeProgress(technicianId, rawId, rawProgressId) {
      const { progressId } = parseOrThrow(progressParamsSchema, { id: rawId, progressId: rawProgressId }, 'Mã không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const { job, row } = await lockOwnProgress(repo, technicianId, rawId, progressId);
        await repo.deleteProgress(row.progress_id);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('DELETE', 'repair_progress_update', { assignmentId: Number(rawId), progressId: Number(rawProgressId) });
      return result;
    },

    // Các bước thực hiện của việc (quy trình đã chụp vào đơn lúc đặt).
    async getProcedure(technicianId, rawId) {
      return { procedure: toTechnicianJob(await findOwnJob(technicianId, rawId)).procedure };
    },

    // Thợ tick 1 bước: DONE (đủ chỉ số đo + ảnh nếu bước yêu cầu), SKIPPED (bước không bắt buộc), PENDING (mở lại).
    // Mỗi lần đổi trạng thái ghi 1 dòng tiến độ với % tự tính, để màn theo dõi của khách cập nhật như cũ.
    async updateProcedureStep(technicianId, rawId, rawStepId, input) {
      const { stepId } = parseOrThrow(procedureStepParamsSchema, { id: rawId, stepId: rawStepId }, 'Mã không hợp lệ.');
      const data = parseOrThrow(procedureStepUpdateSchema, input, 'Dữ liệu bước thực hiện không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in trước khi cập nhật các bước thực hiện.');
        const step = await repo.findProcedureStep(stepId, job.visit.request_id);
        if (!step) throw new AppError(404, 'PROCEDURE_STEP_NOT_FOUND', 'Không tìm thấy bước thực hiện của việc này.');
        await assertStepInSupportScope(repo, job, step);
        validateProcedureStep(step, data);

        const photoIds = [...new Set(data.photo_ids || [])];
        if (photoIds.length) {
          const own = await repo.findVisitPhotos(photoIds, job.visit_id, technicianId);
          if (own.length !== photoIds.length) {
            throw new AppError(400, 'INVALID_PHOTO', 'Ảnh phải do bạn tải lên cho việc này (POST /uploads kèm job_id).',
              [{ field: 'photo_ids', message: 'Có ảnh không thuộc việc này.' }]);
          }
          await repo.linkPhotosToStep(photoIds, stepId);
        }

        if (data.status === 'DONE' && step.require_photo && await repo.countStepPhotos(stepId) === 0) {
          throw new AppError(400, 'PHOTO_REQUIRED', 'Bạn hãy đính kèm ít nhất một ảnh trước khi đánh dấu xong bước này.',
            [{ field: 'photo_ids', message: 'Bước này bắt buộc có ảnh.' }]);
        }

        // Giữ thời điểm xong cũ khi chỉ sửa checklist / ghi chú của bước đã xong.
        const changed = step.step_status !== data.status;
        const resolved = data.status !== 'PENDING';
        await repo.updateProcedureStep(stepId, {
          step_status: data.status,
          ...(data.checked_items !== undefined ? { checked_items: data.checked_items } : {}),
          ...(data.note !== undefined ? { note: sanitizeOrNull(data.note) } : {}),
          done_at: resolved ? (changed ? new Date() : step.done_at) : null,
          done_by: resolved ? technicianId : null,
        });

        const fresh = await repo.findJob(job.assignment_id);
        let updated = toTechnicianJob(fresh);
        if (changed) {
          await repo.insertProgress({
            visitId: job.visit_id, assignmentId: job.assignment_id, recordedBy: technicianId,
            // % cho khách tính trên TOÀN BỘ quy trình của đơn, không chỉ phần của thợ này.
            percent: toProcedure(fresh.visit.request.items || [])?.progress_percent ?? 0,
            note: `${STEP_STATUS_LABEL[data.status]} bước ${step.step_no}: ${step.title}`,
          });
          updated = toTechnicianJob(await repo.findJob(job.assignment_id));
          // Không tạo thông báo (tránh làm phiền khách mỗi bước) nhưng phát realtime sau commit để màn chi tiết đơn của khách,
          // thợ cùng đội và văn phòng tải lại quy trình / tiến độ. Chỉ phát khi trạng thái bước đổi (sửa checklist / ghi chú thì không).
          const event = { request_id: toId(job.visit.request_id), type: 'PROCEDURE_STEP_UPDATED' };
          realtime.toRequest(job.visit.request_id, 'request:updated', event, client);
          realtime.toOffice('request:updated', event, client);
        }
        return { job: updated };
      });
      log.operation('UPDATE', 'request_procedure_step', { assignmentId: Number(rawId), stepId, status: data.status });
      return result;
    },

    // Sửa số lượng (và ghi chú nếu gửi) của vật tư đã ghi trong lần sửa hiện tại.
    async updateMaterialUsage(technicianId, rawId, rawUsageId, input) {
      const { usageId } = parseOrThrow(materialUsageParamsSchema, { id: rawId, usageId: rawUsageId }, 'Mã không hợp lệ.');
      const data = parseOrThrow(materialQuantitySchema, input, 'Dữ liệu vật tư không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        await ownUsageInProgress(repo, job, usageId, technicianId);
        await repo.updateMaterialUsage(usageId, {
          used_quantity: data.used_quantity, ...(data.notes !== undefined ? { notes: sanitizeOrNull(data.notes) } : {}),
        });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'material_usage', { assignmentId: Number(rawId), usageId });
      return result;
    },

    // Xóa một dòng vật tư đã ghi trong lần sửa hiện tại.
    async removeMaterialUsage(technicianId, rawId, rawUsageId) {
      const { usageId } = parseOrThrow(materialUsageParamsSchema, { id: rawId, usageId: rawUsageId }, 'Mã không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        await ownUsageInProgress(repo, job, usageId, technicianId);
        await repo.deleteMaterialUsage(usageId);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('DELETE', 'material_usage', { assignmentId: Number(rawId), usageId });
      return result;
    },

    // Ghi chẩn đoán; nếu cần báo giá phát sinh thì chuyển đơn sang chờ báo giá.
    // needs_quotation = false khi đơn đang chờ báo giá -> đơn về READY_FOR_REPAIR (làm theo dịch vụ gốc).
    async submitDiagnosis(technicianId, rawId, input) {
      const data = parseOrThrow(diagnosisSchema, input, 'Dữ liệu chẩn đoán không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in trước khi ghi chẩn đoán.');
        const entry = {
          symptoms: sanitizeOrNull(data.symptoms),
          findings: sanitizeOrNull(data.findings),
          recommendation: sanitizeOrNull(data.repair_recommendation),
        };
        // App gửi lại đúng nội dung bản mới nhất của chính thợ (bấm lặp, gửi báo giá bổ sung kèm chẩn đoán cũ)
        // -> không ghi thêm bản trùng (khách sẽ thấy 2 dòng giống hệt); trạng thái đơn vẫn xử lý như dưới.
        if (!isSameAsLatestDiagnosis(job.visit.diagnoses, technicianId, entry)) {
          await repo.insertDiagnosis({ visitId: job.visit_id, recordedBy: technicianId, ...entry });
        }
        const reqStatus = job.visit.request.request_status;
        if (data.needs_quotation && reqStatus === 'IN_PROGRESS') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id, from: reqStatus, to: 'DIAGNOSED_PENDING_QUOTATION',
            changedBy: technicianId, reason: 'Thợ chẩn đoán có phát sinh, chờ lập báo giá',
          });
        } else if (!data.needs_quotation && reqStatus === 'DIAGNOSED_PENDING_QUOTATION') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id, from: reqStatus, to: 'READY_FOR_REPAIR',
            changedBy: technicianId, reason: 'Thợ xác nhận làm theo dịch vụ gốc, không phát sinh chi phí',
          });
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('CREATE', 'diagnosis', { assignmentId: Number(rawId) });
      return result;
    },

    // Sửa bản chẩn đoán đã ghi (PATCH /technician/jobs/:id/diagnosis/:diagnosisId), chỉ khi đang sửa.
    // Chỉ sửa được bản do chính thợ ghi trong lượt đến này; không đổi trạng thái đơn.
    async updateDiagnosis(technicianId, rawId, rawDiagnosisId, input) {
      const { diagnosisId } = parseOrThrow(diagnosisParamsSchema, { id: rawId, diagnosisId: rawDiagnosisId }, 'Mã không hợp lệ.');
      const data = parseOrThrow(updateDiagnosisSchema, input, 'Dữ liệu chẩn đoán không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Chỉ sửa được chẩn đoán khi việc đang thực hiện.');
        const row = await repo.findDiagnosis(diagnosisId, job.visit_id, technicianId);
        if (!row) throw new AppError(404, 'DIAGNOSIS_NOT_FOUND', 'Không tìm thấy chẩn đoán của việc này.');
        const fields = {};
        if ('symptoms' in data) fields.symptoms = sanitizeOrNull(data.symptoms);
        if ('findings' in data) fields.findings = sanitizeOrNull(data.findings);
        if ('repair_recommendation' in data) fields.repair_recommendation = sanitizeOrNull(data.repair_recommendation);
        await repo.updateDiagnosis(row.diagnosis_id, fields);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'diagnosis', { assignmentId: Number(rawId), diagnosisId: Number(rawDiagnosisId) });
      return result;
    },

    // Lập và gửi báo giá cho khách hàng (bảng hrmss.quotation & hrmss.quotation_item).
    //  - Trước khi xuất phát (visit SCHEDULED, đơn ASSIGNED): báo giá INITIAL, khách đồng ý thì thợ mới đi.
    //  - Sau khi check-in (visit IN_PROGRESS): báo giá phát sinh, đơn chuyển chờ khách duyệt.
    // Lưu ý: có báo giá REVISION_REQUESTED thì sửa và gửi lại chính báo giá đó thay vì tạo báo giá mới.
    async submitQuotation(technicianId, rawId, input) {
      const data = parseOrThrow(submitQuotationSchema, input, 'Dữ liệu báo giá không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        const reqStatus = job.visit.request.request_status;
        const visitStatus = job.visit.visit_status;
        const quotes = job.visit.request.quotations || [];
        const isPreVisit = visitStatus === 'SCHEDULED' && reqStatus === 'ASSIGNED';
        if (!isPreVisit && visitStatus !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Lượt sửa không ở trạng thái được gửi báo giá.');
        if (quotes.some((q) => q.quotation_status === 'SENT'))
          throw new AppError(409, 'QUOTATION_PENDING', 'Đã có báo giá đang chờ khách hàng duyệt.');
        if (isPreVisit && quotes.some((q) => q.quotation_status === 'APPROVED'))
          throw new AppError(409, 'QUOTATION_ALREADY_APPROVED', 'Khách hàng đã duyệt báo giá. Bạn hãy đến nhà khách hàng.');
        // Khách không có app (đơn hotline) không duyệt được báo giá từ xa: đến nơi kiểm tra rồi báo giá tại chỗ.
        if (isPreVisit && !(await repo.customerHasAppAccount(job.visit.request_id)))
          throw new AppError(409, 'PRE_VISIT_QUOTE_NEEDS_APP',
            'Khách hàng này không dùng ứng dụng. Bạn hãy đến nhà khách hàng và gửi báo giá tại chỗ.');
        // Ghi chẩn đoán kèm báo giá trong cùng transaction (mobile gửi để bỏ một request tuần tự).
        if (data.diagnosis && visitStatus !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in trước khi ghi chẩn đoán.');
        if (data.diagnosis) {
          const entry = {
            symptoms: sanitizeOrNull(data.diagnosis.symptoms),
            findings: sanitizeOrNull(data.diagnosis.findings),
            recommendation: sanitizeOrNull(data.diagnosis.repair_recommendation),
          };
          if (!isSameAsLatestDiagnosis(job.visit.diagnoses, technicianId, entry)) {
            await repo.insertDiagnosis({ visitId: job.visit_id, recordedBy: technicianId, ...entry });
          }
        }
        // Loại báo giá do server quyết theo lượt đến (INITIAL thay giá đã đặt, SUPPLEMENTAL cộng thêm).
        // quotation_type của app chỉ để tham khảo: app cũ luôn gửi INITIAL, chặn 400 làm thợ không gửi được báo giá
        // phát sinh -> dùng loại của server và ghi log để biết app còn gửi sai.
        const quotationType = isPreVisit ? 'INITIAL' : 'SUPPLEMENTAL';
        if (data.quotation_type && data.quotation_type !== quotationType) {
          log.warn('Client quotation type ignored', { assignmentId: Number(rawId), sent: data.quotation_type, used: quotationType });
        }
        // Báo giá phát sinh được CỘNG THÊM vào giá đã đặt (shared/pricing/bill.js), nên không được chứa lại
        // dịch vụ khách đã đặt (theo request_service_id hoặc trùng tên dịch vụ), nếu không khách bị tính 2 lần.
        if (!isPreVisit) {
          const booked = job.visit.request.items || [];
          const bookedIds = new Set(booked.map((b) => String(b.request_service_id)));
          const bookedNames = new Set(booked.map((b) => normalizeName(b.service_name_snapshot)));
          const duplicated = data.items
            .map((it, index) => ({ it, index }))
            .filter(({ it }) => (it.request_service_id && bookedIds.has(String(it.request_service_id)))
              || (it.item_type === 'SERVICE' && bookedNames.has(normalizeName(it.description_snapshot))));
          if (duplicated.length) {
            throw new AppError(400, 'QUOTATION_DUPLICATES_BOOKED_SERVICE',
              'Báo giá phát sinh chỉ được gồm phần việc thêm; các dịch vụ đã đặt đã được tính tiền.',
              duplicated.map(({ index }) => ({ field: `items.${index}`, message: 'Dịch vụ này đã có trong đơn đã đặt.' })));
          }
          // Báo giá phát sinh y hệt một báo giá phát sinh khách đã duyệt của đơn: chặn, nếu không khách bị tính 2 lần
          // (mỗi báo giá APPROVED đều được cộng vào hóa đơn). Cần làm lại đúng phần đó thì ghi rõ khác biệt trong tên dòng.
          const key = quotationItemsKey(data.items);
          const same = quotes.find((q) => q.quotation_type === 'SUPPLEMENTAL' && q.quotation_status === 'APPROVED'
            && quotationItemsKey(q.items) === key);
          if (same) {
            throw new AppError(409, 'QUOTATION_DUPLICATE',
              'Báo giá phát sinh này trùng với báo giá khách hàng đã duyệt.',
              [{ field: 'items', message: same.quotation_code }]);
          }
        }

        const sanitizedItems = data.items.map((it) => ({
          ...it,
          description_snapshot: sanitizeOrNull(it.description_snapshot),
        }));
        const totalAmount = sanitizedItems.reduce(
          (sum, it) => sum + Number(it.quantity) * Number(it.unit_price),
          0
        );
        // Báo khách có báo giá chờ duyệt (tiền hiển thị theo tổng báo giá, chưa trừ ưu đãi).
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'QUOTATION_SENT', icon: '🧾', title: `Báo giá cho đơn ${job.visit.request.request_code}`,
          body: `Tổng ${Math.round(totalAmount).toLocaleString('vi-VN')}đ. Vui lòng xem và duyệt báo giá.`,
        });
        // Khách đã yêu cầu báo giá lại -> cập nhật và gửi lại chính báo giá đó.
        const toRevise = quotes.find((q) => q.quotation_status === 'REVISION_REQUESTED');
        if (toRevise) {
          await repo.reviseQuotation({ quotationId: toRevise.quotation_id, totalAmount: totalAmount.toFixed(2), items: sanitizedItems });
          if (!isPreVisit && reqStatus !== 'DIAGNOSED_PENDING_QUOTATION') {
            await repo.changeRequestStatus({
              requestId: job.visit.request_id,
              from: reqStatus,
              to: 'DIAGNOSED_PENDING_QUOTATION',
              changedBy: technicianId,
              reason: `Thợ gửi lại báo giá ${toRevise.quotation_code} chờ khách hàng duyệt`,
            });
          }
          return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
        }

        // quotation_code UNIQUE: 6 số cuối thời gian + 6 số ngẫu nhiên (crypto) để 2 báo giá gửi cùng lúc không trùng mã.
        const quotationCode = `QT-${Date.now().toString().slice(-6)}${randomInt(100000, 1000000)}`;

        await repo.insertQuotation({
          requestId: job.visit.request_id,
          createdBy: technicianId,
          quotationCode,
          quotationType,
          totalAmount: totalAmount.toFixed(2),
          items: sanitizedItems,
        });

        // Báo giá trước khi đi: giữ đơn ở ASSIGNED, khách duyệt trên app.
        if (!isPreVisit && reqStatus !== 'DIAGNOSED_PENDING_QUOTATION') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id,
            from: reqStatus,
            to: 'DIAGNOSED_PENDING_QUOTATION',
            changedBy: technicianId,
            reason: `Thợ gửi báo giá ${quotationCode} chờ khách hàng duyệt`,
          });
        }

        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('CREATE', 'quotation', { assignmentId: Number(rawId) });
      return result;
    },

    // PATCH /technician/jobs/:id/quotation-items/:itemId/receipt — gắn ảnh biên lai cho linh kiện mua ngoài khách đã duyệt.
    // Ảnh tải trước bằng POST /uploads (job_id); gửi lại thì thay ảnh cũ.
    // Theo app (reconcileMissingPartReceipts tự gắn lại từ ảnh đã tải): không ràng buộc loại ảnh,
    // một ảnh dùng được cho nhiều dòng; chỉ cần ảnh do chính thợ tải cho lượt đến này.
    async attachReceipt(technicianId, rawId, rawItemId, input) {
      const { itemId } = parseOrThrow(quotationItemParamsSchema, { id: rawId, itemId: rawItemId }, 'Mã không hợp lệ.');
      const { attachment_id: attachmentId } = parseOrThrow(receiptSchema, input, 'Dữ liệu hóa đơn mua hàng không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in trước khi đính kèm hóa đơn mua hàng.');
        const item = await repo.findQuotationItem(itemId, job.visit.request_id);
        if (!item) throw new AppError(404, 'QUOTATION_ITEM_NOT_FOUND', 'Không tìm thấy dòng báo giá.');
        if (!item.is_external_purchase) throw new AppError(409, 'NOT_EXTERNAL_PURCHASE', 'Dòng này không phải linh kiện mua ngoài.');
        if (item.quotation.quotation_status !== 'APPROVED')
          throw new AppError(409, 'QUOTATION_NOT_APPROVED', 'Chỉ mua linh kiện sau khi khách hàng duyệt báo giá.');
        if ((await repo.findVisitPhotos([attachmentId], job.visit_id, technicianId)).length !== 1) {
          throw new AppError(400, 'INVALID_PHOTO', 'Hóa đơn mua hàng phải do bạn tải lên cho việc này (POST /uploads kèm job_id).',
            [{ field: 'attachment_id', message: 'Ảnh không thuộc việc này.' }]);
        }
        await repo.setQuotationItemReceipt(itemId, attachmentId);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'quotation_item', { action: 'receipt', assignmentId: Number(rawId), quotationItemId: Number(itemId) });
      return result;
    },

    // Ghi nhận vật tư linh kiện sử dụng thực tế (bảng hrmss.material_usage); chỉ khi lượt đến đang IN_PROGRESS.
    async recordMaterialUsage(technicianId, rawId, input) {
      const data = parseOrThrow(materialUsageSchema, input, 'Dữ liệu vật tư không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in trước khi ghi vật tư.');

        const mat = await repo.findMaterialById(data.material_id);
        if (!mat) {
          throw new AppError(404, 'MATERIAL_NOT_FOUND', 'Không tìm thấy vật tư trong danh mục.');
        }

        await repo.insertMaterialUsage({
          visitId: job.visit_id,
          materialId: data.material_id,
          recordedBy: technicianId,
          usedQuantity: data.used_quantity,
          notes: sanitizeOrNull(data.notes),
        });

        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('CREATE', 'material_usage', { assignmentId: Number(rawId) });
      return result;
    },

    // Lấy danh mục vật tư linh kiện chuẩn (bảng hrmss.material)
    async listMaterials() {
      const rows = await repository().listMaterials();
      return {
        items: rows.map((m) => ({
          material_id: toId(m.material_id),
          material_name: m.material_name,
          unit_of_measure: m.unit_of_measure,
          unit_price: m.unit_price == null ? null : Number(m.unit_price),
          // Số ngày bảo hành linh kiện theo danh mục (null = không bảo hành); thợ báo giá vật tư này thì tự có bảo hành.
          warranty_days: m.warranty_days == null ? null : Number(m.warranty_days),
        })),
      };
    },

    // Lấy danh sách đơn hàng mới chờ nhận (RECEIVED) trên App Thợ.
    // Lọc theo chuyên môn của thợ (nếu có) rồi mới cắt tối đa OPEN_REQUEST_LIMIT đơn.
    async listOpenRequests(technicianId = null) {
      const repo = repository();
      if (typeof repo.listOpenRequests !== 'function') return { items: [] };
      let rows = await repo.listOpenRequests(technicianId);
      const filter = technicianId ? await specialtyFilter(repo, technicianId) : null;
      if (filter) {
        const ok = await filter(rows.map((r) => (r.items || []).map((it) => it.service_id)));
        rows = rows.filter((_r, i) => ok[i]);
      }
      // Chỉ hiện đơn có giờ bắt đầu hẹn nằm trong một ca AVAILABLE của thợ (giống luật khi nhận đơn); đơn chưa có giờ hẹn vẫn hiện.
      if (technicianId && rows.length && typeof repo.listAvailableShifts === 'function') {
        const shifts = await repo.listAvailableShifts(technicianId);
        rows = rows.filter((r) => {
          if (!r.preferred_time) return true;
          const t = new Date(r.preferred_time).getTime();
          return shifts.some((s) => new Date(s.starts_at).getTime() <= t && new Date(s.ends_at).getTime() > t);
        });
      }
      // Ẩn đơn cách thợ hơn 20 km (luật bán kính của dispatch). Thợ chưa có vị trí mới (< 30 phút) thì vẫn hiện:
      // bấm nhận sẽ báo NO_LOCATION để bật định vị.
      if (technicianId && rows.length && typeof repo.findTechnicianLocation === 'function') {
        const loc = await repo.findTechnicianLocation(technicianId);
        const tech = loc && Number(loc.age_s) * 1000 < LOCATION_FRESH_MS ? toGeoPoint(loc.latitude, loc.longitude) : null;
        if (tech) {
          rows = rows.filter((r) => {
            const home = toGeoPoint(r.service_latitude, r.service_longitude);
            return !home || distanceMeters(home, tech) <= MAX_DISTANCE_M;
          });
        }
      }
      rows = rows.slice(0, OPEN_REQUEST_LIMIT);
      return {
        items: rows.map((r) => ({
          request_id: toId(r.request_id),
          request_code: r.request_code,
          request_status: r.request_status,
          problem_description: r.problem_description ?? null,
          preferred_time: r.preferred_time ? new Date(r.preferred_time).toISOString() : null,
          // Chợ việc: thợ CHƯA nhận việc -> chỉ thấy khu vực (bỏ số nhà) và SĐT che; nhận việc xong mới thấy đầy đủ
          // (toTechnicianJob). Tránh thợ gom hàng loạt SĐT / địa chỉ khách từ danh sách đơn mở.
          address_text: areaOnlyAddress(r.service_address_snapshot),
          contact_name: r.contact_name_snapshot,
          contact_phone: maskPhone(r.contact_phone_snapshot),
          created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
          services: (r.items || []).map((it) => ({
            request_service_id: toId(it.request_service_id),
            service_id: toId(it.service_id),
            service_name: it.service_name_snapshot,
            selected_price: Number(it.selected_price || 0).toFixed(2),
          })),
        })),
      };
    },

    // Thợ nhận việc mới (RECEIVED -> ASSIGNED, tạo technician_assignment ACTIVE).
    // Chặn khi: đủ số việc tối đa, đang tắt nhận việc, sai chuyên môn, từng từ chối / trả đơn này, trùng giờ.
    async acceptOpenRequest(technicianId, rawRequestId) {
      const { id: requestId } = parseOrThrow(assignmentIdSchema, { id: rawRequestId }, 'Mã đơn không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        // Khóa đơn rồi mới khóa theo thợ: cùng thứ tự với văn phòng giao / hệ thống tự gán (tránh deadlock).
        if (typeof repo.lockOpenRequest === 'function' && (await repo.lockOpenRequest(requestId)) === null) {
          throw new AppError(404, 'REQUEST_NOT_FOUND', 'Không tìm thấy đơn sửa chữa.');
        }
        // Đã giữ đủ việc thì không nhận thêm (khóa theo thợ để đếm đúng khi bấm nhận 2 đơn cùng lúc).
        if (typeof repo.lockTechnicianForAccept === 'function') await repo.lockTechnicianForAccept(technicianId);
        if (repo.countActiveJobs && await repo.countActiveJobs(technicianId) >= TECH_POLICY.maxActiveJobs) {
          throw new AppError(409, 'TOO_MANY_ACTIVE_JOBS', `Bạn đang giữ tối đa ${TECH_POLICY.maxActiveJobs} việc. Hãy hoàn thành hoặc trả bớt việc trước khi nhận thêm.`);
        }
        if ((await repo.findWorkArea?.(technicianId))?.is_accepting_jobs === false) {
          throw new AppError(409, 'NOT_ACCEPTING_JOBS', 'Bạn hãy bật nhận việc trước khi nhận đơn.');
        }
        // Không cho nhận đơn ngoài chuyên môn bằng cách gọi thẳng API (danh sách đã ẩn đơn này).
        const filter = await specialtyFilter(repo, technicianId);
        if (filter && !(await filter([await repo.findRequestServiceIds(requestId)]))[0]) {
          throw new AppError(409, 'SPECIALTY_MISMATCH', 'Đơn này nằm ngoài chuyên môn của bạn.');
        }
        // Danh sách đã ẩn các đơn này, nhưng gọi thẳng API thì phải chặn ở đây: thợ vừa trả việc không tự nhận lại
        // (khách đã nhận voucher xin lỗi), và không nhận 2 việc trùng khung giờ (giống luật khi văn phòng giao).
        const blockers = await repo.acceptBlockers?.(technicianId, requestId);
        if (blockers?.declined) {
          throw new AppError(409, 'REQUEST_DECLINED', 'Bạn đã từ chối hoặc trả đơn này nên không thể nhận lại.');
        }
        if (blockers?.timeConflict) {
          throw new AppError(409, 'TIME_CONFLICT', 'Đơn này trùng giờ với một việc khác bạn đang giữ.');
        }
        if (blockers?.noShift) {
          throw new AppError(409, 'NO_SHIFT', 'Bạn không có ca làm việc vào giờ bắt đầu của đơn này.');
        }
        if (blockers?.noLocation) {
          throw new AppError(409, 'NO_LOCATION', 'Bạn hãy bật vị trí để hệ thống kiểm tra khoảng cách đến khách hàng, rồi thử lại.');
        }
        if (blockers?.tooFar) {
          throw new AppError(409, 'TOO_FAR', 'Bạn đang cách nhà khách hàng hơn 20 km.');
        }
        const assignmentId = await repo.acceptOpenRequest({ technicianId, requestId });
        if (!assignmentId) {
          throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'Đơn không còn chờ nhận hoặc đã có thợ nhận.');
        }
        const accepted = await repo.findJob(assignmentId);
        await notifier(client).requestCustomer(requestId, techAssignedNotice(accepted?.visit?.request?.request_code));
        return { job: toTechnicianJob(accepted) };
      });
      log.operation('CREATE', 'technician_assignment', { action: 'accept_open_request', serviceRequestId: requestId });
      return result;
    },

    // Cập nhật vị trí GPS trực tiếp của kỹ thuật viên (bảng hrmss.user_location_state).
    async updateLocation(technicianId, input) {
      const data = parseOrThrow(locationUpdateSchema, input, 'Tọa độ GPS không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const location = await repo.upsertTechnicianLocation({
          technicianId,
          latitude: data.latitude,
          longitude: data.longitude,
          accuracy: data.location_accuracy,
          sharingEnabled: data.location_sharing_enabled,
        });
        // Khách đang mở đơn mà thợ đang trên đường tới nhận vị trí ngay (sau commit); tắt chia sẻ thì không phát.
        if (location.location_sharing_enabled) {
          for (const requestId of await repo.onTheWayRequestIds(technicianId)) {
            realtime.toRequest(requestId, 'technician:location', { request_id: toId(requestId), ...location }, client);
          }
        }
        return { location };
      });
      log.debug('GPS location updated', { sharingEnabled: data.location_sharing_enabled });
      return result;
    },

    // Báo hoàn thành (theo app: completeJob): visit WORK_COMPLETED, phân công ENDED, đơn -> PENDING_PAYMENT;
    // cash_collected -> ghi tiền mặt thợ thu. Sau đó billing.settleAfterWork chốt trạng thái theo tiền đã trả:
    // READY_FOR_ACCEPTANCE (đủ, cộng điểm) / PARTIALLY_PAID_RECEIVABLE / PENDING_PAYMENT, hoặc COMPLETED nếu khách đã trả đủ qua payOS.
    // Bảo hành bắt đầu từ biên bản nghiệm thu PASSED, không phải ở đây.
    // Lưu ý: chặn nếu còn bước bắt buộc chưa xong, linh kiện mua ngoài thiếu biên lai, hoặc đơn ngoài bảo hành chưa có báo giá duyệt.
    async completeJob(technicianId, rawId, input) {
      const data = parseOrThrow(completeVisitSchema, input, 'Dữ liệu hoàn thành không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Lượt sửa chưa bắt đầu hoặc đã hoàn thành.');
        const reqStatus = job.visit.request.request_status;
        if (reqStatus === 'DIAGNOSED_PENDING_QUOTATION')
          throw new AppError(409, 'QUOTATION_PENDING', 'Khách hàng chưa duyệt báo giá phát sinh.');
        const unfinished = unfinishedRequiredSteps(job);
        if (unfinished.length) {
          throw new AppError(409, 'PROCEDURE_INCOMPLETE', 'Bạn hãy hoàn thành mọi bước bắt buộc trước khi nộp biên bản.', unfinished);
        }
        const noReceipt = externalPartsWithoutReceipt(job);
        if (noReceipt.length) {
          throw new AppError(409, 'RECEIPT_REQUIRED', 'Bạn hãy đính kèm hóa đơn mua hàng cho mọi linh kiện mua ngoài trước khi nộp biên bản.', noReceipt);
        }
        // Đơn bảo hành thợ đã chuyển "ngoài bảo hành": phải có báo giá khách DUYỆT rồi mới nộp biên bản
        // (nếu không, hoá đơn tính theo đơn bảo hành 0đ -> sửa có phí thành miễn phí).
        if (job.visit.request.out_of_warranty_at
          && !(job.visit.request.quotations || []).some((q) => q.quotation_status === 'APPROVED')) {
          throw new AppError(409, 'QUOTATION_REQUIRED', 'Sửa chữa ngoài bảo hành cần có báo giá khách hàng đã duyệt trước khi nộp biên bản.');
        }
        await repo.updateVisit(job.visit_id, {
          visit_status: 'WORK_COMPLETED', work_performed: sanitizeOrNull(data.work_performed),
          testing_result: sanitizeOrNull(data.testing_result), handover_result: sanitizeOrNull(data.handover_result),
          ...(data.safety_checklist ? { safety_checklist: data.safety_checklist.map(sanitizeOrNull) } : {}),
          ...(data.customer_signature ? { customer_signature: sanitizeOrNull(data.customer_signature) } : {}),
        });
        // Thợ tự xác nhận xong: ghi completed_at lần đầu; ended_at chỉ dành cho kết thúc hành chính (RP3).
        await repo.updateAssignment(job.assignment_id, {
          assignment_status: 'ENDED', completed_at: job.completed_at || new Date(),
        });
        await refreshLocationAtSite(repo, technicianId, job);
        // Thợ chính nộp biên bản = cả đội xong: thợ phụ chưa báo xong phần việc thì kết thúc luôn.
        await repo.endSupportsOfVisit(job.visit_id);
        // Sửa xong -> khách kiểm tra thiết bị hoạt động rồi thanh toán -> văn phòng nghiệm thu (điểm, bảo hành tính lúc nghiệm thu).
        await repo.changeRequestStatus({
          requestId: job.visit.request_id, from: reqStatus, to: 'PENDING_PAYMENT',
          changedBy: technicianId, reason: 'Thợ nộp biên bản hoàn thành, chờ khách kiểm tra thiết bị và thanh toán',
        });
        const ops = billing(client);
        const cash = data.cash_collected ? await ops.recordCashByTechnician(job.visit.request_id, technicianId) : null;
        // Thu đủ tiền mặt / đơn 0đ -> chờ nghiệm thu ngay; còn thiếu -> chờ khách thanh toán.
        // Khách đã trả trước đủ qua payOS -> settleAfterWork tự động nghiệm thu, trả COMPLETED và đã tự báo khách
        // ("đơn đã hoàn tất" + bảo hành) -> không gửi thêm thông báo ở đây.
        const status = await ops.settleAfterWork(job.visit.request_id, technicianId);
        const code = job.visit.request.request_code;
        if (status !== 'COMPLETED') await notifier(client).requestCustomer(job.visit.request_id, status === 'READY_FOR_ACCEPTANCE' ? {
          type: 'JOB_SUBMITTED', icon: '🎉', title: `Đơn ${code} đã hoàn thành`,
          body: 'Kỹ thuật viên đã nộp biên bản và bạn đã thanh toán đủ. Điểm tích lũy đã được cộng; bảo hành bắt đầu khi văn phòng lập biên bản nghiệm thu.',
        } : {
          type: 'PAYMENT_DUE', icon: '💳', title: `Thợ đã sửa xong đơn ${code}`,
          body: 'Bạn kiểm tra thiết bị hoạt động bình thường rồi thanh toán trên ứng dụng hoặc trả tiền mặt cho thợ.',
        });
        return {
          job: toTechnicianJob(await repo.findJob(job.assignment_id)),
          completion: { request_status: status, cash_recorded_amount: cash ? cash.amount : null },
        };
      });
      log.operation('UPDATE', 'repair_visit', { action: 'complete', assignmentId: Number(rawId) });
      return result;
    },

    // POST /technician/jobs/:id/quotation/onsite-approval — khách KHÔNG có tài khoản app (đơn hotline) đồng ý báo giá
    // ngay tại nhà: thợ chính gửi ảnh báo giá có chữ ký khách, báo giá -> APPROVED (decision_method SIGNATURE),
    // đơn -> READY_FOR_REPAIR như khách duyệt trên app. Khách có app thì phải duyệt trên app (409 CUSTOMER_HAS_APP).
    // Lưu ý: chỉ ghi nhận ĐỒNG Ý; khách từ chối thì văn phòng hủy đơn như hiện nay.
    async approveQuotationOnSite(technicianId, rawId, input) {
      const data = parseOrThrow(onSiteApprovalSchema, input, 'Dữ liệu duyệt báo giá tại chỗ không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        const request = job.visit.request;
        if (job.visit.visit_status !== 'IN_PROGRESS' || request.request_status !== 'DIAGNOSED_PENDING_QUOTATION')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in và gửi báo giá tại chỗ trước khi ghi nhận khách hàng đồng ý.');
        if (await repo.customerHasAppAccount(request.request_id))
          throw new AppError(409, 'CUSTOMER_HAS_APP', 'Khách hàng này dùng ứng dụng nên phải duyệt báo giá trên ứng dụng.');
        const quotation = (request.quotations || [])
          .filter((q) => q.quotation_status === 'SENT')
          .sort((a, b) => Number(b.quotation_id) - Number(a.quotation_id))[0];
        if (!quotation) throw new AppError(409, 'NO_PENDING_QUOTATION', 'Đơn này không có báo giá nào đang chờ duyệt.');

        // Ảnh phải do chính thợ tải cho lượt đến này.
        const photoIds = [...new Set(data.photo_ids)];
        const owned = await repo.findVisitPhotos(photoIds, job.visit_id, technicianId);
        if (owned.length !== photoIds.length)
          throw new AppError(400, 'INVALID_PHOTO', 'Ảnh phải do bạn tải lên cho việc này.',
            [{ field: 'photo_ids', message: 'Bạn hãy tải ảnh báo giá có chữ ký qua POST /uploads kèm job_id trước.' }]);
        await repo.markDocumentPhotos(photoIds);

        await repo.recordOnSiteApproval(quotation.quotation_id, request.request_id, technicianId);
        const note = sanitizeOrNull(data.note);
        await repo.changeRequestStatus({
          requestId: request.request_id, from: request.request_status, to: 'READY_FOR_REPAIR', changedBy: technicianId,
          reason: `Khách đồng ý báo giá ${quotation.quotation_code} tại chỗ, có chữ ký (ảnh #${photoIds.join(', #')})${note ? `: ${note}` : ''}`,
        });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'quotation', { action: 'onsite_approval', assignmentId: Number(rawId) });
      return result;
    },

    // Thợ phụ báo xong phần việc của mình (POST /technician/jobs/:id/finish-part): kết thúc phân công của họ,
    // báo thợ chính. Đơn và lượt đến giữ nguyên; thợ chính vẫn là người nộp biên bản hoàn thành.
    async finishSupportPart(technicianId, rawId, input) {
      const data = parseOrThrow(finishPartSchema, input, 'Ghi chú hoàn thành không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (!isSupport(job)) throw new AppError(409, 'NOT_SUPPORT_TECHNICIAN', 'Chỉ thợ phụ mới báo xong phần việc; thợ chính nộp biên bản hoàn thành.');
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in trước khi báo xong phần việc của mình.');
        await repo.updateAssignment(job.assignment_id, {
          assignment_status: 'ENDED', completed_at: new Date(), completion_note: sanitizeOrNull(data.note) ?? null,
        });
        await refreshLocationAtSite(repo, technicianId, job);
        const lead = await repo.findLeadOfVisit(job.visit_id);
        if (lead) await notifier(client).users([lead.technician_id], workNotices.supportPartDone(job.visit.request.request_code), job.visit.request_id);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'technician_assignment', { action: 'finish_support_part', assignmentId: Number(rawId) });
      return result;
    },

    // App WF4 (rejectWarrantyAsOutOfWarranty): đơn bảo hành hỏng do ngoại lực/người dùng -> chuyển sửa có phí.
    // Đơn chuyển OUT_OF_WARRANTY; thợ gửi báo giá như đơn thường (submitQuotation) -> khách duyệt -> tính tiền.
    async markOutOfWarranty(technicianId, rawId, input) {
      const data = parseOrThrow(outOfWarrantySchema, input, 'Lý do ngoài bảo hành không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        const req = job.visit.request;
        if (req.request_type !== 'WARRANTY')
          throw new AppError(409, 'NOT_WARRANTY_REQUEST', 'Chỉ đơn bảo hành mới được chuyển sang ngoài bảo hành.');
        if (req.out_of_warranty_at)
          throw new AppError(409, 'ALREADY_OUT_OF_WARRANTY', 'Đơn này đã được chuyển sang ngoài bảo hành.');
        if (job.visit.visit_status !== 'IN_PROGRESS' || req.request_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in và kiểm tra thiết bị trước khi chuyển sang ngoài bảo hành.');
        const reason = sanitizeOrNull(data.reason);
        await repo.updateRequest(job.visit.request_id, { out_of_warranty_at: new Date(), out_of_warranty_reason: reason });
        await repo.changeRequestStatus({
          requestId: job.visit.request_id, from: req.request_status, to: 'OUT_OF_WARRANTY',
          changedBy: technicianId, reason: `Ngoài phạm vi bảo hành: ${reason}`,
        });
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'OUT_OF_WARRANTY', icon: '⚠️', title: `Thiết bị ngoài phạm vi bảo hành · ${req.request_code}`,
          body: `${reason} Kỹ thuật viên sẽ lập báo giá sửa chữa có phí để bạn duyệt.`,
        });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'service_request', { action: 'out_of_warranty', assignmentId: Number(rawId) });
      return result;
    },

    // App WF2 (requestFollowUp): chưa sửa xong (chờ linh kiện...) -> ghi lý do hẹn tái khám, báo khách; đơn giữ nguyên.
    // Văn phòng xếp lượt tái khám sau qua POST /office/requests/:id/follow-up-visit (module follow-up-visits).
    async requestFollowUp(technicianId, rawId, input) {
      const data = parseOrThrow(followUpSchema, input, 'Lý do hẹn sửa tiếp không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Bạn hãy check-in trước khi hẹn lượt sửa tiếp.');
        const reason = sanitizeOrNull(data.reason);
        await repo.updateVisit(job.visit_id, { follow_up_reason: reason, remaining_work: sanitizeOrNull(data.remaining_work) });
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'FOLLOW_UP_REQUESTED', icon: '📅', title: `Hẹn lịch tái khám đơn ${job.visit.request.request_code}`,
          body: `Kỹ thuật viên ghi nhận: "${reason}". Quản lý đang xếp lịch hẹn tiếp theo cho bạn.`,
        });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)), follow_up_reason: reason };
      });
      log.operation('UPDATE', 'repair_visit', { action: 'follow_up', assignmentId: Number(rawId) });
      return result;
    },

    // POST /technician/jobs/:id/extension — đang sửa mà không kịp giờ: đề nghị gia hạn, chờ văn phòng duyệt.
    // Mỗi lượt đến chỉ có 1 đề nghị PENDING; gửi lại sau khi đã quyết thì xóa kết quả duyệt cũ.
    async requestExtension(technicianId, rawId, input) {
      const data = parseOrThrow(extensionRequestSchema, input, 'Yêu cầu gia hạn không hợp lệ.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId, { lead: true });
        const { visit } = job;
        if (visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Chỉ xin gia hạn được khi việc đang thực hiện.');
        if (visit.extension_status === 'PENDING')
          throw new AppError(409, 'EXTENSION_ALREADY_PENDING', 'Đã có yêu cầu gia hạn đang chờ duyệt.');
        const reason = sanitizeOrNull(data.reason);
        if (!reason) throw new AppError(400, 'VALIDATION_ERROR', 'Yêu cầu gia hạn không hợp lệ.', [{ field: 'reason', message: 'Lý do không được để trống.' }]);
        const now = new Date();
        const proposedEnd = data.proposed_end ? new Date(data.proposed_end) : null;
        const notBefore = [now, visit.scheduled_start, visit.scheduled_end].filter(Boolean).map((d) => new Date(d).getTime());
        if (proposedEnd && proposedEnd.getTime() <= Math.max(...notBefore)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Yêu cầu gia hạn không hợp lệ.',
            [{ field: 'proposed_end', message: 'Giờ kết thúc đề xuất phải sau thời điểm hiện tại và sau giờ kết thúc đang hẹn.' }]);
        }
        await repo.updateVisit(job.visit_id, {
          extension_status: 'PENDING', extension_requested_by: technicianId, extension_requested_at: now,
          proposed_end: proposedEnd, extension_reason: reason,
          extension_decided_by: null, extension_decided_at: null, extension_decision_notes: null,
        });
        realtime.toOffice('request:updated', { request_id: toId(visit.request_id), type: 'EXTENSION_REQUESTED' }, client);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'repair_visit', { action: 'extension_requested', assignmentId: Number(rawId) });
      return result;
    },
  };
}
