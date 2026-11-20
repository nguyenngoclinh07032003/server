import { Op, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createDispatchRepository } from '../dispatch/dispatch.repository.js';
import { dateRangeWhere } from '../../shared/utils/history-filter.js';
import { containsLike } from '../../shared/utils/sql-like.js';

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
    open_request_decline: Decline,
    repair_progress_update: ProgressUpdate,
    customer_review: Review,
    notification: Notification,
    user_information: Profile,
    service: Service,
    technician_specialty: Specialty,
    voucher: Voucher,
    customer_voucher: CustomerVoucher,
    request_procedure_step: ProcedureStep,
    attachment: Attachment,
  } = models;

  // Danh sách con (hasMany) đọc bằng truy vấn riêng (separate: một câu mỗi bảng, lọc theo danh sách
  // id cha) thay vì JOIN chung: JOIN chung nhân số dòng của mọi bảng con với nhau (dịch vụ x bước x ảnh
  // x báo giá x dòng báo giá x chẩn đoán x vật tư x tiến độ) -> một việc ra hàng nghìn dòng, trang 20
  // việc mất vài giây. Bảng con phải có cột khóa ngoại về cha trong attributes để Sequelize ghép.
  // Sequelize truyền cả tùy chọn lock xuống các câu riêng, nên KHÔNG dùng include này kèm lock:
  // khóa dòng làm bằng một câu riêng trước (xem findJob).
  const includeVisit = (withDetails = true) => ({
    model: Visit,
    as: 'visit',
    required: true,
    attributes: [
      'visit_id', 'request_id', 'visit_number', 'visit_status',
      'scheduled_start', 'scheduled_end', 'work_performed', 'testing_result', 'handover_result', 'safety_checklist',
      'customer_signature', 'follow_up_reason', 'remaining_work',
      'extension_status', 'extension_requested_at', 'proposed_end', 'extension_reason', 'extension_decided_at', 'extension_decision_notes',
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
          'late_minutes', 'late_tier', 'request_type', 'out_of_warranty_at', 'out_of_warranty_reason',
          'service_latitude', 'service_longitude',
        ],
        include: [
          {
            model: RequestService,
            as: 'items',
            separate: true,
            order: [['request_service_id', 'ASC']],
            attributes: ['request_service_id', 'request_id', 'service_id', 'service_name_snapshot', 'selected_price', 'quantity'],
            // Các bước thực hiện của dòng dịch vụ + id ảnh minh chứng đã gắn vào từng bước.
            include: [{
              model: ProcedureStep,
              as: 'procedure_steps',
              separate: true,
              order: [['step_no', 'ASC']],
              include: [{
                model: Attachment,
                as: 'photos',
                separate: true,
                order: [['attachment_id', 'ASC']],
                attributes: ['attachment_id', 'procedure_step_id'],
              }],
            }],
          },
          ...(withDetails ? [{
            model: Quotation,
            as: 'quotations',
            separate: true,
            order: [['quotation_id', 'ASC']],
            attributes: [
              'quotation_id', 'request_id', 'quotation_code', 'quotation_type', 'quotation_status',
              'total_amount', 'sent_at', 'customer_decision', 'rejection_reason', 'revision_note',
            ],
            include: [{
              model: QuotationItem,
              as: 'items',
              separate: true,
              order: [['quotation_item_id', 'ASC']],
              attributes: ['quotation_item_id', 'quotation_id', 'item_type', 'description_snapshot', 'quantity', 'unit_price',
                'is_external_purchase', 'receipt_attachment_id'],
            }],
          }] : []),
        ],
      },
      ...(withDetails ? [
        {
          model: Diagnosis,
          as: 'diagnoses',
          separate: true,
          order: [['diagnosis_id', 'ASC']],
          // recorded_by chỉ dùng trong service (chống ghi trùng), mapper không trả ra ngoài.
          attributes: ['diagnosis_id', 'visit_id', 'recorded_by', 'symptoms', 'findings', 'repair_recommendation', 'recorded_at'],
        },
        {
          model: MaterialUsage,
          as: 'material_usages',
          separate: true,
          order: [['usage_id', 'ASC']],
          attributes: ['usage_id', 'visit_id', 'material_id', 'used_quantity', 'notes', 'recorded_at'],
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
          separate: true,
          order: [['recorded_at', 'ASC'], ['progress_id', 'ASC']],
          attributes: ['progress_id', 'visit_id', 'progress_percent', 'note', 'recorded_at'],
        },
      ] : []),
    ],
  });

  return {
    // Lịch sử việc của thợ: lọc trạng thái phân công, tìm theo mã đơn, khoảng ngày nhận việc (giờ VN).
    async listJobs({ technicianId, status, search = null, from, to, page, limit }) {
      const where = { technician_id: technicianId };
      if (status !== 'ALL') where.assignment_status = status;
      const assigned = dateRangeWhere({ from, to });
      if (assigned) where.assigned_at = assigned;
      if (search) {
        // Lọc trước visit của các đơn khớp mã: tránh điều kiện cột lồng ($visit.request...$) bị lỗi khi có limit.
        const visits = await Visit.findAll({
          ...options,
          attributes: ['visit_id'],
          include: [{ model: Request, as: 'request', required: true, attributes: [], where: { request_code: containsLike(search) } }],
          raw: true,
        });
        where.visit_id = { [Op.in]: visits.map((v) => v.visit_id) };
      }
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
      // Chỉ đơn đã mở cho thợ tự nhận (hệ thống không tự gán được / văn phòng chưa gán).
      const where = { request_status: 'RECEIVED', opened_to_technicians_at: { [Op.ne]: null } };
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
        limit: 200,
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    // ---- Voucher bồi thường / xin lỗi phát vào ví khách của đơn ----
    findActiveVoucherTemplate(codePrefix) {
      return Voucher.findOne({
        ...options,
        attributes: ['voucher_id', 'code_prefix', 'label', 'discount_amount', 'discount_percent', 'max_discount_amount', 'valid_days'],
        where: { code_prefix: codePrefix, is_active: true },
        raw: true,
      });
    },

    async customerIdOfRequest(requestId) {
      const row = await Request.findOne({ ...options, attributes: ['customer_id'], where: { request_id: requestId }, raw: true });
      return row?.customer_id ?? null;
    },

    // Đơn đã được phát mẫu voucher này chưa (mỗi đơn mỗi loại 1 lần).
    async hasIssuedVoucher(requestId, voucherId) {
      return (await CustomerVoucher.count({ ...options, where: { source_request_id: requestId, voucher_id: voucherId } })) > 0;
    },

    async walletCodeExists(code) {
      return (await CustomerVoucher.count({ ...options, where: { voucher_code: code } })) > 0;
    },

    async insertWalletVoucher(fields) {
      const row = await CustomerVoucher.create(fields, { ...options });
      return row.get({ plain: true });
    },

    // Danh mục thợ có chuyên môn (ADMIN gán ở web). Rỗng = chưa gán.
    async technicianCategoryIds(technicianId) {
      const rows = await Specialty.findAll({ ...options, attributes: ['category_id'], where: { technician_id: technicianId }, raw: true });
      return rows.map((r) => String(r.category_id));
    },

    // service_id -> category_id của các dịch vụ trong đơn.
    async serviceCategoryMap(serviceIds) {
      if (!serviceIds.length) return new Map();
      const rows = await Service.findAll({
        ...options, attributes: ['service_id', 'category_id'], where: { service_id: { [Op.in]: serviceIds } }, raw: true,
      });
      return new Map(rows.map((r) => [String(r.service_id), String(r.category_id)]));
    },

    findRequestServiceIds(requestId) {
      return RequestService.findAll({ ...options, attributes: ['service_id'], where: { request_id: requestId }, raw: true })
        .then((rows) => rows.map((r) => String(r.service_id)));
    },

    // Thợ tự nhận đơn đã mở cho thợ (opened_to_technicians_at): dùng chung hàm tạo phân công với hệ thống / văn phòng.
    acceptOpenRequest({ technicianId, requestId }) {
      const note = 'Kỹ thuật viên nhận việc trên ứng dụng Thợ HRMSS';
      return createDispatchRepository(context).createAssignment({
        requestId, technicianId, assignedBy: technicianId, source: 'SELF_ACCEPT', changedBy: technicianId, requireOpen: true,
        note, reason: note,
      });
    },

    // Khóa dòng đơn của phân công TRƯỚC khi khóa phân công: cùng thứ tự với phía khách
    // (service_request -> technician_assignment) để thợ thao tác và khách hủy cùng lúc không bị deadlock.
    async lockRequestOfAssignment(assignmentId) {
      if (!options.transaction) throw new TypeError('Transaction required for row lock');
      const [rows] = await Request.sequelize.query(
        `SELECT sr.request_id
           FROM hrmss.technician_assignment ta
           JOIN hrmss.repair_visit rv ON rv.visit_id = ta.visit_id
           JOIN hrmss.service_request sr ON sr.request_id = rv.request_id
          WHERE ta.assignment_id = :assignmentId
          FOR UPDATE OF sr`,
        { ...options, replacements: { assignmentId } },
      );
      return rows[0]?.request_id ?? null;
    },

    async findJob(assignmentId, { forUpdate = false } = {}) {
      if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
      // Khóa dòng phân công bằng câu riêng rồi mới đọc chi tiết: include dùng separate, nếu gắn lock vào
      // câu chính thì Sequelize gắn "FOR UPDATE OF technician_assignment" cả vào các câu đọc bảng con
      // (không có bảng đó trong FROM) và PostgreSQL báo lỗi. Trước đây cũng chỉ khóa dòng phân công.
      if (forUpdate) {
        const locked = await Assignment.findOne({
          ...options,
          where: { assignment_id: assignmentId },
          attributes: ['assignment_id'],
          lock: Transaction.LOCK.UPDATE,
          raw: true,
        });
        if (!locked) return null;
      }
      const row = await Assignment.findOne({
        ...options,
        where: { assignment_id: assignmentId },
        include: [includeVisit(true)],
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

    // Chỉ bản chẩn đoán của chính thợ trên lượt đến hiện tại.
    findDiagnosis(diagnosisId, visitId, recordedBy) {
      return Diagnosis.findOne({
        ...options,
        where: { diagnosis_id: diagnosisId, visit_id: visitId, recorded_by: recordedBy },
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: Diagnosis } } : {}),
        raw: true,
      });
    },

    async updateDiagnosis(diagnosisId, fields) {
      await Diagnosis.update({ ...fields, updated_at: new Date() }, { ...options, where: { diagnosis_id: diagnosisId } });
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
        const matIds = [...new Set(items.map((it) => it.material_id).filter(Boolean))];
        let validMatIds = new Set();
        if (matIds.length > 0) {
          const existing = await Material.findAll({ ...options, attributes: ['material_id'], where: { material_id: matIds }, raw: true });
          validMatIds = new Set(existing.map((m) => String(m.material_id)));
        }
        const rows = items.map((it) => ({
          quotation_id: quotationId,
          item_type: it.item_type,
          request_service_id: it.request_service_id || null,
          material_id: it.material_id && validMatIds.has(String(it.material_id)) ? it.material_id : null,
          description_snapshot: it.description_snapshot,
          quantity: it.quantity,
          unit_price: it.unit_price,
          is_external_purchase: Boolean(it.external_purchase),
        }));
        await QuotationItem.bulkCreate(rows, { ...options });
      }
      return createdQuote.get({ plain: true });
    },

    // ---- Giới hạn việc, từ chối đơn ----
    // ---- Khu vực làm việc của thợ (user_information.work_area) ----
    findWorkArea(technicianId) {
      return Profile.findOne({ ...options, attributes: ['user_id', 'work_area', 'is_accepting_jobs'], where: { user_id: technicianId }, raw: true });
    },

    // Chuyên môn của chính thợ (loại dịch vụ ADMIN đã gán), kèm tên loại.
    listOwnSpecialties(technicianId) {
      return Specialty.findAll({
        ...options, attributes: ['category_id'], where: { technician_id: technicianId },
        include: [{ model: models.service_category, as: 'category', attributes: ['category_name', 'is_active'], required: true }],
        order: [['category_id', 'ASC']], raw: true, nest: true,
      });
    },

    async updateAvailability(technicianId, isAcceptingJobs) {
      const [count] = await Profile.update({ is_accepting_jobs: isAcceptingJobs }, { ...options, where: { user_id: technicianId }, fields: ['is_accepting_jobs'] });
      return count;
    },

    async updateWorkArea(technicianId, workArea) {
      const [count] = await Profile.update({ work_area: workArea }, { ...options, where: { user_id: technicianId }, fields: ['work_area'] });
      return count;
    },

    // ---- Đánh giá khách dành cho thợ ----
    async reviewStats(technicianId) {
      const { fn, col, literal } = Review.sequelize;
      return Review.findOne({
        ...options,
        attributes: [
          [fn('AVG', col('rating')), 'avg'],
          [fn('COUNT', col('review_id')), 'count'],
          [fn('COUNT', literal('CASE WHEN rating = 5 THEN 1 END')), 'five_star'],
        ],
        where: { technician_id: technicianId },
        raw: true,
      });
    },

    // Chỉ đánh giá gắn với chính thợ này; không trả thông tin cá nhân của khách.
    async listReviews(technicianId, { page, limit }) {
      const { rows, count } = await Review.findAndCountAll({
        ...options,
        attributes: ['review_id', 'request_id', 'rating', 'review_text', 'punctuality_rating', 'attitude_rating', 'expertise_rating', 'created_at'],
        where: { technician_id: technicianId },
        include: [{ model: Request, as: 'request', attributes: ['request_code'], required: false }],
        order: [['created_at', 'DESC'], ['review_id', 'DESC']],
        limit, offset: (page - 1) * limit, raw: true, nest: true,
      });
      return { rows, count };
    },

    // Thợ trả việc: báo giá đang chờ của thợ cũ bị từ chối (như cancelByStaff) để thợ mới không kẹt QUOTATION_PENDING
    // và tác vụ hết hạn báo giá không tự hủy đơn vì báo giá cũ.
    rejectPendingQuotations(requestId, reason) {
      return Quotation.update({ quotation_status: 'REJECTED', rejection_reason: reason },
        { ...options, where: { request_id: requestId, quotation_status: { [Op.in]: ['DRAFT', 'SENT', 'REVISION_REQUESTED'] } } });
    },

    // Khóa dòng đơn đang mở TRƯỚC khi khóa theo thợ: cùng thứ tự với văn phòng giao / hệ thống tự gán (tránh deadlock).
    lockOpenRequest(requestId) {
      return createDispatchRepository(context).findRequest(requestId, { forUpdate: true });
    },

    // Khóa theo thợ (advisory lock, tự nhả khi transaction kết thúc): 2 lần "Nhận" cùng lúc của cùng
    // một thợ chạy lần lượt, nên bước đếm số việc đang giữ không bị vượt giới hạn. Dùng chung khóa với dispatch.
    lockTechnicianForAccept(technicianId) {
      return createDispatchRepository(context).lockTechnician(technicianId);
    },

    countActiveJobs(technicianId) {
      return createDispatchRepository(context).countActiveJobs(technicianId);
    },

    // Lý do chặn thợ tự nhận, tính SAU khi đã khóa theo thợ: đã từ chối / trả đơn này, trùng giờ việc đang giữ.
    async acceptBlockers(technicianId, requestId) {
      const rows = await createDispatchRepository(context).candidateRows(requestId);
      const row = rows.find((r) => String(r.user_id) === String(technicianId));
      return { declined: Boolean(row?.declined), timeConflict: Boolean(row?.time_conflict) };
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
    async lastProgressPercent(visitId) {
      const row = await ProgressUpdate.findOne({
        ...options, attributes: ['progress_percent'], where: { visit_id: visitId },
        order: [['recorded_at', 'DESC'], ['progress_id', 'DESC']], raw: true,
      });
      return row ? Number(row.progress_percent) : 0;
    },

    // Lần nhắc duyệt báo giá gần nhất của đơn (chống spam thông báo cho khách).
    async lastQuoteReminderAt(requestId) {
      const row = await Notification.findOne({
        ...options, attributes: ['created_at'],
        where: { request_id: requestId, notification_type: 'QUOTE_REMINDER' },
        order: [['created_at', 'DESC']], raw: true,
      });
      return row?.created_at ?? null;
    },

    async insertProgress({ visitId, assignmentId, recordedBy, percent, note }) {
      const created = await ProgressUpdate.create(
        { visit_id: visitId, assignment_id: assignmentId, recorded_by: recordedBy, progress_percent: percent, note },
        { ...options },
      );
      return created.get({ plain: true });
    },

    findProgress(progressId, visitId) {
      return ProgressUpdate.findOne({
        ...options,
        where: { progress_id: progressId, visit_id: visitId },
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: ProgressUpdate } } : {}),
        raw: true,
      });
    },

    async updateProgress(progressId, fields) {
      await ProgressUpdate.update(fields, { ...options, where: { progress_id: progressId } });
    },

    async deleteProgress(progressId) {
      await ProgressUpdate.destroy({ ...options, where: { progress_id: progressId } });
    },

    // ---- Các bước thực hiện ----
    findProcedureStep(stepId, requestId) {
      return ProcedureStep.findOne({
        ...options,
        where: { step_id: stepId, request_id: requestId },
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: ProcedureStep } } : {}),
        raw: true,
      });
    },

    async updateProcedureStep(stepId, fields) {
      await ProcedureStep.update(fields, { ...options, where: { step_id: stepId } });
    },

    // Ảnh của lần sửa này do chính thợ tải lên (chặn gắn ảnh của đơn khác vào bước).
    findVisitPhotos(attachmentIds, visitId, uploadedBy) {
      return Attachment.findAll({
        ...options,
        attributes: ['attachment_id'],
        where: { attachment_id: { [Op.in]: attachmentIds }, visit_id: visitId, uploaded_by: uploadedBy },
        raw: true,
      });
    },

    async linkPhotosToStep(attachmentIds, stepId) {
      await Attachment.update({ procedure_step_id: stepId }, { ...options, where: { attachment_id: { [Op.in]: attachmentIds } } });
    },

    countStepPhotos(stepId) {
      return Attachment.count({ ...options, where: { procedure_step_id: stepId } });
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
        {
          quotation_status: 'SENT',
          total_amount: totalAmount,
          sent_at: new Date(),
          customer_decision: null,
          decided_at: null,
          rejection_reason: null,
          revision_note: null,
        },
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
        is_external_purchase: Boolean(it.external_purchase),
      })), { ...options });
    },

    // Dòng báo giá của đúng đơn này (kèm trạng thái báo giá) — để thợ gắn biên lai linh kiện mua ngoài.
    async findQuotationItem(itemId, requestId) {
      const row = await QuotationItem.findOne({
        ...options, where: { quotation_item_id: itemId },
        attributes: ['quotation_item_id', 'is_external_purchase', 'receipt_attachment_id'],
        include: [{ model: Quotation, as: 'quotation', required: true, where: { request_id: requestId },
          attributes: ['quotation_id', 'quotation_status'] }],
        raw: true, nest: true,
      });
      return row ?? null;
    },

    async setQuotationItemReceipt(itemId, attachmentId) {
      await QuotationItem.update({ receipt_attachment_id: attachmentId },
        { ...options, where: { quotation_item_id: itemId, is_external_purchase: true } });
    },

    // Đơn mà thợ đang trên đường tới (đã bấm "đang đến", chưa check-in): nhận vị trí realtime.
    async onTheWayRequestIds(technicianId) {
      const rows = await Assignment.findAll({
        ...options,
        attributes: [],
        where: { technician_id: technicianId, assignment_status: 'ACTIVE', travel_started_at: { [Op.ne]: null }, arrived_at: null },
        include: [{ model: Visit, as: 'visit', attributes: ['request_id'], required: true }],
        raw: true,
        nest: true,
      });
      return rows.map((r) => r.visit.request_id);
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
