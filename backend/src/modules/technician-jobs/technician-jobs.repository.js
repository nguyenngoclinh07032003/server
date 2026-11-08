import { Op, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';

// Truy vấn việc được giao cho thợ; mọi SQL của phân hệ Technician nằm ở tầng này.
export function createTechnicianJobsRepository(context) {
  const { models, options } = ormContext(context);
  const {
    technician_assignment: Assignment,
    repair_visit: Visit,
    service_request: Request,
    service_request_service: RequestService,
    request_status_history: History,
    diagnosis: Diagnosis,
    material: Material,
    material_usage: MaterialUsage,
    quotation: Quotation,
    quotation_item: QuotationItem,
    user_location_state: LocationState,
    technician_reputation: Reputation,
    technician_reputation_event: ReputationEvent,
    open_request_decline: Decline,
    repair_progress_update: ProgressUpdate,
  } = models;

  const includeVisit = (withDetails = true) => ({
    model: Visit,
    as: 'visit',
    required: true,
    attributes: [
      'visit_id', 'request_id', 'visit_number', 'visit_status',
      'scheduled_start', 'scheduled_end', 'work_performed', 'testing_result', 'handover_result',
    ],
    include: [
      {
        model: Request,
        as: 'request',
        required: true,
        attributes: [
          'request_id', 'request_code', 'request_status', 'problem_description',
          'preferred_time', 'preferred_time_end', 'site_condition', 'preferred_payment_method',
          'service_address_snapshot', 'contact_name_snapshot', 'contact_phone_snapshot',
          'late_minutes', 'late_tier',
        ],
        include: [
          {
            model: RequestService,
            as: 'items',
            required: false,
            attributes: ['request_service_id', 'service_id', 'service_name_snapshot', 'selected_price', 'quantity'],
          },
          ...(withDetails ? [{
            model: Quotation,
            as: 'quotations',
            required: false,
            attributes: [
              'quotation_id', 'quotation_code', 'quotation_type', 'quotation_status',
              'total_amount', 'sent_at', 'customer_decision',
            ],
            include: [{
              model: QuotationItem,
              as: 'items',
              required: false,
              attributes: ['quotation_item_id', 'item_type', 'description_snapshot', 'quantity', 'unit_price'],
            }],
          }] : []),
        ],
      },
      ...(withDetails ? [
        {
          model: Diagnosis,
          as: 'diagnoses',
          required: false,
          attributes: ['diagnosis_id', 'symptoms', 'findings', 'repair_recommendation', 'recorded_at'],
        },
        {
          model: MaterialUsage,
          as: 'material_usages',
          required: false,
          attributes: ['usage_id', 'material_id', 'used_quantity', 'notes', 'recorded_at'],
          include: [{
            model: Material,
            as: 'material',
            required: false,
            attributes: ['material_id', 'material_name', 'unit_of_measure'],
          }],
        },
        {
          model: ProgressUpdate,
          as: 'progress_updates',
          required: false,
          attributes: ['progress_id', 'progress_percent', 'note', 'recorded_at'],
        },
      ] : []),
    ],
  });

  return {
    async listJobs({ technicianId, status, page, limit }) {
      const where = { technician_id: technicianId };
      if (status !== 'ALL') where.assignment_status = status;
      const { rows, count } = await Assignment.findAndCountAll({
        ...options,
        where,
        include: [includeVisit(true)],
        order: [['assignment_id', 'DESC']],
        limit,
        offset: (page - 1) * limit,
        distinct: true,
      });
      return { items: rows.map((r) => r.get({ plain: true })), total: count };
    },

    // Đơn chờ nhận; bỏ các đơn thợ này đã từ chối (open_request_decline).
    async listOpenRequests(technicianId = null) {
      const where = { request_status: 'RECEIVED' };
      if (technicianId) {
        const declined = await Decline.findAll({ ...options, attributes: ['request_id'], where: { technician_id: technicianId }, raw: true });
        if (declined.length) where.request_id = { [Op.notIn]: declined.map((d) => d.request_id) };
      }
      const rows = await Request.findAll({
        ...options,
        where,
        attributes: [
          'request_id', 'request_code', 'request_status', 'problem_description',
          'preferred_time', 'service_address_snapshot', 'contact_name_snapshot',
          'contact_phone_snapshot', 'created_at',
        ],
        include: [
          {
            model: RequestService,
            as: 'items',
            required: false,
            attributes: ['request_service_id', 'service_id', 'service_name_snapshot', 'selected_price'],
          },
        ],
        order: [['request_id', 'DESC']],
        limit: 50,
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    async acceptOpenRequest({ technicianId, requestId }) {
      const reqRow = await Request.findOne({
        ...options,
        where: { request_id: requestId },
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: Request } } : {}),
      });
      if (!reqRow || reqRow.request_status !== 'RECEIVED') return null;

      let visitRow = await Visit.findOne({
        ...options,
        where: { request_id: requestId },
        order: [['visit_number', 'ASC']],
      });
      if (!visitRow) {
        visitRow = await Visit.create(
          {
            request_id: requestId,
            visit_number: 1,
            scheduled_start: reqRow.preferred_time || new Date(),
            visit_status: 'SCHEDULED',
          },
          { ...options }
        );
      }

      const existingActive = await Assignment.findOne({
        ...options,
        where: { visit_id: visitRow.visit_id, assignment_status: 'ACTIVE' },
      });
      if (existingActive) return null;

      const createdAssignment = await Assignment.create(
        {
          visit_id: visitRow.visit_id,
          technician_id: technicianId,
          assigned_by: technicianId,
          assigned_at: new Date(),
          assignment_source: 'SELF_ACCEPT',
          assignment_status: 'ACTIVE',
          notes: 'Kỹ thuật viên nhận việc trên ứng dụng Thợ HRMSS',
        },
        { ...options }
      );

      await Request.update(
        { request_status: 'ASSIGNED' },
        { ...options, where: { request_id: requestId } }
      );
      await History.create(
        {
          request_id: requestId,
          changed_by: technicianId,
          previous_status: 'RECEIVED',
          new_status: 'ASSIGNED',
          reason: 'Kỹ thuật viên nhận việc trên ứng dụng Thợ HRMSS',
        },
        { ...options }
      );

      return createdAssignment.assignment_id;
    },

    async findJob(assignmentId, { forUpdate = false } = {}) {
      if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
      const row = await Assignment.findOne({
        ...options,
        where: { assignment_id: assignmentId },
        include: [includeVisit(true)],
        ...(forUpdate ? { lock: { level: Transaction.LOCK.UPDATE, of: Assignment } } : {}),
      });
      return row ? row.get({ plain: true }) : null;
    },

    async updateVisit(visitId, fields) {
      await Visit.update(fields, { ...options, where: { visit_id: visitId } });
    },

    async updateAssignment(assignmentId, fields) {
      await Assignment.update(fields, { ...options, where: { assignment_id: assignmentId } });
    },

    async changeRequestStatus({ requestId, from, to, changedBy, reason }) {
      await Request.update({ request_status: to }, { ...options, where: { request_id: requestId } });
      await History.create(
        { request_id: requestId, changed_by: changedBy, previous_status: from, new_status: to, reason },
        { ...options },
      );
    },

    async insertDiagnosis({ visitId, recordedBy, symptoms, findings, recommendation }) {
      const created = await Diagnosis.create(
        { visit_id: visitId, recorded_by: recordedBy, symptoms, findings, repair_recommendation: recommendation },
        { ...options },
      );
      return created.get({ plain: true });
    },

    async listMaterials() {
      return Material.findAll({
        ...options,
        order: [['material_id', 'ASC']],
        raw: true,
      });
    },

    async findMaterialById(materialId) {
      return Material.findOne({
        ...options,
        where: { material_id: materialId },
        raw: true,
      });
    },

    async insertMaterialUsage({ visitId, materialId, recordedBy, usedQuantity, notes }) {
      const created = await MaterialUsage.create(
        {
          visit_id: visitId,
          material_id: materialId,
          recorded_by: recordedBy,
          used_quantity: usedQuantity,
          notes,
        },
        { ...options }
      );
      return created.get({ plain: true });
    },

    async insertQuotation({ requestId, createdBy, quotationCode, quotationType, totalAmount, items }) {
      const createdQuote = await Quotation.create(
        {
          quotation_code: quotationCode,
          request_id: requestId,
          created_by: createdBy,
          quotation_type: quotationType,
          quotation_status: 'SENT',
          total_amount: totalAmount,
          sent_at: new Date(),
        },
        { ...options }
      );
      const quotationId = createdQuote.quotation_id;

      if (items && items.length > 0) {
        const rows = items.map((it) => ({
          quotation_id: quotationId,
          item_type: it.item_type,
          request_service_id: it.request_service_id || null,
          material_id: it.material_id || null,
          description_snapshot: it.description_snapshot,
          quantity: it.quantity,
          unit_price: it.unit_price,
        }));
        await QuotationItem.bulkCreate(rows, { ...options });
      }
      return createdQuote.get({ plain: true });
    },

    // ---- Uy tín, trực tuyến, từ chối đơn ----
    findReputation(technicianId) {
      return Reputation.findOne({ ...options, where: { technician_id: technicianId }, raw: true });
    },

    async setOnline(technicianId, isOnline) {
      await Reputation.upsert({ technician_id: technicianId, is_online: Boolean(isOnline) }, { ...options });
    },

    listReputationEvents(technicianId, limit = 20) {
      return ReputationEvent.findAll({
        ...options,
        attributes: ['event_id', 'request_id', 'assignment_id', 'event_type', 'severity', 'score_delta', 'minutes_late', 'lock_until', 'reason', 'occurred_at'],
        where: { technician_id: technicianId },
        order: [['occurred_at', 'DESC'], ['event_id', 'DESC']],
        limit,
        raw: true,
      });
    },

    // Trigger trg_apply_reputation_event cập nhật điểm, khóa và bộ đếm.
    async insertReputationEvent(fields) {
      await ReputationEvent.create(fields, { ...options });
    },

    countActiveJobs(technicianId) {
      return Assignment.count({ ...options, where: { technician_id: technicianId, assignment_status: 'ACTIVE' } });
    },

    findRequestStatus(requestId) {
      return Request.findOne({ ...options, attributes: ['request_id', 'request_status'], where: { request_id: requestId }, raw: true });
    },

    async insertDecline({ requestId, technicianId, reason }) {
      await Decline.bulkCreate(
        [{ request_id: requestId, technician_id: technicianId, reason: reason ?? null }],
        { ...options, ignoreDuplicates: true },
      );
    },

    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    // ---- Tiến độ & vật tư ----
    async insertProgress({ visitId, assignmentId, recordedBy, percent, note }) {
      const created = await ProgressUpdate.create(
        { visit_id: visitId, assignment_id: assignmentId, recorded_by: recordedBy, progress_percent: percent, note },
        { ...options },
      );
      return created.get({ plain: true });
    },

    findMaterialUsage(usageId, visitId) {
      return MaterialUsage.findOne({ ...options, where: { usage_id: usageId, visit_id: visitId }, raw: true });
    },

    async updateMaterialUsage(usageId, fields) {
      await MaterialUsage.update(fields, { ...options, where: { usage_id: usageId } });
    },

    async deleteMaterialUsage(usageId) {
      await MaterialUsage.destroy({ ...options, where: { usage_id: usageId } });
    },

    // Báo giá INITIAL bị khách yêu cầu báo giá lại: thay hạng mục và gửi lại chính báo giá đó
    // (mỗi đơn chỉ 1 báo giá INITIAL - ux_quotation_one_initial).
    async reviseQuotation({ quotationId, totalAmount, items }) {
      await Quotation.update(
        { quotation_status: 'SENT', total_amount: totalAmount, sent_at: new Date(), customer_decision: null, decided_at: null },
        { ...options, where: { quotation_id: quotationId, quotation_status: 'REVISION_REQUESTED' } },
      );
      await QuotationItem.destroy({ ...options, where: { quotation_id: quotationId } });
      await QuotationItem.bulkCreate(items.map((it) => ({
        quotation_id: quotationId,
        item_type: it.item_type,
        request_service_id: it.request_service_id || null,
        material_id: it.material_id || null,
        description_snapshot: it.description_snapshot,
        quantity: it.quantity,
        unit_price: it.unit_price,
      })), { ...options });
    },

    async upsertTechnicianLocation({ technicianId, latitude, longitude, accuracy, sharingEnabled }) {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 12 * 3600 * 1000);
      const isEnabled = Boolean(sharingEnabled);
      await LocationState.upsert(
        {
          user_id: technicianId,
          location_sharing_enabled: isEnabled,
          latitude: isEnabled ? latitude : null,
          longitude: isEnabled ? longitude : null,
          location_accuracy: isEnabled ? accuracy : null,
          location_recorded_at: isEnabled ? now : null,
          location_received_at: isEnabled ? now : null,
          location_session_expires_at: isEnabled ? expiresAt : null,
          location_state_version: 1,
        },
        { ...options }
      );
      return {
        location_sharing_enabled: isEnabled,
        latitude: isEnabled ? Number(latitude) : null,
        longitude: isEnabled ? Number(longitude) : null,
        location_accuracy: isEnabled ? Number(accuracy) : null,
        updated_at: now.toISOString(),
      };
    },
  };
}
