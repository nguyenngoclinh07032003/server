import { loggedService } from '../../shared/utils/logger.js';
import { AppError } from '../../shared/utils/app-error.js';
import { withTransaction } from '../../db/transaction.js';
import { sanitizeRichText } from '../../shared/utils/security.js';
import { createTechnicianJobsRepository } from './technician-jobs.repository.js';
import { toTechnicianJob } from './technician-jobs.mapper.js';
import {
  assignmentIdSchema,
  jobListQuerySchema,
  diagnosisSchema,
  completeVisitSchema,
  materialUsageSchema,
  submitQuotationSchema,
  locationUpdateSchema,
} from './technician-jobs.validator.js';

function parseOrThrow(schema, input, message) {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', message,
      parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message })));
  }
  return parsed.data;
}

const clean = (v) => (v ? sanitizeRichText(v) : null);

// Nghiệp vụ hiện trường của Thợ: xem việc, bắt đầu, chẩn đoán, lập báo giá, ghi vật tư, cập nhật GPS, báo hoàn thành.
export function createTechnicianJobsService({
  transaction = withTransaction,
  repository = createTechnicianJobsRepository,
} = {}) {
  // Khóa phân công và chặn IDOR: thợ chỉ thao tác trên việc ACTIVE của chính mình.
  async function lockOwnActiveJob(repo, technicianId, rawId) {
    const { id } = parseOrThrow(assignmentIdSchema, { id: rawId }, 'ID phân công không hợp lệ.');
    const job = await repo.findJob(id, { forUpdate: true });
    if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy công việc.');
    if (String(job.technician_id) !== String(technicianId))
      throw new AppError(403, 'FORBIDDEN', 'Công việc này không được giao cho bạn.');
    if (job.assignment_status !== 'ACTIVE')
      throw new AppError(409, 'JOB_NOT_ACTIVE', 'Công việc đã kết thúc hoặc bị hủy.');
    return job;
  }

  return loggedService({
    async listJobs(technicianId, query) {
      const f = parseOrThrow(jobListQuerySchema, query, 'Tham số không hợp lệ.');
      const result = await repository().listJobs({ technicianId, ...f });
      const total = Number(result.total);
      return {
        items: result.items.map(toTechnicianJob),
        pagination: { page: f.page, limit: f.limit, total, totalPages: Math.ceil(total / f.limit) || 1 },
      };
    },

    async getJob(technicianId, rawId) {
      const { id } = parseOrThrow(assignmentIdSchema, { id: rawId }, 'ID phân công không hợp lệ.');
      const job = await repository().findJob(id);
      if (!job) throw new AppError(404, 'JOB_NOT_FOUND', 'Không tìm thấy công việc.');
      if (String(job.technician_id) !== String(technicianId))
        throw new AppError(403, 'FORBIDDEN', 'Công việc này không được giao cho bạn.');
      return { job: toTechnicianJob(job) };
    },

    // Check-in tại nhà khách: visit SCHEDULED -> IN_PROGRESS, đơn ASSIGNED -> IN_PROGRESS.
    // Nếu có báo giá đang chờ khách duyệt (SENT), thợ phải chờ khách đồng ý trước khi bắt đầu.
    async startJob(technicianId, rawId) {
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'SCHEDULED')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Chuyến thăm không ở trạng thái chờ bắt đầu.');
        const quotes = job.visit.request.quotations || [];
        if (quotes.some((q) => q.quotation_status === 'SENT'))
          throw new AppError(409, 'QUOTATION_PENDING', 'Khách hàng chưa duyệt báo giá trên ứng dụng, chưa thể bắt đầu.');
        await repo.updateVisit(job.visit_id, { visit_status: 'IN_PROGRESS' });
        if (!job.started_at) await repo.updateAssignment(job.assignment_id, { started_at: new Date() });
        const reqStatus = job.visit.request.request_status;
        if (reqStatus === 'ASSIGNED' || reqStatus === 'READY_FOR_REPAIR') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id, from: reqStatus, to: 'IN_PROGRESS',
            changedBy: technicianId, reason: 'Thợ check-in tại địa chỉ khách hàng',
          });
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // Ghi chẩn đoán; nếu cần báo giá phát sinh thì chuyển đơn sang chờ báo giá.
    async submitDiagnosis(technicianId, rawId, input) {
      const data = parseOrThrow(diagnosisSchema, input, 'Dữ liệu chẩn đoán không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Cần check-in trước khi ghi chẩn đoán.');
        await repo.insertDiagnosis({
          visitId: job.visit_id, recordedBy: technicianId, symptoms: clean(data.symptoms),
          findings: clean(data.findings), recommendation: clean(data.repair_recommendation),
        });
        const reqStatus = job.visit.request.request_status;
        if (data.needs_quotation && reqStatus === 'IN_PROGRESS') {
          await repo.changeRequestStatus({
            requestId: job.visit.request_id, from: reqStatus, to: 'DIAGNOSED_PENDING_QUOTATION',
            changedBy: technicianId, reason: 'Thợ chẩn đoán có phát sinh, chờ lập báo giá',
          });
        }
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },

    // Lập và gửi báo giá cho khách hàng (bảng hrmss.quotation & hrmss.quotation_item).
    //  - Trước khi xuất phát (visit SCHEDULED, đơn ASSIGNED): báo giá INITIAL, khách đồng ý thì thợ mới đi.
    //  - Sau khi check-in (visit IN_PROGRESS): báo giá phát sinh, đơn chuyển chờ khách duyệt.
    async submitQuotation(technicianId, rawId, input) {
      const data = parseOrThrow(submitQuotationSchema, input, 'Dữ liệu báo giá không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        const reqStatus = job.visit.request.request_status;
        const visitStatus = job.visit.visit_status;
        const quotes = job.visit.request.quotations || [];
        const isPreVisit = visitStatus === 'SCHEDULED' && reqStatus === 'ASSIGNED';
        if (!isPreVisit && visitStatus !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Chuyến thăm không ở trạng thái được gửi báo giá.');
        if (quotes.some((q) => q.quotation_status === 'SENT'))
          throw new AppError(409, 'QUOTATION_PENDING', 'Đang có báo giá chờ khách duyệt.');
        if (isPreVisit && quotes.some((q) => q.quotation_status === 'APPROVED'))
          throw new AppError(409, 'QUOTATION_ALREADY_APPROVED', 'Khách đã đồng ý báo giá, hãy xuất phát đến nhà khách.');

        const sanitizedItems = data.items.map((it) => ({
          ...it,
          description_snapshot: clean(it.description_snapshot),
        }));
        const totalAmount = sanitizedItems.reduce(
          (sum, it) => sum + Number(it.quantity) * Number(it.unit_price),
          0
        );
        const quotationCode = `QT-${Date.now().toString().slice(-6)}${Math.floor(100 + Math.random() * 900)}`;

        await repo.insertQuotation({
          requestId: job.visit.request_id,
          createdBy: technicianId,
          quotationCode,
          quotationType: isPreVisit ? 'INITIAL' : 'SUPPLEMENTAL',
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
    },

    // Ghi nhận vật tư linh kiện sử dụng thực tế (bảng hrmss.material_usage)
    async recordMaterialUsage(technicianId, rawId, input) {
      const data = parseOrThrow(materialUsageSchema, input, 'Dữ liệu vật tư không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Cần check-in trước khi ghi nhận vật tư.');

        const mat = await repo.findMaterialById(data.material_id);
        if (!mat) {
          throw new AppError(404, 'MATERIAL_NOT_FOUND', 'Không tìm thấy vật tư trong danh mục.');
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
    },

    // Lấy danh mục vật tư linh kiện chuẩn (bảng hrmss.material)
    async listMaterials() {
      const rows = await repository().listMaterials();
      return {
        items: rows.map((m) => ({
          material_id: Number.isSafeInteger(Number(m.material_id)) ? Number(m.material_id) : String(m.material_id),
          material_name: m.material_name,
          unit_of_measure: m.unit_of_measure,
        })),
      };
    },

    // Lấy danh sách đơn hàng mới chờ nhận (RECEIVED) trên App Thợ
    async listOpenRequests() {
      const repo = repository();
      if (typeof repo.listOpenRequests !== 'function') return { items: [] };
      const rows = await repo.listOpenRequests();
      return {
        items: rows.map((r) => ({
          request_id: Number.isSafeInteger(Number(r.request_id)) ? Number(r.request_id) : String(r.request_id),
          request_code: r.request_code,
          request_status: r.request_status,
          problem_description: r.problem_description ?? null,
          preferred_time: r.preferred_time ? new Date(r.preferred_time).toISOString() : null,
          address_text: r.service_address_snapshot,
          contact_name: r.contact_name_snapshot,
          contact_phone: r.contact_phone_snapshot,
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
      const { id: requestId } = parseOrThrow(assignmentIdSchema, { id: rawRequestId }, 'ID đơn hàng không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const assignmentId = await repo.acceptOpenRequest({ technicianId, requestId });
        if (!assignmentId) {
          throw new AppError(409, 'REQUEST_NOT_AVAILABLE', 'Đơn hàng không còn ở trạng thái chờ nhận hoặc đã có thợ nhận.');
        }
        return { job: toTechnicianJob(await repo.findJob(assignmentId)) };
      });
    },

    // Cập nhật vị trí GPS trực tiếp của kỹ thuật viên (bảng hrmss.user_location_state)
    async updateLocation(technicianId, input) {
      const data = parseOrThrow(locationUpdateSchema, input, 'Toạ độ GPS không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const location = await repo.upsertTechnicianLocation({
          technicianId,
          latitude: data.latitude,
          longitude: data.longitude,
          accuracy: data.location_accuracy,
          sharingEnabled: data.location_sharing_enabled,
        });
        return { location };
      });
    },

    // Báo hoàn thành: visit WORK_COMPLETED, kết thúc phân công, đơn chuyển chờ văn phòng phúc tra.
    async completeJob(technicianId, rawId, input) {
      const data = parseOrThrow(completeVisitSchema, input, 'Dữ liệu hoàn thành không hợp lệ.');
      return transaction(async (client) => {
        const repo = repository(client);
        const job = await lockOwnActiveJob(repo, technicianId, rawId);
        if (job.visit.visit_status !== 'IN_PROGRESS')
          throw new AppError(409, 'INVALID_VISIT_STATE', 'Chuyến thăm chưa bắt đầu hoặc đã hoàn thành.');
        const reqStatus = job.visit.request.request_status;
        if (reqStatus === 'DIAGNOSED_PENDING_QUOTATION')
          throw new AppError(409, 'QUOTATION_PENDING', 'Báo giá phát sinh chưa được khách duyệt.');
        await repo.updateVisit(job.visit_id, {
          visit_status: 'WORK_COMPLETED', work_performed: clean(data.work_performed),
          testing_result: clean(data.testing_result), handover_result: clean(data.handover_result),
        });
        // Thợ tự xác nhận xong: ghi completed_at lần đầu; ended_at chỉ dành cho kết thúc hành chính (RP3).
        await repo.updateAssignment(job.assignment_id, {
          assignment_status: 'ENDED', completed_at: job.completed_at || new Date(),
        });
        await repo.changeRequestStatus({
          requestId: job.visit.request_id, from: reqStatus, to: 'PENDING_REVIEW',
          changedBy: technicianId, reason: 'Thợ báo hoàn thành công việc',
        });
        return { job: toTechnicianJob(await repo.findJob(job.assignment_id)) };
      });
    },
  }, 'technicianJobs');
}
