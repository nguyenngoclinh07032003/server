// randomInt: sinh số ngẫu nhiên an toàn (thư viện crypto), dùng tạo mã báo giá không đoán được / không trùng.
import { randomInt } from 'node:crypto';
// logger: ghi log có cấu trúc (JSON) để theo dõi thao tác của thợ.
import { logger } from '../../shared/utils/logger.js';
// AppError: lỗi nghiệp vụ kèm mã HTTP + mã lỗi (vd. 409 JOB_NOT_ACTIVE) để app hiện đúng thông báo.
import { AppError } from '../../shared/utils/app-error.js';
// withTransaction: chạy nhiều lệnh DB như một khối — làm hết hoặc không làm gì (lỗi giữa chừng thì hoàn tác).
import { withTransaction } from '../../db/transaction.js';
// sanitizeRichText: làm sạch chữ người dùng nhập (bỏ <script>...) để chống tấn công XSS.
import { sanitizeRichText } from '../../shared/utils/security.js';
// Tầng repository: nơi duy nhất chứa truy vấn DB của việc thợ (service không viết SQL).
import { createTechnicianJobsRepository } from './technician-jobs.repository.js';
// Mapper: chọn trường trả về app thợ; maskPhone / areaOnlyAddress che SĐT và địa chỉ khách.
import { toTechnicianJob, maskPhone, areaOnlyAddress } from './technician-jobs.mapper.js';
// Các luật kiểm tra dữ liệu (zod) cho từng API của thợ.
import {
  // Mã phân công trên URL, query danh sách việc.
  assignmentIdSchema,
  jobListQuerySchema,
  // Ghi / sửa chẩn đoán.
  diagnosisSchema,
  diagnosisParamsSchema,
  updateDiagnosisSchema,
  // Nộp biên bản hoàn thành, ghi vật tư, gửi báo giá, cập nhật GPS.
  completeVisitSchema,
  materialUsageSchema,
  submitQuotationSchema,
  locationUpdateSchema,
  // Bỏ qua đơn, trả việc, check-in.
  reasonSchema,
  releaseSchema,
  arriveSchema,
  // Tiến độ: thêm, mã trên URL, sửa ghi chú.
  progressSchema,
  progressParamsSchema,
  updateProgressSchema,
  // Phân trang đánh giá, khu vực làm việc, bật / tắt nhận việc.
  reviewListQuerySchema,
  workAreaSchema,
  availabilitySchema,
  // Mã trên URL của vật tư / dòng báo giá, ảnh biên lai, sửa số lượng vật tư.
  materialUsageParamsSchema,
  quotationItemParamsSchema,
  receiptSchema,
  materialQuantitySchema,
  // Ngoài bảo hành, hẹn tái khám, xin gia hạn.
  outOfWarrantySchema,
  followUpSchema,
  extensionRequestSchema,
  // Các bước thực hiện: mã trên URL và dữ liệu cập nhật bước.
  procedureStepParamsSchema,
  procedureStepUpdateSchema,
} from './technician-jobs.validator.js';
// Ngưỡng hành trình, hàm tính mức trễ / mức trả việc và mẫu voucher bồi thường / xin lỗi tương ứng.
import { TECH_POLICY, assessLateness, assessRelease, LATE_VOUCHER_PREFIX, RELEASE_VOUCHER_PREFIX } from './technician-jobs.policy.js';
// generateWalletCode: sinh mã voucher chưa tồn tại để phát vào ví khách.
import { generateWalletCode } from '../../shared/utils/voucher-code.js';
// toGeoPoint: đổi tọa độ DB thành số; distanceMeters: tính khoảng cách (mét) giữa 2 điểm GPS.
import { toGeoPoint, distanceMeters } from '../../shared/utils/geo.js';

// env: cấu hình đọc từ file .env (vd. CHECKIN_RADIUS_M = bán kính check-in, mặc định 200 m).
import { env } from '../../config/env.js';
// realtimeHub: phát sự kiện realtime (socket) cho app / web sau khi transaction lưu xong.
import { realtimeHub } from '../../shared/realtime/realtime-hub.js';
// defaultDispatch: tự gán thợ khác khi thợ trả việc; techAssignedNotice: mẫu thông báo "đã có thợ nhận đơn".
import { defaultDispatch, techAssignedNotice } from '../dispatch/dispatch.service.js';
// toId: đổi id sang số nếu an toàn, không thì giữ chuỗi.
import { toId } from '../../shared/utils/format.js';
// notifier: ghi thông báo trong app cho khách / thợ (cùng transaction với nghiệp vụ).
import { notifier as defaultNotifier } from '../notifications/notifications.notifier.js';
// Nghiệp vụ hóa đơn / thanh toán (tính tiền còn thiếu, ghi tiền mặt thợ thu).
import { createBillingOps } from '../billing/billing.service.js';
// Repository của hóa đơn, truyền vào createBillingOps.
import { createBillingRepository } from '../billing/billing.repository.js';
// Hàm kiểm tra dữ liệu dùng chung: sai thì ném lỗi 400 VALIDATION_ERROR kèm danh sách ô lỗi.
import { parseOrThrow as sharedParse } from '../../shared/utils/validation.js';

// Nghiệp vụ hóa đơn dùng trong transaction của thợ (hoàn thành đơn, thu tiền mặt).
const defaultBilling = (client) => createBillingOps(createBillingRepository(client));

// Khoảng cách tối thiểu giữa 2 lần thợ nhắc khách duyệt báo giá: 10 phút (tính bằng mili-giây), chống spam khách.
const REMIND_INTERVAL_MS = 10 * 60 * 1000;
// log: logger riêng của module này, mỗi dòng log có nhãn 'TechnicianJobs' để dễ lọc.
const log = logger.child('TechnicianJobs');

// parseOrThrow: kiểm tra input theo schema; input rỗng (undefined) coi như {}; lỗi không rõ ô thì gắn ô 'body'.
const parseOrThrow = (schema, input, message) => sharedParse(schema, input ?? {}, message, 'body');

// clean: làm sạch chuỗi người dùng nhập trước khi lưu; chuỗi rỗng / không có thì lưu null.
const clean = (v) => (v ? sanitizeRichText(v) : null);

// Bản chẩn đoán mới nhất (diagnosis_id lớn nhất) của lượt đến có phải của chính thợ này và trùng hệt nội dung
// sắp ghi không. Giá trị so sánh đã qua clean() như lúc lưu nên khớp với dữ liệu trong DB.
export function isSameAsLatestDiagnosis(diagnoses, technicianId, { symptoms, findings, recommendation }) {
  // latest: duyệt hết danh sách, giữ bản có diagnosis_id lớn nhất (BigInt để so đúng cả id rất lớn).
  const latest = (diagnoses || []).reduce(
    (best, d) => (!best || BigInt(d.diagnosis_id) > BigInt(best.diagnosis_id) ? d : best),
    null,
  );
  // Chưa có chẩn đoán, hoặc bản mới nhất không phải do chính thợ này ghi -> không coi là trùng.
  if (!latest || latest.recorded_by == null || String(latest.recorded_by) !== String(technicianId)) return false;
  // same: so 2 giá trị, coi chuỗi rỗng / undefined như null để so cho công bằng.
  const same = (a, b) => (a || null) === (b || null);
  // Trùng khi cả 3 ô (triệu chứng, nguyên nhân, đề xuất) đều giống hệt.
  return same(latest.symptoms, symptoms)
    && same(latest.findings, findings)
    && same(latest.repair_recommendation, recommendation);
}
// So tên dịch vụ: bỏ khoảng trắng thừa, không phân biệt hoa thường.
const normalizeName = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

// Bộ lọc chuyên môn (đặc tả điều phối: "Chuyên môn — O.category ∈ t.skills"):
// đơn hợp với thợ khi MỌI dịch vụ trong đơn thuộc danh mục thợ có chuyên môn.
// Thợ chưa được gán chuyên môn nào (skills rỗng) -> không lọc, giữ hành vi cũ.
// Trả về hàm lọc nhận danh sách đơn (mỗi đơn là mảng service_id); chỉ 2 truy vấn cho cả danh sách.
async function specialtyFilter(repo, technicianId) {
  // Repository giả trong test không có hàm này -> không lọc.
  if (typeof repo.technicianCategoryIds !== 'function') return null;
  // skills: tập các danh mục dịch vụ thợ có chuyên môn (Set để tra cứu nhanh).
  const skills = new Set(await repo.technicianCategoryIds(technicianId));
  // Thợ chưa được gán chuyên môn -> nhận mọi loại đơn, không lọc.
  if (!skills.size) return null;
  // Trả về hàm lọc: nhận mảng các đơn (mỗi đơn là mảng service_id), trả mảng true / false tương ứng.
  return async (serviceIdLists) => {
    // all: gom mọi service_id của tất cả đơn, bỏ trùng, để chỉ tra DB 1 lần.
    const all = [...new Set(serviceIdLists.flat().map(String))];
    // categories: bảng tra service_id -> danh mục của dịch vụ.
    const categories = await repo.serviceCategoryMap(all);
    // Đơn hợp lệ khi có ít nhất 1 dịch vụ và MỌI dịch vụ thuộc danh mục thợ có chuyên môn.
    return serviceIdLists.map((ids) => ids.length > 0 && ids.every((id) => skills.has(categories.get(String(id)))));
  };
}
// Số đơn tối đa hiện trong "chợ việc" của app thợ (tránh trả danh sách quá dài).
const OPEN_REQUEST_LIMIT = 50;

