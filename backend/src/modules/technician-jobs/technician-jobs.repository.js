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

  const includeVisit = (withDetails = false) => ({
    model: Visit, as: 'visit', required: true,
    include: [
      {
        model: Request, as: 'request', required: true,
        include: [
          { model: RequestService, as: 'items', required: false },
          ...(withDetails ? [{
            model: Quotation, as: 'quotations', required: false,
            include: [{ model: QuotationItem, as: 'items', required: false }],
          }] : []),
        ],
      },
      ...(withDetails ? [
        { model: Diagnosis, as: 'diagnoses', required: false },
        {
          model: MaterialUsage, as: 'material_usages', required: false,
          include: [{ model: Material, as: 'material', required: false }],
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
        include: [includeVisit()],
        order: [['assignment_id', 'DESC']],
        limit,
        offset: (page - 1) * limit,
        distinct: true,
      });
      return { items: rows.map((r) => r.get({ plain: true })), total: count };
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
        user_id: Number(technicianId),
        location_sharing_enabled: isEnabled,
        latitude: isEnabled ? Number(latitude) : null,
        longitude: isEnabled ? Number(longitude) : null,
        location_accuracy: isEnabled ? Number(accuracy) : null,
        updated_at: now.toISOString(),
      };
    },
  };
}
