import { Transaction } from 'sequelize';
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
          'preferred_time', 'service_address_snapshot', 'contact_name_snapshot', 'contact_phone_snapshot',
        ],
        include: [
          {
            model: RequestService,
            as: 'items',
            required: false,
            attributes: ['request_service_id', 'service_id', 'service_name_snapshot', 'selected_price'],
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

    async listOpenRequests() {
      const rows = await Request.findAll({
        ...options,
        where: { request_status: 'RECEIVED' },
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