// Phát 1 mã voucher (mẫu code_prefix) vào ví khách của đơn. Mỗi đơn mỗi mẫu tối đa 1 lần.
// Mẫu không có / đã tắt -> bỏ qua (không chặn nghiệp vụ chính). Trả về { code, template } hoặc null.
async function issueRequestVoucher(repo, requestId, codePrefix, now = new Date()) {
  // Không có mẫu cần phát (vd. trễ nhẹ) hoặc repository giả không hỗ trợ -> không phát.
  if (!codePrefix || typeof repo.findActiveVoucherTemplate !== 'function') return null;
  // template: mẫu voucher đang bật có tiền tố này (vd. TRE20).
  const template = await repo.findActiveVoucherTemplate(codePrefix);
  // Mẫu không tồn tại hoặc đã tắt -> bỏ qua.
  if (!template) return null;
  // Đơn này đã được phát mẫu này rồi -> không phát lần 2.
  if (await repo.hasIssuedVoucher(requestId, template.voucher_id)) return null;
  // customerId: khách sở hữu đơn (voucher vào ví của khách này).
  const customerId = await repo.customerIdOfRequest(requestId);
  // Không tìm thấy khách -> bỏ qua.
  if (!customerId) return null;
  // code: mã voucher mới = tiền tố + ký tự ngẫu nhiên, kiểm tra chưa ai dùng (thử tối đa 5 lần).
  const code = await generateWalletCode(template.code_prefix, (c) => repo.walletCodeExists(c));
  // Không sinh được mã không trùng -> bỏ qua, không chặn nghiệp vụ chính.
  if (!code) return null;
  // Ghi voucher vào ví khách (bảng customer_voucher).
  await repo.insertWalletVoucher({
    // Chủ ví và mẫu voucher gốc.
    customer_id: customerId,
    voucher_id: template.voucher_id,
    // Mã khách nhập khi đặt đơn sau, trạng thái AVAILABLE = dùng được ngay.
    voucher_code: code,
    voucher_status: 'AVAILABLE',
    // Đơn gây ra việc phát voucher (để biết đơn này đã được phát chưa).
    source_request_id: requestId,
    // Hạn dùng = hôm nay + số ngày hiệu lực của mẫu; mẫu không có số ngày thì không hết hạn (null).
    expires_at: template.valid_days ? new Date(now.getTime() + Number(template.valid_days) * 86400000) : null,
  });
  // Trả mã + mẫu để nơi gọi soạn thông báo cho khách.
  return { code, template };
}

// Nhãn dòng tiến độ khi thợ đổi trạng thái một bước thực hiện.
const STEP_STATUS_LABEL = Object.freeze({ DONE: 'Hoàn thành', SKIPPED: 'Bỏ qua', PENDING: 'Làm lại' });

// Kiểm tra dữ liệu thợ gửi cho một bước và trả số đo sau khi gộp với số đã ghi:
// bước bắt buộc không được bỏ qua; item / key đo phải thuộc bước; DONE thì đủ mọi số đo của bước.
function mergeStepMeasurements(step, data) {
  // Bước bắt buộc mà thợ chọn "bỏ qua" -> chặn 409.
  if (data.status === 'SKIPPED' && step.is_required)
    throw new AppError(409, 'STEP_REQUIRED', 'Required steps cannot be skipped.');
  // items: danh sách mục con được định nghĩa sẵn của bước.
  const items = step.items || [];
  // Thợ tick một mục không có trong bước -> dữ liệu sai, báo lỗi 400.
  if ((data.checked_items || []).some((i) => !items.includes(i))) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid procedure step data.',
      [{ field: 'checked_items', message: 'Checklist items must match the items of this step.' }]);
  }
  // keys: tên các chỉ số đo mà bước yêu cầu (vd. dien_ap).
  const keys = (step.measures || []).map((m) => m.key);
  // unknownKey: chỉ số đo đầu tiên thợ gửi mà bước không có.
  const unknownKey = Object.keys(data.measurements || {}).find((k) => !keys.includes(k));
  // Có chỉ số lạ -> báo lỗi 400, chỉ rõ chỉ số nào sai.
  if (unknownKey !== undefined) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid procedure step data.',
      [{ field: `measurements.${unknownKey}`, message: 'This step does not record that measurement.' }]);
  }
  // measurements: gộp số đo đã ghi trước với số đo mới gửi (số mới ghi đè số cũ cùng tên).
  const measurements = { ...(step.measurements || {}), ...(data.measurements || {}) };
  // missing: khi đánh dấu DONE, liệt kê các chỉ số bắt buộc còn thiếu giá trị.
  const missing = data.status === 'DONE' ? keys.filter((k) => measurements[k] === undefined) : [];
  // Còn thiếu số đo -> chưa cho xong bước, báo từng chỉ số thiếu.
  if (missing.length) {
    throw new AppError(400, 'MEASUREMENTS_REQUIRED', 'Record all measurements of this step before marking it done.',
      missing.map((k) => ({ field: `measurements.${k}`, message: 'Measurement is required.' })));
  }
  // Trả số đo đã gộp để lưu vào bước.
  return measurements;
}

// Nghiệp vụ hiện trường của Thợ: xem việc, bắt đầu, chẩn đoán, lập báo giá, ghi vật tư, cập nhật GPS, báo hoàn thành.
// Các tham số là "đồ nghề" truyền vào (mặc định dùng bản thật); test truyền bản giả để chạy không cần DB thật.
export function createTechnicianJobsService({
  // transaction: hàm mở transaction (làm hết hoặc không làm gì).
  transaction = withTransaction,
  // repository: hàm tạo repository; truyền client (transaction) vào để mọi truy vấn chạy chung một transaction.
  repository = createTechnicianJobsRepository,
  // notifier: gửi thông báo trong app cho khách.
  notifier = defaultNotifier,
  // billing: nghiệp vụ tiền (ghi tiền mặt, tính còn thiếu bao nhiêu).
  billing = defaultBilling,
  // checkInRadiusM: bán kính check-in (mét) lấy từ .env; 0 = tắt kiểm tra.
  checkInRadiusM = env.CHECKIN_RADIUS_M,
  // realtime: phát sự kiện socket (vị trí thợ, cập nhật đơn).
  realtime = realtimeHub,
  // Tự gán thợ khác khi thợ trả việc (module dispatch).
  dispatch = defaultDispatch,
} = {}) {
  // Khóa phân công và chặn IDOR: thợ chỉ thao tác trên việc ACTIVE của chính mình.
  async function lockOwnActiveJob(repo, technicianId, rawId) {
    // id: mã phân công trên URL sau khi kiểm tra là số nguyên dương (sai -> 400).
    const { id } = parseOrThrow(assignmentIdSchema, { id: rawId }, 'Invalid assignment ID.');
    // Khóa dòng ĐƠN trước (FOR UPDATE = khóa để người khác phải chờ), cùng thứ tự với phía khách -> tránh kẹt khóa chéo (deadlock).
    if (typeof repo.lockRequestOfAssignment === 'function') await repo.lockRequestOfAssignment(id);
    // job: đọc phân công kèm lượt đến + đơn, đồng thời khóa dòng phân công tới hết transaction.
    const job = await repo.findJob(id, { forUpdate: true });
    // Không có phân công này -> 404.
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.');
    // Việc không giao cho thợ đang gọi -> 403 (chặn thợ đổi id trên URL để sửa việc của người khác).
    if (String(job.technician_id) !== String(technicianId))
      throw new AppError(403, 'FORBIDDEN', 'This job is not assigned to you.');
    // Việc đã kết thúc / đã trả -> không cho thao tác nữa (409).
    if (job.assignment_status !== 'ACTIVE')
      throw new AppError(409, 'JOB_NOT_ACTIVE', 'The job has ended or been cancelled.');
    // Trả việc đã khóa để hàm gọi xử lý tiếp.
    return job;
  }

  // Trước khi xuất phát / check-in: báo giá trước khi đi phải được khách chốt. Đang chờ duyệt (SENT) hoặc khách yêu cầu
  // báo giá lại (INITIAL REVISION_REQUESTED) -> chặn; nếu không, đơn bị tính theo giá đã đặt, bỏ qua yêu cầu của khách.
  function assertQuotationSettled(job) {
    // quotes: các báo giá của đơn (chưa có thì mảng rỗng).
    const quotes = job.visit.request.quotations || [];
    // Có báo giá đang chờ khách duyệt -> chưa được đi / bắt đầu.
    if (quotes.some((q) => q.quotation_status === 'SENT'))
      throw new AppError(409, 'QUOTATION_PENDING', 'The customer has not approved the quotation yet.');
    // Khách yêu cầu báo giá lại báo giá ban đầu -> thợ phải gửi báo giá mới trước.
    if (quotes.some((q) => q.quotation_type === 'INITIAL' && q.quotation_status === 'REVISION_REQUESTED'))
      throw new AppError(409, 'QUOTATION_REVISION_PENDING', 'The customer asked for a revised quotation. Send the new quotation first.');
  }

  // visit SCHEDULED -> IN_PROGRESS, ghi started_at, đơn ASSIGNED/READY_FOR_REPAIR -> IN_PROGRESS.
  async function startVisit(repo, job, technicianId) {
    // Lượt đến phải đang "chờ bắt đầu" (SCHEDULED), không thì 409.
    if (job.visit.visit_status !== 'SCHEDULED')
      throw new AppError(409, 'INVALID_VISIT_STATE', 'The visit is not waiting to start.');
    // Báo giá trước khi đi phải được khách chốt xong.
    assertQuotationSettled(job);
    // Chuyển lượt đến sang "đang làm".
    await repo.updateVisit(job.visit_id, { visit_status: 'IN_PROGRESS' });
    // Ghi giờ bắt đầu lần đầu (đã có thì giữ giờ cũ).
    if (!job.started_at) await repo.updateAssignment(job.assignment_id, { started_at: new Date() });
    // reqStatus: trạng thái hiện tại của đơn.
    const reqStatus = job.visit.request.request_status;
    // Đơn đang "đã phân công" hoặc "sẵn sàng sửa" -> chuyển "đang thực hiện" và ghi lịch sử trạng thái.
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
    // destination: tọa độ nhà khách lưu trong đơn (thiếu thì null).
    const destination = toGeoPoint(request.service_latitude, request.service_longitude);
    // Tắt kiểm tra (bán kính 0) hoặc đơn chưa có tọa độ -> không chặn.
    if (!checkInRadiusM || !destination) return null;
    // distanceM: khoảng cách đường chim bay từ thợ tới nhà khách, làm tròn tới mét.
    const distanceM = Math.round(distanceMeters(destination, position));
    // tolerance: sai số GPS được trừ, tối đa 100 m để không lách bằng cách gửi sai số thật lớn.
    const tolerance = Math.min(position.location_accuracy, TECH_POLICY.checkInAccuracyCapM);
    // Đã trừ sai số mà vẫn xa hơn bán kính -> chặn check-in, báo thợ đang cách bao nhiêu mét.
    if (distanceM - tolerance > checkInRadiusM) {
      throw new AppError(409, 'TOO_FAR_FROM_CUSTOMER',
        `You are about ${distanceM} m from the customer address. Check in within ${checkInRadiusM} m.`,
        [{ field: 'latitude', message: `Distance to the customer address: ${distanceM} m.` }]);
    }
    // Trong bán kính -> trả khoảng cách để app hiển thị.
    return distanceM;
  }

  // Đọc việc (không khóa) và chặn IDOR: chỉ thợ được giao mới xem được.
  async function findOwnJob(technicianId, rawId) {
    // id: mã phân công đã kiểm tra hợp lệ.
    const { id } = parseOrThrow(assignmentIdSchema, { id: rawId }, 'Invalid assignment ID.');
    // job: đọc việc từ DB (chỉ xem nên không cần transaction / khóa).
    const job = await repository().findJob(id);
    // Không có -> 404.
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.');
    // Không phải việc của thợ đang gọi -> 403.
    if (String(job.technician_id) !== String(technicianId))
      throw new AppError(403, 'FORBIDDEN', 'This job is not assigned to you.');
    // Trả việc (kể cả việc đã kết thúc, để xem lại lịch sử).
    return job;
  }

  // Bước bắt buộc chưa DONE của đơn (đơn không có quy trình -> rỗng, không chặn).
  function unfinishedRequiredSteps(job) {
    // Gom bước của mọi dịch vụ, lọc bước bắt buộc chưa xong, đổi thành { field, message } để app chỉ ra bước nào thiếu.
    return (job.visit.request.items || []).flatMap((it) => (it.procedure_steps || [])
      .filter((s) => s.is_required && s.step_status !== 'DONE')
      .map((s) => ({ field: `procedure.${s.step_id}`, message: `${it.service_name_snapshot} · Bước ${s.step_no}: ${s.title}` })));
  }

  // Linh kiện mua ngoài khách đã duyệt nhưng thợ chưa gắn ảnh biên lai.
  function externalPartsWithoutReceipt(job) {
    // Chỉ xét báo giá đã duyệt -> lấy dòng "mua ngoài" chưa có ảnh biên lai -> đổi thành { field, message } cho app.
    return (job.visit.request.quotations || []).filter((q) => q.quotation_status === 'APPROVED')
      .flatMap((q) => (q.items || []).filter((it) => it.is_external_purchase && !it.receipt_attachment_id))
      .map((it) => ({ field: `quotation_items.${it.quotation_item_id}`, message: it.description_snapshot }));
  }

  // Vật tư phải thuộc lần sửa của việc này và lần sửa đang diễn ra.
  async function ownUsageInProgress(repo, job, usageId) {
    // Chỉ sửa / xóa vật tư khi lượt đến đang làm (đã nộp biên bản thì khóa).
    if (job.visit.visit_status !== 'IN_PROGRESS')
      throw new AppError(409, 'INVALID_VISIT_STATE', 'Materials can only be edited while the job is in progress.');
    // usage: dòng vật tư, tìm theo cả mã dòng lẫn mã lượt đến -> không sửa được vật tư của việc khác.
    const usage = await repo.findMaterialUsage(usageId, job.visit_id);
    // Không thuộc việc này -> 404.
    if (!usage) throw new AppError(404, 'MATERIAL_USAGE_NOT_FOUND', 'Recorded material usage not found.');
    // Trả dòng vật tư hợp lệ.
    return usage;
  }

  // Khóa việc + khóa dòng tiến độ cần sửa / xóa; dòng đó phải thuộc lượt đến của việc này.
  async function lockOwnProgress(repo, technicianId, rawId, progressId) {
    // job: việc ACTIVE của chính thợ (đã khóa).
    const job = await lockOwnActiveJob(repo, technicianId, rawId);
    // Chỉ sửa ghi chú khi lượt đến đang làm.
    if (job.visit.visit_status !== 'IN_PROGRESS')
      throw new AppError(409, 'INVALID_VISIT_STATE', 'Progress notes can only be edited while the job is in progress.');
    // row: dòng tiến độ, tìm theo mã dòng + mã lượt đến (chặn sửa ghi chú của việc khác).
    const row = await repo.findProgress(progressId, job.visit_id);
    // Không thấy -> 404.
    if (!row) throw new AppError(404, 'PROGRESS_NOT_FOUND', 'Progress note not found for this job.');
    // Trả cả việc và dòng tiến độ cho hàm gọi.
    return { job, row };
  }

  // Các hàm nghiệp vụ mà routes gọi tới (mỗi hàm ứng với một API của app thợ).
  return {
    // GET /technician/jobs: danh sách việc của thợ, có lọc và phân trang.
    async listJobs(technicianId, query) {
      // f: bộ lọc đã kiểm tra (status, search, from, to, page, limit) với giá trị mặc định.
      const f = parseOrThrow(jobListQuerySchema, query, 'Invalid parameters.');
      // result: { items, total } — chỉ lấy việc của chính thợ (technicianId từ token).
      const result = await repository().listJobs({ technicianId, ...f });
      // total: tổng số việc khớp bộ lọc (đổi sang số).
      const total = Number(result.total);
      return {
        // Mỗi việc qua mapper để chỉ trả trường app cần.
        items: result.items.map(toTechnicianJob),
        // Thông tin phân trang; totalPages tối thiểu 1 kể cả khi không có việc nào.
        pagination: { page: f.page, limit: f.limit, total, totalPages: Math.ceil(total / f.limit) || 1 },
      };
    },

    // GET /technician/jobs/:id: chi tiết một việc của chính thợ.
    async getJob(technicianId, rawId) {
      // Tìm việc (có chặn IDOR) rồi đổi qua mapper.
      return { job: toTechnicianJob(await findOwnJob(technicianId, rawId)) };
    },

    // Check-in tại nhà khách: visit SCHEDULED -> IN_PROGRESS, đơn ASSIGNED -> IN_PROGRESS.
    // Nếu có báo giá đang chờ khách duyệt (SENT), thợ phải chờ khách đồng ý trước khi bắt đầu.
    async startJob(technicianId, rawId) {
      // result: kết quả của transaction (mọi lệnh bên trong thành công cùng nhau hoặc hoàn tác cùng nhau).
      const result = await transaction(async (client) => {
        // repo: repository gắn với transaction này (client) để mọi truy vấn chạy chung một khối.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa dòng (người khác thao tác cùng lúc phải chờ).
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Bắt buộc check-in qua /arrive trước (kiểm tra bán kính GPS, ghi mức trễ, phát voucher bồi thường):
        // trước đây /start bắt đầu việc thẳng, thợ ở xa / đến muộn vẫn làm được mà không bị ghi trễ.
        if (!job.arrived_at)
          throw new AppError(409, 'CHECK_IN_REQUIRED', 'Check in at the customer location before starting the job.');
        // Chuyển lượt đến + đơn sang "đang làm".
        await startVisit(repo, job, technicianId);
        // Đọc lại việc sau khi cập nhật để trả trạng thái mới nhất cho app.
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      // Ghi log thao tác (chỉ chạy tới đây khi transaction đã thành công).
      log.operation('UPDATE', 'repair_visit', { action: 'start', assignmentId: Number(rawId) });
      // Trả kết quả cho routes gửi về app.
      return result;
    },

    // ---------------- Hành trình ----------------

    // Từ chối đơn đang mở (trước khi nhận): đơn không hiện lại cho thợ này.
    async declineOpenRequest(technicianId, rawRequestId, input) {
      // requestId: mã ĐƠN trên URL (đổi tên từ id), đã kiểm tra là số nguyên dương.
      const { id: requestId } = parseOrThrow(assignmentIdSchema, { id: rawRequestId }, 'Invalid request ID.');
      // data: body đã kiểm tra, chỉ có lý do (không bắt buộc).
      const data = parseOrThrow(reasonSchema, input, 'Invalid data.');
      // repo: repository không cần transaction (chỉ 1 lệnh ghi).
      const repo = repository();
      // request: đơn cần bỏ qua (chỉ lấy mã và trạng thái).
      const request = await repo.findRequestStatus(requestId);
      // Không có đơn -> 404.
      if (!request) throw new AppError(404, 'REQUEST_NOT_FOUND', 'Request not found.');
      // Đơn không còn chờ nhận (đã có thợ / đã hủy) -> 409.
      if (request.request_status !== 'RECEIVED')
        throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'The request is no longer awaiting acceptance.');
      // Ghi vào open_request_decline để danh sách đơn mở ẩn đơn này với thợ (bỏ qua 2 lần không lỗi).
      await repo.insertDecline({ requestId, technicianId, reason: clean(data.reason) });
      // Ghi log thao tác tạo bản ghi bỏ qua đơn.
      log.operation('CREATE', 'open_request_decline', { serviceRequestId: requestId });
      // Trả mã đơn + cờ đã bỏ qua để app xóa đơn khỏi danh sách.
      return { request_id: Number(requestId), declined: true };
    },

    // Xuất phát đến nhà khách. Báo giá trước khi đi đang chờ khách duyệt thì chưa được đi.
    async startTravel(technicianId, rawId) {
      // Chạy trong transaction: ghi giờ xuất phát và thông báo cùng thành công hoặc cùng hoàn tác.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa.
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Chỉ xuất phát khi lượt đến còn "chờ bắt đầu".
        if (job.visit.visit_status !== 'SCHEDULED')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'The visit is not waiting for departure.');
        // Báo giá trước khi đi phải được khách chốt.
        assertQuotationSettled(job);
        // Chưa từng bấm xuất phát -> ghi giờ và báo khách (bấm lại lần 2 thì không báo trùng).
        if (!job.travel_started_at) {
          // Ghi giờ xuất phát; app dựa vào đây để hiện "Đang đến".
          await repo.updateAssignment(job.assignment_id, { travel_started_at: new Date() });
          // Báo khách "thợ đang đến" kèm mã đơn.
          await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'TECH_ON_THE_WAY', icon: '🛵', title: `Thợ đang đến · ${job.visit.request.request_code}`,
            body: 'Thợ đã xuất phát đến địa chỉ của bạn. Mở đơn để xem vị trí thợ.',
          });
        }
        // Trả việc mới nhất cho app.
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      // Ghi log thao tác xuất phát.
      log.operation('UPDATE', 'repair_visit', { action: 'start_travel', assignmentId: Number(rawId) });
      return result;
    },

    // Đến nơi: lưu tọa độ check-in, ghi mức trễ giờ vào đơn, rồi bắt đầu công việc như /start.
    async arrive(technicianId, rawId, input) {
      // data: tọa độ check-in đã kiểm tra (vĩ độ, kinh độ, sai số GPS).
      const data = parseOrThrow(arriveSchema, input, 'Invalid check-in coordinates.');
      // Mọi bước check-in (lưu tọa độ, ghi trễ, phát voucher, bắt đầu việc) chạy chung một transaction.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa.
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Phải bấm "Xuất phát" trước rồi mới check-in được.
        if (!job.travel_started_at)
          throw new AppError(409, 'TRAVEL_NOT_STARTED', 'Tap "On the way" before checking in.');
        // Đã check-in rồi thì không check-in lại (tránh ghi trễ / phát voucher 2 lần).
        if (job.arrived_at) throw new AppError(409, 'ALREADY_ARRIVED', 'Already checked in at the customer location.');
        // distanceM: khoảng cách tới nhà khách; quá bán kính thì hàm này ném lỗi TOO_FAR_FROM_CUSTOMER.
        const distanceM = checkInDistance(job.visit.request, data);
        // now: một mốc giờ dùng chung cho cả lần check-in (ghi giờ, tính trễ, hạn voucher).
        const now = new Date();
        // Lưu giờ check-in và tọa độ GPS lúc check-in vào phân công (làm bằng chứng thợ đã đến).
        await repo.updateAssignment(job.assignment_id, {
          arrived_at: now,
          check_in_latitude: data.latitude,
          check_in_longitude: data.longitude,
          check_in_accuracy: data.location_accuracy,
        });
        // Cập nhật luôn vị trí hiện tại của thợ (bảng user_location_state) và bật chia sẻ vị trí.
        await repo.upsertTechnicianLocation({
          technicianId, latitude: data.latitude, longitude: data.longitude, accuracy: data.location_accuracy, sharingEnabled: true,
        });

        // late: số phút trễ và mức trễ; ưu tiên khung giờ của lượt đến, không có thì dùng giờ khách mong muốn.
        const late = assessLateness({
          scheduledStart: job.visit.scheduled_start || job.visit.request.preferred_time,
          scheduledEnd: job.visit.scheduled_end || job.visit.request.preferred_time_end,
          acceptedAt: job.assigned_at,
        }, now);
        // Có trễ (khác 'ok') -> ghi số phút và mức trễ vào đơn.
        if (late.tier !== 'ok') {
          // Chỉ ghi mức trễ; % bồi thường tiền cho khách do nhóm tự viết (AIAS Mức 1).
          await repo.updateRequest(job.visit.request_id, { late_minutes: late.minutesLate, late_tier: late.tier });
        }
        // Trễ vừa / nặng: phát voucher bồi thường vào ví khách và chụp mức bồi thường của mẫu vào đơn.
        const compensation = await issueRequestVoucher(repo, job.visit.request_id, LATE_VOUCHER_PREFIX[late.tier], now);
        // Đã phát voucher -> lưu % và mức giảm tối đa vào đơn, rồi báo khách mã voucher.
        if (compensation) {
          // Chụp mức bồi thường của mẫu voucher vào đơn (mẫu đổi sau này không ảnh hưởng đơn cũ).
          await repo.updateRequest(job.visit.request_id, {
            late_compensation_percent: compensation.template.discount_percent ?? 0,
            late_compensation_max: compensation.template.max_discount_amount ?? null,
          });
          // Thông báo cho khách: thợ đến muộn bao nhiêu phút và mã voucher đã vào ví.
          await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'LATE_COMPENSATION', icon: '🎁', title: `Voucher bồi thường · ${job.visit.request.request_code}`,
            body: `Thợ đến muộn ${late.minutesLate} phút. Mã ${compensation.code} (${compensation.template.label}) đã vào ví voucher của bạn.`,
          });
        }
        // Lượt đến còn "chờ bắt đầu" -> bắt đầu luôn (giống /start): lượt đến và đơn chuyển "đang làm".
        if (job.visit.visit_status === 'SCHEDULED') await startVisit(repo, { ...job, started_at: job.started_at }, technicianId);
        // Báo khách thợ đã đến; nếu trễ thì tiêu đề ghi rõ số phút trễ.
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'TECH_ARRIVED', icon: late.tier === 'ok' ? '🔍' : '⏰',
          title: late.tier === 'ok' ? `Thợ đã đến · ${job.visit.request.request_code}` : `Thợ đến muộn ${late.minutesLate} phút · ${job.visit.request.request_code}`,
          body: 'Thợ đã check-in tại địa chỉ của bạn và bắt đầu kiểm tra thiết bị.',
        });
        return {
          // Việc mới nhất sau check-in.
          job: toTechnicianJob(await repo.findJob(job.assignment_id)),
          // Kết quả tính trễ để app hiện cho thợ: số phút, mức, có phát voucher bồi thường không.
          lateness: { minutes_late: late.minutesLate, tier: late.tier, compensation_voucher_issued: Boolean(compensation) },
          // Khoảng cách tới nhà khách lúc check-in; null = không kiểm tra (đơn chưa có tọa độ / tắt kiểm tra).
          check_in_distance_m: distanceM,
        };
      });
      // Ghi log thao tác check-in.
      log.operation('UPDATE', 'repair_visit', { action: 'arrive', assignmentId: Number(rawId) });
      return result;
    },

    // Trả việc sau khi đã nhận: kết thúc phân công (ghi mức + lý do vào end_reason), mở lại đơn cho thợ khác.
    async releaseJob(technicianId, rawId, input) {
      // reason: lý do trả việc lấy từ body đã kiểm tra (bắt buộc, ít nhất 3 ký tự).
      const { reason } = parseOrThrow(releaseSchema, input, 'Invalid job release data.');
      // Trả việc gồm nhiều bước (đóng phân công, đổi trạng thái đơn, phát voucher, gán thợ mới) -> một transaction.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa.
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Đã nộp biên bản hoàn thành thì không trả việc được nữa.
        if (job.visit.visit_status === 'WORK_COMPLETED')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'The job is already completed and cannot be released.');
        // now: mốc giờ trả việc, dùng chung cho các bước bên dưới.
        const now = new Date();
        // assess: phân loại mức trả việc (ONWAY / NEAR / EARLY / FREE) theo lúc nhận, giờ hẹn, đã xuất phát chưa.
        const assess = assessRelease({
          assignedAt: job.assigned_at,
          scheduledStart: job.visit.scheduled_start || job.visit.request.preferred_time,
          onTheWay: Boolean(job.travel_started_at) || job.visit.visit_status === 'IN_PROGRESS',
        }, now);
        // cleanReason: lý do đã làm sạch (chống XSS) trước khi lưu và đưa vào thông báo.
        const cleanReason = clean(reason);
        // Báo khách trước khi đóng phân công (sau đó đơn mở lại cho thợ khác).
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'TECH_RELEASED', icon: '↩️', title: `Đổi thợ · ${job.visit.request.request_code}`,
          body: 'Thợ không thể tiếp tục đơn của bạn. Hệ thống đang tìm thợ khác.',
        });
        // Đóng phân công: CANCELLED, ghi giờ kết thúc và lý do dạng "<mức>: <lý do>".
        await repo.updateAssignment(job.assignment_id, {
          assignment_status: 'CANCELLED', ended_at: now, end_reason: `${assess.label}: ${cleanReason}`,
        });
        // Lượt đến đang làm dở -> trả về "chờ bắt đầu" để thợ mới bắt đầu lại.
        if (job.visit.visit_status === 'IN_PROGRESS') await repo.updateVisit(job.visit_id, { visit_status: 'SCHEDULED' });
        // reqStatus: trạng thái đơn hiện tại.
        const reqStatus = job.visit.request.request_status;
        // Đơn chưa ở RECEIVED -> đưa về RECEIVED (chờ tiếp nhận) và ghi lịch sử kèm lý do.
        if (reqStatus !== 'RECEIVED') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id, from: reqStatus, to: 'RECEIVED',
            changedBy: technicianId, reason: `Thợ trả việc: ${cleanReason}`,
          });
        }
        // Từ chối các báo giá đang dở của thợ cũ để thợ mới không bị kẹt "báo giá đang chờ".
        await repo.rejectPendingQuotations(job.visit.request_id, `Thợ trả việc: ${cleanReason}`);
        // Sau khi lưu xong, cho thợ rời "phòng" realtime của đơn (không nhận cập nhật đơn này nữa).
        realtime.leaveRequest(technicianId, job.visit.request_id, client);
        // Ghi thợ vào danh sách đã từ chối đơn -> không tự nhận lại, hệ thống không gán lại cho thợ này.
        await repo.insertDecline({ requestId: job.visit.request_id, technicianId, reason: cleanReason });
        // Trả việc khi đã đi / sát giờ hẹn: phát voucher xin lỗi cho khách như app.
        const apology = await issueRequestVoucher(repo, job.visit.request_id, RELEASE_VOUCHER_PREFIX[assess.severity], now);
        // Có phát voucher xin lỗi -> báo khách mã voucher.
        if (apology) {
          await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'APOLOGY_VOUCHER', icon: '🎁', title: `Voucher xin lỗi · ${job.visit.request.request_code}`,
            body: `Mã ${apology.code} (${apology.template.label}) đã vào ví voucher của bạn.`,
          });
        }
        // Đơn về RECEIVED -> hệ thống tự gán thợ khác (bỏ qua thợ vừa trả nhờ open_request_decline); không ai -> mở cho thợ tự nhận.
        const redispatch = await dispatch(client).autoAssign(job.visit.request_id, { actorId: technicianId });
        // Trả kết quả cho app: mức trả việc, nhãn, có phát voucher xin lỗi không, đã gán được thợ mới chưa.
        return { release: { severity: assess.severity, label: assess.label, apology_voucher_issued: Boolean(apology), reassigned: redispatch.assigned } };
      });
      // Ghi log thao tác trả việc kèm mức trả việc.
      log.operation('UPDATE', 'technician_assignment', { action: 'release', assignmentId: Number(rawId), severity: result.release.severity });
      return result;
    },

    // GET /technician/profile: khu vực, bật / tắt nhận việc và chuyên môn của chính thợ.
    // Chưa gán chuyên môn = nhận mọi loại đơn (accepts_all_categories).
    async getWorkArea(technicianId) {
      // repo: repository chỉ đọc, không cần transaction.
      const repo = repository();
      // Chạy song song 2 truy vấn: hồ sơ (khu vực, bật / tắt nhận việc) và danh sách chuyên môn.
      const [row, specialties] = await Promise.all([repo.findWorkArea(technicianId), repo.listOwnSpecialties(technicianId)]);
      return {
        // Khu vực làm việc (chưa nhập thì null).
        work_area: row?.work_area ?? null,
        // Đang nhận việc không; chưa có dữ liệu thì mặc định là có (true).
        is_accepting_jobs: row?.is_accepting_jobs ?? true,
        // Chuyên môn: mã danh mục, tên danh mục, danh mục còn hoạt động không.
        specialties: specialties.map((s) => ({
          category_id: toId(s.category_id), category_name: s.category.category_name, is_active: Boolean(s.category.is_active),
        })),
        // Không có chuyên môn nào = nhận mọi loại đơn.
        accepts_all_categories: specialties.length === 0,
      };
    },

    // Thợ bật / tắt nhận việc: tắt thì không được tự gán, không nhận thông báo việc mới, không tự nhận đơn.
    async updateAvailability(technicianId, input) {
      // value: true = bật nhận việc, false = tắt (đổi tên từ is_accepting_jobs cho gọn).
      const { is_accepting_jobs: value } = parseOrThrow(availabilitySchema, input, 'Invalid data.');
      // Cập nhật vào hồ sơ thợ; không có hồ sơ để cập nhật -> 404.
      if (!await repository().updateAvailability(technicianId, value))
        throw new AppError(404, 'PROFILE_NOT_FOUND', 'Technician profile not found.');
      // Ghi log bật hay tắt nhận việc.
      log.operation('UPDATE', 'user_information', { action: value ? 'accepting_jobs_on' : 'accepting_jobs_off' });
      // Trả trạng thái mới cho app.
      return { is_accepting_jobs: value };
    },

    // PATCH /technician/profile: thợ sửa khu vực làm việc.
    async updateWorkArea(technicianId, input) {
      // workArea: khu vực mới đã kiểm tra (2–200 ký tự).
      const { work_area: workArea } = parseOrThrow(workAreaSchema, input, 'Invalid data.');
      // value: khu vực đã làm sạch trước khi lưu.
      const value = clean(workArea);
      // Lưu vào hồ sơ; không có hồ sơ -> 404.
      if (!await repository().updateWorkArea(technicianId, value))
        throw new AppError(404, 'PROFILE_NOT_FOUND', 'Technician profile not found.');
      // Trả khu vực đã lưu.
      return { work_area: value };
    },

    // Đánh giá khách dành cho chính thợ: số sao trung bình, % hài lòng (5 sao / tổng), danh sách nhận xét.
    async listMyReviews(technicianId, query) {
      // f: page, limit đã kiểm tra (mặc định trang 1, 20 dòng).
      const f = parseOrThrow(reviewListQuerySchema, query, 'Invalid parameters.');
      // repo: repository chỉ đọc.
      const repo = repository();
      // Chạy song song: thống kê tổng (stats) và trang danh sách đánh giá (rows + tổng số dòng count).
      const [stats, { rows, count }] = await Promise.all([repo.reviewStats(technicianId), repo.listReviews(technicianId, f)]);
      // total: tổng số đánh giá của thợ.
      const total = Number(stats?.count || 0);
      // five: số đánh giá 5 sao.
      const five = Number(stats?.five_star || 0);
      // n: đổi giá trị sang số, giữ null nếu không có.
      const n = (v) => (v == null ? null : Number(v));
      return {
        // Phần tổng hợp hiện ở đầu màn đánh giá.
        summary: {
          // Sao trung bình làm tròn 1 chữ số thập phân (vd. 4.7); chưa có đánh giá thì null.
          rating_average: stats?.avg != null ? Math.round(Number(stats.avg) * 10) / 10 : null,
          // Tổng số đánh giá và số đánh giá 5 sao.
          rating_count: total,
          five_star_count: five,
          // % hài lòng = 5 sao / tổng × 100; chưa có đánh giá thì null.
          satisfaction_percent: total ? Math.round((five / total) * 100) : null,
        },
        // Từng đánh giá trong trang hiện tại.
        items: rows.map((r) => ({
          // Mã đánh giá, mã đơn, mã đơn hiển thị.
          review_id: n(r.review_id),
          request_id: n(r.request_id),
          request_code: r.request?.request_code ?? null,
          // Số sao chung và lời nhận xét.
          rating: n(r.rating),
          review_text: r.review_text ?? null,
          // Điểm chi tiết: đúng giờ, thái độ, chuyên môn.
          punctuality_rating: n(r.punctuality_rating),
          attitude_rating: n(r.attitude_rating),
          expertise_rating: n(r.expertise_rating),
          // Ngày khách đánh giá (chuỗi ISO).
          created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        })),
        // Thông tin phân trang; totalPages tối thiểu 1.
        pagination: { page: f.page, limit: f.limit, total: Number(count), totalPages: Math.ceil(Number(count) / f.limit) || 1 },
      };
    },

    // Nhắc khách duyệt báo giá đang chờ (app: remindQuote). Tối đa 1 lần / 10 phút mỗi đơn.
    async remindQuotation(technicianId, rawId) {
      // Chạy trong transaction để khóa việc: 2 lần bấm nhắc cùng lúc không gửi trùng thông báo.
      return transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa.
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // pending: báo giá đang chờ khách duyệt (SENT).
        const pending = (job.visit.request.quotations || []).find((q) => q.quotation_status === 'SENT');
        // Không có báo giá đang chờ thì không có gì để nhắc -> 409.
        if (!pending) throw new AppError(409, 'NO_PENDING_QUOTATION', 'You can only send a reminder while the quotation is awaiting customer approval.');
        // last: lần nhắc gần nhất của đơn (đọc từ bảng thông báo).
        const last = await repo.lastQuoteReminderAt(job.visit.request_id);
        // Nhắc lại chưa đủ 10 phút -> 429 (quá nhiều yêu cầu), chống làm phiền khách.
        if (last && Date.now() - new Date(last).getTime() < REMIND_INTERVAL_MS) {
          throw new AppError(429, 'REMIND_TOO_SOON', 'You just sent a reminder. Please wait 10 minutes before sending another.');
        }
        // Gửi thông báo nhắc duyệt báo giá cho khách (loại QUOTE_REMINDER, cũng là mốc để tính 10 phút lần sau).
        await notifier(client).requestCustomer(job.visit.request_id, {
          type: 'QUOTE_REMINDER', icon: '⏰', title: `Nhắc duyệt báo giá · ${job.visit.request.request_code}`,
          body: 'Thợ đang chờ bạn duyệt báo giá để tiếp tục công việc.',
        });
        // Báo app đã nhắc thành công.
        return { reminded: true };
      });
    },

    // Cập nhật tiến độ % trong lúc sửa.
    async addProgress(technicianId, rawId, input) {
      // data: % tiến độ và / hoặc ghi chú đã kiểm tra (phải có ít nhất một trong hai).
      const data = parseOrThrow(progressSchema, input, 'Invalid progress data.');
      // Ghi tiến độ và thông báo trong cùng một transaction.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa.
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Chỉ cập nhật tiến độ khi đã check-in và đang làm.
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Check in before updating progress.');
        // percent: % thợ gửi; không gửi (chỉ ghi chú) thì giữ % của lần cập nhật gần nhất.
        const percent = data.progress_percent ?? await repo.lastProgressPercent(job.visit_id);
        // Thêm một dòng tiến độ mới (bảng repair_progress_update), ghi chú đã làm sạch.
        await repo.insertProgress({
          visitId: job.visit_id, assignmentId: job.assignment_id, recordedBy: technicianId,
          percent, note: clean(data.note),
        });
        // Ghi chú sửa chữa: báo khách như app (addRepairNote).
        if (data.progress_percent === undefined) {
          // Nội dung thông báo là ghi chú, cắt tối đa 200 ký tự cho gọn.
          await notifier(client).requestCustomer(job.visit.request_id, {
            type: 'REPAIR_NOTE', icon: '📝', title: `Thợ cập nhật ghi chú · ${job.visit.request.request_code}`,
            body: clean(data.note).slice(0, 200),
          });
        }
        // Trả việc mới nhất (có dòng tiến độ vừa thêm).
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      // Ghi log thao tác thêm tiến độ.
      log.operation('CREATE', 'repair_progress_update', { assignmentId: Number(rawId), percent: data.progress_percent });
      return result;
    },

    // Sửa / xóa ghi chú sửa chữa (PATCH / DELETE /technician/jobs/:id/progress/:progressId).
    async updateProgress(technicianId, rawId, rawProgressId, input) {
      // progressId: mã dòng tiến độ trên URL đã kiểm tra (kiểm tra cùng lúc với mã phân công).
      const { progressId } = parseOrThrow(progressParamsSchema, { id: rawId, progressId: rawProgressId }, 'Invalid ID.');
      // data: nội dung ghi chú mới (không rỗng).
      const data = parseOrThrow(updateProgressSchema, input, 'Invalid progress note.');
      // Sửa trong transaction để khóa việc và dòng tiến độ.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job + row: việc của chính thợ và dòng tiến độ thuộc việc đó (đã khóa).
        const { job, row } = await lockOwnProgress(repo, technicianId, rawId, progressId);
        // Lưu ghi chú mới đã làm sạch.
        await repo.updateProgress(row.progress_id, { note: clean(data.note) });
        // Trả việc mới nhất.
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      // Ghi log thao tác sửa ghi chú.
      log.operation('UPDATE', 'repair_progress_update', { assignmentId: Number(rawId), progressId: Number(rawProgressId) });
      return result;
    },

    // DELETE /technician/jobs/:id/progress/:progressId: xóa một ghi chú tiến độ.
    async removeProgress(technicianId, rawId, rawProgressId) {
      // progressId: mã dòng tiến độ đã kiểm tra.
      const { progressId } = parseOrThrow(progressParamsSchema, { id: rawId, progressId: rawProgressId }, 'Invalid ID.');
      // Xóa trong transaction để khóa việc và dòng tiến độ.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job + row: việc của chính thợ và dòng tiến độ thuộc việc đó.
        const { job, row } = await lockOwnProgress(repo, technicianId, rawId, progressId);
        // Xóa dòng tiến độ.
        await repo.deleteProgress(row.progress_id);
        // Trả việc mới nhất.
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      // Ghi log thao tác xóa ghi chú.
      log.operation('DELETE', 'repair_progress_update', { assignmentId: Number(rawId), progressId: Number(rawProgressId) });
      return result;
    },

    // Các bước thực hiện của việc (quy trình đã chụp vào đơn lúc đặt).
    async getProcedure(technicianId, rawId) {
      // Tìm việc của chính thợ, đổi qua mapper rồi chỉ lấy phần procedure.
      return { procedure: toTechnicianJob(await findOwnJob(technicianId, rawId)).procedure };
    },

    // Thợ tick 1 bước: DONE (đủ chỉ số đo + ảnh nếu bước yêu cầu), SKIPPED (bước không bắt buộc), PENDING (mở lại).
    // Mỗi lần đổi trạng thái ghi 1 dòng tiến độ với % tự tính, để màn theo dõi của khách cập nhật như cũ.
    async updateProcedureStep(technicianId, rawId, rawStepId, input) {
      // stepId: mã bước trên URL đã kiểm tra.
      const { stepId } = parseOrThrow(procedureStepParamsSchema, { id: rawId, stepId: rawStepId }, 'Invalid ID.');
      // data: trạng thái mới, mục đã tick, số đo, ảnh, ghi chú (đã kiểm tra).
      const data = parseOrThrow(procedureStepUpdateSchema, input, 'Invalid procedure step data.');
      // Cập nhật bước, gắn ảnh, ghi tiến độ trong cùng một transaction.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa.
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Chỉ tick bước khi đã check-in và đang làm.
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Check in before updating procedure steps.');
        // step: bước cần cập nhật, phải thuộc đơn của việc này (khóa dòng bước).
        const step = await repo.findProcedureStep(stepId, job.visit.request_id);
        // Không thuộc đơn này -> 404.
        if (!step) throw new AppError(404, 'PROCEDURE_STEP_NOT_FOUND', 'Procedure step not found for this job.');
        // measurements: số đo sau khi kiểm tra và gộp với số đã ghi (sai thì hàm ném lỗi).
        const measurements = mergeStepMeasurements(step, data);

        // photoIds: mã ảnh gửi lên, bỏ trùng.
        const photoIds = [...new Set(data.photo_ids || [])];
        // Có gửi ảnh -> kiểm tra rồi gắn ảnh vào bước.
        if (photoIds.length) {
          // own: các ảnh trong danh sách do chính thợ tải cho lượt đến này.
          const own = await repo.findVisitPhotos(photoIds, job.visit_id, technicianId);
          // Có ảnh không thuộc việc này / không do thợ tải -> chặn (không gắn ảnh của đơn khác).
          if (own.length !== photoIds.length) {
            throw new AppError(400, 'INVALID_PHOTO', 'Photos must be uploaded by you for this job (POST /uploads with job_id).',
              [{ field: 'photo_ids', message: 'One or more photos do not belong to this job.' }]);
          }
          // Gắn các ảnh vào bước này.
          await repo.linkPhotosToStep(photoIds, stepId);
        }

        // Đánh dấu xong bước bắt buộc có ảnh mà bước chưa có ảnh nào -> chặn.
        if (data.status === 'DONE' && step.require_photo && await repo.countStepPhotos(stepId) === 0) {
          throw new AppError(400, 'PHOTO_REQUIRED', 'Attach at least one photo before marking this step done.',
            [{ field: 'photo_ids', message: 'This step requires a photo.' }]);
        }

        // Giữ thời điểm xong cũ khi chỉ sửa số đo / ghi chú của bước đã xong.
        const changed = step.step_status !== data.status;
        // resolved: bước đã được xử lý (DONE hoặc SKIPPED); PENDING = mở lại, chưa xử lý.
        const resolved = data.status !== 'PENDING';
        // Lưu bước: trạng thái, số đo; mục tick và ghi chú chỉ ghi khi app có gửi.
        await repo.updateProcedureStep(stepId, {
          step_status: data.status,
          measurements,
          ...(data.checked_items !== undefined ? { checked_items: data.checked_items } : {}),
          ...(data.note !== undefined ? { note: clean(data.note) } : {}),
          // Giờ xong: mới đổi trạng thái thì lấy giờ hiện tại, không đổi thì giữ giờ cũ; mở lại thì xóa (null).
          done_at: resolved ? (changed ? new Date() : step.done_at) : null,
          // Người xử lý bước: thợ hiện tại; mở lại thì xóa.
          done_by: resolved ? technicianId : null,
        });

        // updated: việc sau khi lưu bước (dùng let vì có thể phải đọc lại lần nữa).
        let updated = toTechnicianJob(await repo.findJob(job.assignment_id));
        // Trạng thái bước có đổi -> ghi thêm 1 dòng tiến độ để khách thấy trên màn theo dõi.
        if (changed) {
          // % lấy từ quy trình đã tính lại; ghi chú dạng "Hoàn thành bước 2: ...".
          await repo.insertProgress({
            visitId: job.visit_id, assignmentId: job.assignment_id, recordedBy: technicianId,
            percent: updated.procedure?.progress_percent ?? 0,
            note: `${STEP_STATUS_LABEL[data.status]} bước ${step.step_no}: ${step.title}`,
          });
          // Đọc lại việc để kết quả có cả dòng tiến độ vừa thêm.
          updated = toTechnicianJob(await repo.findJob(job.assignment_id));
        }
        // Trả việc mới nhất cho app.
        return { job: updated };
      });
      // Ghi log thao tác cập nhật bước.
      log.operation('UPDATE', 'request_procedure_step', { assignmentId: Number(rawId), stepId, status: data.status });
      return result;
    },

    // Sửa số lượng / xóa vật tư đã ghi của lần sửa hiện tại.
    async updateMaterialUsage(technicianId, rawId, rawUsageId, input) {
      // usageId: mã dòng vật tư trên URL đã kiểm tra.
      const { usageId } = parseOrThrow(materialUsageParamsSchema, { id: rawId, usageId: rawUsageId }, 'Invalid ID.');
      // data: số lượng mới và ghi chú (nếu có).
      const data = parseOrThrow(materialQuantitySchema, input, 'Invalid material data.');
      // Sửa trong transaction để khóa việc.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa.
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Dòng vật tư phải thuộc việc này và việc đang làm (sai thì ném lỗi).
        await ownUsageInProgress(repo, job, usageId);
        // Lưu số lượng mới; ghi chú chỉ cập nhật khi app có gửi ô notes.
        await repo.updateMaterialUsage(usageId, {
          used_quantity: data.used_quantity, ...(data.notes !== undefined ? { notes: clean(data.notes) } : {}),
        });
        // Trả việc mới nhất.
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      // Ghi log thao tác sửa vật tư.
      log.operation('UPDATE', 'material_usage', { assignmentId: Number(rawId), usageId });
      return result;
    },

    // DELETE /technician/jobs/:id/materials/:usageId: xóa một dòng vật tư ghi nhầm.
    async removeMaterialUsage(technicianId, rawId, rawUsageId) {
      // usageId: mã dòng vật tư đã kiểm tra.
      const { usageId } = parseOrThrow(materialUsageParamsSchema, { id: rawId, usageId: rawUsageId }, 'Invalid ID.');
      // Xóa trong transaction để khóa việc.
      const result = await transaction(async (client) => {
        // repo: repository dùng chung transaction.
        const repo = repository(client);
        // job: việc ACTIVE của chính thợ, đã khóa.
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        // Dòng vật tư phải thuộc việc này và việc đang làm.
        await ownUsageInProgress(repo, job, usageId);
        // Xóa dòng vật tư.
        await repo.deleteMaterialUsage(usageId);
        // Trả việc mới nhất.
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      // Ghi log thao tác xóa vật tư.
      log.operation('DELETE', 'material_usage', { assignmentId: Number(rawId), usageId });
      return result;
    },

    // Ghi chẩn đoán; nếu cần báo giá phát sinh thì chuyển đơn sang chờ báo giá.
    async submitDiagnosis(technicianId, rawId, input) {
      const data = parseOrThrow(diagnosisSchema, input, 'Invalid diagnosis data.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Check in before recording a diagnosis.');
        const entry = {
          symptoms: clean(data.symptoms),
          findings: clean(data.findings),
          recommendation: clean(data.repair_recommendation),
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
    async updateDiagnosis(technicianId, rawId, rawDiagnosisId, input) {
      const { diagnosisId } = parseOrThrow(diagnosisParamsSchema, { id: rawId, diagnosisId: rawDiagnosisId }, 'Invalid ID.');
      const data = parseOrThrow(updateDiagnosisSchema, input, 'Invalid diagnosis data.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Diagnoses can only be edited while the job is in progress.');
        const row = await repo.findDiagnosis(diagnosisId, job.visit_id, technicianId);
        if (!row) throw new AppError(404, 'DIAGNOSIS_NOT_FOUND', 'Diagnosis not found for this job.');
        const fields = {};
        if ('symptoms' in data) fields.symptoms = clean(data.symptoms);
        if ('findings' in data) fields.findings = clean(data.findings);
        if ('repair_recommendation' in data) fields.repair_recommendation = clean(data.repair_recommendation);
        await repo.updateDiagnosis(row.diagnosis_id, fields);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'diagnosis', { assignmentId: Number(rawId), diagnosisId: Number(rawDiagnosisId) });
      return result;
    },

    // Lập và gửi báo giá cho khách hàng (bảng hrmss.quotation & hrmss.quotation_item).
    //  - Trước khi xuất phát (visit SCHEDULED, đơn ASSIGNED): báo giá INITIAL, khách đồng ý thì thợ mới đi.
    //  - Sau khi check-in (visit IN_PROGRESS): báo giá phát sinh, đơn chuyển chờ khách duyệt.
    async submitQuotation(technicianId, rawId, input) {
      const data = parseOrThrow(submitQuotationSchema, input, 'Invalid quotation data.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        const reqStatus = job.visit.request.request_status;
        const visitStatus = job.visit.visit_status;
        const quotes = job.visit.request.quotations || [];
        const isPreVisit = visitStatus === 'SCHEDULED' && reqStatus === 'ASSIGNED';
        if (!isPreVisit && visitStatus !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'The visit is not in a state that allows sending a quotation.');
        if (quotes.some((q) => q.quotation_status === 'SENT'))
          throw new AppError(409, 'QUOTATION_PENDING', 'A quotation is already awaiting customer approval.');
        if (isPreVisit && quotes.some((q) => q.quotation_status === 'APPROVED'))
          throw new AppError(409, 'QUOTATION_ALREADY_APPROVED', 'The customer has approved the quotation. Please head to the customer location.');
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
              'A supplemental quotation must only contain additional work; booked services are already charged.',
              duplicated.map(({ index }) => ({ field: `items.${index}`, message: 'This service is already in the booked order.' })));
          }
        }

        const sanitizedItems = data.items.map((it) => ({
          ...it,
          description_snapshot: clean(it.description_snapshot),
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
      const { itemId } = parseOrThrow(quotationItemParamsSchema, { id: rawId, itemId: rawItemId }, 'Invalid ID.');
      const { attachment_id: attachmentId } = parseOrThrow(receiptSchema, input, 'Invalid receipt data.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Check in before attaching receipts.');
        const item = await repo.findQuotationItem(itemId, job.visit.request_id);
        if (!item) throw new AppError(404, 'QUOTATION_ITEM_NOT_FOUND', 'Quotation line not found.');
        if (!item.is_external_purchase) throw new AppError(409, 'NOT_EXTERNAL_PURCHASE', 'This line is not an externally bought part.');
        if (item.quotation.quotation_status !== 'APPROVED')
          throw new AppError(409, 'QUOTATION_NOT_APPROVED', 'Buy the part only after the customer approves the quotation.');
        if ((await repo.findVisitPhotos([attachmentId], job.visit_id, technicianId)).length !== 1) {
          throw new AppError(400, 'INVALID_PHOTO', 'The receipt must be uploaded by you for this job (POST /uploads with job_id).',
            [{ field: 'attachment_id', message: 'The image does not belong to this job.' }]);
        }
        await repo.setQuotationItemReceipt(itemId, attachmentId);
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
      log.operation('UPDATE', 'quotation_item', { action: 'receipt', assignmentId: Number(rawId), quotationItemId: Number(itemId) });
      return result;
    },

    // Ghi nhận vật tư linh kiện sử dụng thực tế (bảng hrmss.material_usage)
    async recordMaterialUsage(technicianId, rawId, input) {
      const data = parseOrThrow(materialUsageSchema, input, 'Invalid material data.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Check in before recording materials.');

        const mat = await repo.findMaterialById(data.material_id);
        if (!mat) {
          throw new AppError(404, 'MATERIAL_NOT_FOUND', 'Material not found in the catalog.');
        }

        await repo.insertMaterialUsage({
          visitId: job.visit_id,
          materialId: data.material_id,
          recordedBy: technicianId,
          usedQuantity: data.used_quantity,
          notes: clean(data.notes),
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
          material_id: Number.isSafeInteger(Number(m.material_id)) ? Number(m.material_id) : String(m.material_id),
          material_name: m.material_name,
          unit_of_measure: m.unit_of_measure,
          unit_price: m.unit_price == null ? null : Number(m.unit_price),
        })),
      };
    },

    // Lấy danh sách đơn hàng mới chờ nhận (RECEIVED) trên App Thợ
    async listOpenRequests(technicianId = null) {
      const repo = repository();
      if (typeof repo.listOpenRequests !== 'function') return { items: [] };
      let rows = await repo.listOpenRequests(technicianId);
      const filter = technicianId ? await specialtyFilter(repo, technicianId) : null;
      if (filter) {
        const ok = await filter(rows.map((r) => (r.items || []).map((it) => it.service_id)));
        rows = rows.filter((_r, i) => ok[i]);
      }
      rows = rows.slice(0, OPEN_REQUEST_LIMIT);
      return {
        items: rows.map((r) => ({
          request_id: Number.isSafeInteger(Number(r.request_id)) ? Number(r.request_id) : String(r.request_id),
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
            request_service_id: Number.isSafeInteger(Number(it.request_service_id)) ? Number(it.request_service_id) : String(it.request_service_id),
            service_id: Number.isSafeInteger(Number(it.service_id)) ? Number(it.service_id) : String(it.service_id),
            service_name: it.service_name_snapshot,
            selected_price: Number(it.selected_price || 0).toFixed(2),
          })),
        })),
      };
    },

    // Thợ nhận việc mới (RECEIVED -> ASSIGNED, tạo technician_assignment ACTIVE)
    async acceptOpenRequest(technicianId, rawRequestId) {
      const { id: requestId } = parseOrThrow(assignmentIdSchema, { id: rawRequestId }, 'Invalid request ID.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        // Khóa đơn rồi mới khóa theo thợ: cùng thứ tự với văn phòng giao / hệ thống tự gán (tránh deadlock).
        if (typeof repo.lockOpenRequest === 'function') await repo.lockOpenRequest(requestId);
        // Đã giữ đủ việc thì không nhận thêm (khóa theo thợ để đếm đúng khi bấm nhận 2 đơn cùng lúc).
        if (typeof repo.lockTechnicianForAccept === 'function') await repo.lockTechnicianForAccept(technicianId);
        if (repo.countActiveJobs && await repo.countActiveJobs(technicianId) >= TECH_POLICY.maxActiveJobs) {
          throw new AppError(409, 'TOO_MANY_ACTIVE_JOBS', `You already hold the maximum of ${TECH_POLICY.maxActiveJobs} jobs. Complete or release a job before accepting more.`);
        }
        if ((await repo.findWorkArea?.(technicianId))?.is_accepting_jobs === false) {
          throw new AppError(409, 'NOT_ACCEPTING_JOBS', 'Turn on job availability before accepting requests.');
        }
        // Không cho nhận đơn ngoài chuyên môn bằng cách gọi thẳng API (danh sách đã ẩn đơn này).
        const filter = await specialtyFilter(repo, technicianId);
        if (filter && !(await filter([await repo.findRequestServiceIds(requestId)]))[0]) {
          throw new AppError(403, 'SPECIALTY_MISMATCH', 'This request is outside your specialties.');
        }
        // Danh sách đã ẩn các đơn này, nhưng gọi thẳng API thì phải chặn ở đây: thợ vừa trả việc không tự nhận lại
        // (khách đã nhận voucher xin lỗi), và không nhận 2 việc trùng khung giờ (giống luật khi văn phòng giao).
        const blockers = await repo.acceptBlockers?.(technicianId, requestId);
        if (blockers?.declined) {
          throw new AppError(409, 'REQUEST_DECLINED', 'You declined or released this request and cannot accept it again.');
        }
        if (blockers?.timeConflict) {
          throw new AppError(409, 'TIME_CONFLICT', 'This request overlaps the time slot of another job you hold.');
        }
        const assignmentId = await repo.acceptOpenRequest({ technicianId, requestId });
        if (!assignmentId) {
          throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'The request is no longer awaiting acceptance or has already been accepted by a technician.');
        }
        const accepted = await repo.findJob(assignmentId);
        await notifier(client).requestCustomer(requestId, techAssignedNotice(accepted?.visit?.request?.request_code));
        return { job: toTechnicianJob(accepted) };
      });
      log.operation('CREATE', 'technician_assignment', { action: 'accept_open_request', serviceRequestId: requestId });
      return result;
    },

    // Cập nhật vị trí GPS trực tiếp của kỹ thuật viên (bảng hrmss.user_location_state)
    async updateLocation(technicianId, input) {
      const data = parseOrThrow(locationUpdateSchema, input, 'Invalid GPS coordinates.');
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

    // Báo hoàn thành (theo app: completeJob): visit WORK_COMPLETED, kết thúc phân công, đơn COMPLETED ngay
    // (app không có bước văn phòng duyệt), cộng điểm hoàn thành (bảo hành bắt đầu từ biên bản nghiệm thu PASSED); cash_collected -> ghi tiền mặt.
    async completeJob(technicianId, rawId, input) {
      const data = parseOrThrow(completeVisitSchema, input, 'Invalid completion data.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'The visit has not started or is already completed.');
        const reqStatus = job.visit.request.request_status;
        if (reqStatus === 'DIAGNOSED_PENDING_QUOTATION')
          throw new AppError(409, 'QUOTATION_PENDING', 'The additional quotation has not been approved by the customer.');
        const unfinished = unfinishedRequiredSteps(job);
        if (unfinished.length) {
          throw new AppError(409, 'PROCEDURE_INCOMPLETE', 'Complete all required procedure steps before submitting the report.', unfinished);
        }
        const noReceipt = externalPartsWithoutReceipt(job);
        if (noReceipt.length) {
          throw new AppError(409, 'RECEIPT_REQUIRED', 'Attach the purchase receipt for every externally bought part before submitting the report.', noReceipt);
        }
        // Đơn bảo hành thợ đã chuyển "ngoài bảo hành": phải có báo giá khách DUYỆT rồi mới nộp biên bản
        // (nếu không, hoá đơn tính theo đơn bảo hành 0đ -> sửa có phí thành miễn phí).
        if (job.visit.request.out_of_warranty_at
          && !(job.visit.request.quotations || []).some((q) => q.quotation_status === 'APPROVED')) {
          throw new AppError(409, 'QUOTATION_REQUIRED', 'An out-of-warranty repair needs a customer-approved quotation before the report can be submitted.');
        }
        await repo.updateVisit(job.visit_id, {
          visit_status: 'WORK_COMPLETED', work_performed: clean(data.work_performed),
          testing_result: clean(data.testing_result), handover_result: clean(data.handover_result),
          ...(data.safety_checklist ? { safety_checklist: data.safety_checklist.map(clean) } : {}),
          ...(data.customer_signature ? { customer_signature: clean(data.customer_signature) } : {}),
        });
        // Thợ tự xác nhận xong: ghi completed_at lần đầu; ended_at chỉ dành cho kết thúc hành chính (RP3).
        await repo.updateAssignment(job.assignment_id, {
          assignment_status: 'ENDED', completed_at: job.completed_at || new Date(),
        });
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

    // App WF4 (rejectWarrantyAsOutOfWarranty): đơn bảo hành hỏng do ngoại lực/người dùng -> chuyển sửa có phí.
    // Đơn chuyển OUT_OF_WARRANTY; thợ gửi báo giá như đơn thường (submitQuotation) -> khách duyệt -> tính tiền.
    async markOutOfWarranty(technicianId, rawId, input) {
      const data = parseOrThrow(outOfWarrantySchema, input, 'Invalid out-of-warranty reason.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        const req = job.visit.request;
        if (req.request_type !== 'WARRANTY')
          throw new AppError(409, 'NOT_WARRANTY_REQUEST', 'Only warranty requests can be marked out of warranty.');
        if (req.out_of_warranty_at)
          throw new AppError(409, 'ALREADY_OUT_OF_WARRANTY', 'This request is already marked out of warranty.');
        if (job.visit.visit_status !== 'IN_PROGRESS' || req.request_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Check in and inspect the device before marking it out of warranty.');
        const reason = clean(data.reason);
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
    async requestFollowUp(technicianId, rawId, input) {
      const data = parseOrThrow(followUpSchema, input, 'Invalid follow-up reason.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Check in before requesting a follow-up visit.');
        const reason = clean(data.reason);
        await repo.updateVisit(job.visit_id, { follow_up_reason: reason, remaining_work: clean(data.remaining_work) });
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
    async requestExtension(technicianId, rawId, input) {
      const data = parseOrThrow(extensionRequestSchema, input, 'Invalid extension request.');
      const result = await transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        const { visit } = job;
        if (visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Extensions can only be requested while the job is in progress.');
        if (visit.extension_status === 'PENDING')
          throw new AppError(409, 'EXTENSION_ALREADY_PENDING', 'An extension request is already awaiting a decision.');
        const reason = clean(data.reason);
        if (!reason) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid extension request.', [{ field: 'reason', message: 'Reason must not be empty.' }]);
        const now = new Date();
        const proposedEnd = data.proposed_end ? new Date(data.proposed_end) : null;
        const notBefore = [now, visit.scheduled_start, visit.scheduled_end].filter(Boolean).map((d) => new Date(d).getTime());
        if (proposedEnd && proposedEnd.getTime() <= Math.max(...notBefore)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Invalid extension request.',
            [{ field: 'proposed_end', message: 'Proposed end must be later than now and the current scheduled end.' }]);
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
