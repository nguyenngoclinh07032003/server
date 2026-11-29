import { Op, QueryTypes, Transaction } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { createDispatchRepository } from '../dispatch/dispatch.repository.js';
import { evaluateCandidate, INELIGIBLE } from '../dispatch/dispatch.policy.js';
import { createMaterialWarrantyRepository } from '../material-warranties/material-warranties.repository.js';
import { materialWarrantyDays } from '../material-warranties/material-warranties.policy.js';
import { dateRangeWhere } from '../../shared/utils/history-filter.js';
import { containsLike } from '../../shared/utils/sql-like.js';

// Repository của app Thợ: mọi truy vấn DB cho việc được giao cho thợ đều nằm ở đây.
// context = client / transaction đang dùng; truyền transaction thì mọi hàm bên dưới chạy trong transaction đó.
export function createTechnicianJobsRepository(context) {
  const { models, options, database } = ormContext(context);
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

  // Cấu hình include dùng chung: phân công -> lượt đến (visit) -> đơn -> dịch vụ + các bước thực hiện.
  // withDetails = true thì lấy thêm báo giá, chẩn đoán, vật tư đã dùng, tiến độ (nặng hơn).
  // Lưu ý: visit và request là required (INNER JOIN) -> phân công không có visit/đơn sẽ không được trả về.
  const includeVisit = (withDetails = true, separateCollections = false) => ({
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
          'late_minutes', 'late_tier', 'request_type', 'out_of_warranty_at', 'out_of_warranty_reason', 'warranty_kind',
          'service_latitude', 'service_longitude',
          'customer_tier_code', 'warranty_days', 'warranty_start_date', 'warranty_end_date',
        ],
        include: [
          {
            model: RequestService,
            as: 'items',
            required: false,
            ...(separateCollections ? { separate: true, order: [['request_service_id', 'ASC']] } : {}),
            attributes: ['request_service_id', 'request_id', 'service_id', 'service_name_snapshot', 'selected_price', 'quantity'],
            // Các bước thực hiện của dòng dịch vụ + id ảnh minh chứng đã gắn vào từng bước;
            // danh mục của dịch vụ để mỗi thợ trong đội chỉ thấy quy trình phần mình làm.
            include: [{
              model: ProcedureStep,
              as: 'procedure_steps',
              required: false,
              ...(separateCollections ? { separate: true, order: [['step_no', 'ASC']] } : {}),
              include: [{ model: Attachment, as: 'photos', required: false, attributes: ['attachment_id'] }],
            }, { model: Service, as: 'service', required: false, attributes: ['category_id'] }],
          },
          ...(withDetails ? [{
            model: Quotation,
            as: 'quotations',
            required: false,
            ...(separateCollections ? { separate: true, order: [['quotation_id', 'ASC']] } : {}),
            attributes: [
              'quotation_id', 'request_id', 'quotation_code', 'quotation_type', 'quotation_status',
              'total_amount', 'sent_at', 'customer_decision', 'rejection_reason', 'revision_note',
            ],
            include: [{
              model: QuotationItem,
              as: 'items',
              required: false,
              ...(separateCollections ? { separate: true, order: [['quotation_item_id', 'ASC']] } : {}),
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
          required: false,
          ...(separateCollections ? { separate: true, order: [['diagnosis_id', 'ASC']] } : {}),
          // recorded_by chỉ để service kiểm tra ai ghi chẩn đoán; mapper không trả cột này cho app.
          attributes: ['diagnosis_id', 'visit_id', 'recorded_by', 'symptoms', 'findings', 'repair_recommendation', 'recorded_at'],
        },
        {
          model: MaterialUsage,
          as: 'material_usages',
          required: false,
          ...(separateCollections ? { separate: true, order: [['usage_id', 'ASC']] } : {}),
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
          required: false,
          ...(separateCollections ? { separate: true, order: [['progress_id', 'ASC']] } : {}),
          attributes: ['progress_id', 'visit_id', 'progress_percent', 'note', 'recorded_at'],
        },
      ] : []),
    ],
  });

  // Lưu các hạng mục báo giá (từ service) thành dòng quotation_item; dùng chung cho tạo mới và báo giá lại.
  // material_id không có trong danh mục vật tư thì đặt về null (không báo lỗi), tránh lỗi khóa ngoại -> 500.
  // Dòng có bảo hành linh kiện (vật tư HRMSS có material.warranty_days, hoặc linh kiện mua ngoài thợ nhập số ngày)
  // tạo kèm dòng material_warranty PENDING; kích hoạt khi nghiệm thu PASSED. Linh kiện mua ngoài được tự sinh
  // mã bảo hành BHLK-<mã đơn>[-n].
  async function insertQuotationItems(quotationId, requestId, items) {
    const matIds = [...new Set(items.map((it) => it.material_id).filter(Boolean))];
    const materials = new Map();
    if (matIds.length > 0) {
      const existing = await Material.findAll({ ...options, attributes: ['material_id', 'warranty_days'], where: { material_id: matIds }, raw: true });
      for (const m of existing) materials.set(String(m.material_id), m);
    }
    const created = await QuotationItem.bulkCreate(items.map((it) => ({
      quotation_id: quotationId,
      item_type: it.item_type,
      request_service_id: it.request_service_id || null,
      material_id: it.material_id && materials.has(String(it.material_id)) ? it.material_id : null,
      description_snapshot: it.description_snapshot,
      quantity: it.quantity,
      unit_price: it.unit_price,
      is_external_purchase: Boolean(it.external_purchase),
    })), { ...options, returning: true });
    const warranties = created.flatMap((row, i) => {
      const it = items[i];
      const materialId = row.get('material_id');
      const days = materialWarrantyDays(it, materialId ? materials.get(String(materialId)) : null);
      return days ? [{
        request_id: requestId, quotation_item_id: row.get('quotation_item_id'), material_id: materialId ?? null,
        serial_number: it.serial_number ?? null,
        external_warranty_code: it.external_purchase ? it.external_warranty_code ?? null : null,
        warranty_code: null,
        warranty_days: days,
        external: Boolean(it.external_purchase),
      }] : [];
    });
    const warrantyRepo = createMaterialWarrantyRepository(context);
    const external = warranties.filter((w) => w.external);
    const codes = await warrantyRepo.nextPartCodes(requestId, external.length);
    external.forEach((w, i) => { w.warranty_code = codes[i]; });
    await warrantyRepo.insertPending(warranties.map(({ external: _, ...w }) => w));
  }

  return {
    // Danh sách việc của thợ (có phân trang): lọc theo trạng thái phân công ('ALL' = không lọc),
    // tìm theo mã đơn, và khoảng ngày nhận việc (giờ VN). Trả { items, total }.
    async listJobs({ technicianId, status, search = null, from, to, page, limit }) {
      const where = { technician_id: technicianId };
      if (status !== 'ALL') where.assignment_status = status;
      const assigned = dateRangeWhere({ from, to });
      if (assigned) where.assigned_at = assigned;
      if (search) {
        // Tìm trước các visit có mã đơn khớp, rồi lọc theo visit_id.
        // Không đặt điều kiện thẳng vào bảng lồng ($visit.request...$) vì Sequelize sinh SQL lỗi khi có limit.
        const visits = await Visit.findAll({
          ...options,
          attributes: ['visit_id'],
          include: [{ model: Request, as: 'request', required: true, attributes: [], where: { request_code: containsLike(search) } }],
          raw: true,
        });
        where.visit_id = { [Op.in]: visits.map((v) => v.visit_id) };
      }
      // Đếm riêng trên technician_assignment: không cần JOIN visit/request để tính total,
      // vì các FK này bảo đảm mỗi assignment có đúng một visit và request.
      // Các collection 1:N được tải theo lô trong includeVisit(..., true), tránh nhân dòng JOIN.
      const [rows, count] = await Promise.all([
        Assignment.findAll({
          ...options,
          where,
          include: [includeVisit(true, true)],
          order: [['assignment_id', 'DESC']],
          limit,
          offset: (page - 1) * limit,
        }),
        Assignment.count({ ...options, where }),
      ]);
      const items = rows.map((r) => r.get({ plain: true }));
      // Thợ chính: danh mục đang giao cho thợ phụ của lượt đến, như findJob (trước đây danh sách thiếu bước này nên
      // job.procedure của thợ chính hiện cả phần của thợ phụ). Một câu cho cả trang, không gọi theo từng việc.
      const leadVisitIds = [...new Set(items.filter((j) => j.assignment_role === 'LEAD').map((j) => String(j.visit_id)))];
      if (leadVisitIds.length) {
        const supports = await Assignment.findAll({
          ...options, raw: true, attributes: ['visit_id', 'support_category_ids'],
          where: { visit_id: { [Op.in]: leadVisitIds }, assignment_role: 'SUPPORT', assignment_status: { [Op.ne]: 'CANCELLED' } },
        });
        const byVisit = new Map();
        for (const s of supports) {
          const key = String(s.visit_id);
          byVisit.set(key, [...(byVisit.get(key) ?? []), ...(s.support_category_ids ?? []).map(String)]);
        }
        for (const job of items) {
          if (job.assignment_role === 'LEAD') job.team_support_category_ids = byVisit.get(String(job.visit_id)) ?? [];
        }
      }
      return { items, total: count };
    },

    // Danh sách đơn đang chờ thợ tự nhận (tối đa 200, mới nhất trước).
    // Có technicianId thì ẩn các đơn thợ này đã từ chối / trả lại. Việc lọc theo chuyên môn làm ở service.
    // Ca AVAILABLE chưa kết thúc của thợ (để ẩn đơn mở có giờ hẹn ngoài ca).
    listAvailableShifts(technicianId) {
      return models.technician_shift.findAll({
        ...options, attributes: ['starts_at', 'ends_at'], raw: true,
        where: { technician_id: technicianId, shift_status: 'AVAILABLE', ends_at: { [Op.gt]: new Date() } },
      });
    },

    // Vị trí đang chia sẻ của thợ kèm tuổi (giây, tính trong DB vì mốc thời gian lưu theo UTC); null = không có vị trí.
    async findTechnicianLocation(technicianId) {
      const [row] = await database.query(`SELECT latitude, longitude,
          EXTRACT(EPOCH FROM ((now() AT TIME ZONE 'UTC') - location_recorded_at)) AS age_s
        FROM hrmss.user_location_state
        WHERE user_id = :technicianId AND location_sharing_enabled AND latitude IS NOT NULL AND location_recorded_at IS NOT NULL
          AND (location_session_expires_at IS NULL OR location_session_expires_at > (now() AT TIME ZONE 'UTC'))`,
      { ...options, replacements: { technicianId: String(technicianId) }, type: QueryTypes.SELECT });
      return row ?? null;
    },

    async listOpenRequests(technicianId = null) {
      // Chỉ lấy đơn đã "mở cho thợ" (opened_to_technicians_at có giá trị): hệ thống không tự gán được
      // hoặc văn phòng chưa gán, nên đẩy ra cho thợ tự nhận.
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
          'contact_phone_snapshot', 'created_at', 'service_latitude', 'service_longitude',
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
    // Lấy mẫu voucher đang bật theo tiền tố mã (vd. mẫu xin lỗi khi thợ trả việc). null = chưa có / đã tắt.
    findActiveVoucherTemplate(codePrefix) {
      return Voucher.findOne({
        ...options,
        attributes: ['voucher_id', 'code_prefix', 'label', 'discount_amount', 'discount_percent', 'max_discount_amount', 'valid_days'],
        where: { code_prefix: codePrefix, is_active: true },
        raw: true,
      });
    },

    // Khách hàng (customer_id) của đơn; null nếu không tìm thấy đơn.
    async customerIdOfRequest(requestId) {
      const row = await Request.findOne({ ...options, attributes: ['customer_id'], where: { request_id: requestId }, raw: true });
      return row?.customer_id ?? null;
    },

    // Đơn này đã phát voucher loại này cho khách chưa? Mỗi đơn chỉ được phát mỗi loại 1 lần.
    async hasIssuedVoucher(requestId, voucherId) {
      return (await CustomerVoucher.count({ ...options, where: { source_request_id: requestId, voucher_id: voucherId } })) > 0;
    },

    // Mã voucher trong ví đã có ai dùng chưa (service gọi khi sinh mã ngẫu nhiên để tránh trùng).
    async walletCodeExists(code) {
      return (await CustomerVoucher.count({ ...options, where: { voucher_code: code } })) > 0;
    },

    // Thêm 1 voucher vào ví khách; trả lại dòng vừa tạo.
    async insertWalletVoucher(fields) {
      const row = await CustomerVoucher.create(fields, { ...options });
      return row.get({ plain: true });
    },

    // Id các loại dịch vụ thợ có chuyên môn (ADMIN gán ở web), dạng chuỗi. Mảng rỗng = thợ chưa được gán chuyên môn.
    async technicianCategoryIds(technicianId) {
      const rows = await Specialty.findAll({ ...options, attributes: ['category_id'], where: { technician_id: technicianId }, raw: true });
      return rows.map((r) => String(r.category_id));
    },

    // Trả Map { service_id -> category_id } (key/value đều là chuỗi) để biết mỗi dịch vụ thuộc loại nào.
    async serviceCategoryMap(serviceIds) {
      if (!serviceIds.length) return new Map();
      const rows = await Service.findAll({
        ...options, attributes: ['service_id', 'category_id'], where: { service_id: { [Op.in]: serviceIds } }, raw: true,
      });
      return new Map(rows.map((r) => [String(r.service_id), String(r.category_id)]));
    },

    // Id các dịch vụ khách đặt trong đơn (dạng chuỗi); dùng để kiểm tra đơn có hợp chuyên môn của thợ không.
    findRequestServiceIds(requestId) {
      return RequestService.findAll({ ...options, attributes: ['service_id'], where: { request_id: requestId }, raw: true })
        .then((rows) => rows.map((r) => String(r.service_id)));
    },

    // Thợ bấm "Nhận" một đơn đang mở: tạo phân công bằng đúng hàm mà hệ thống / văn phòng dùng khi giao việc.
    // requireOpen: true -> nếu đơn không còn mở (đã có người nhận / đã hủy) thì không tạo được.
    acceptOpenRequest({ technicianId, requestId }) {
      const note = 'Kỹ thuật viên nhận việc trên ứng dụng Thợ HRMSS';
      return createDispatchRepository(context).createAssignment({
        requestId, technicianId, assignedBy: technicianId, source: 'SELF_ACCEPT', changedBy: technicianId, requireOpen: true,
        note, reason: note,
      });
    },

    // Khóa dòng đơn (service_request) của phân công này; trả request_id hoặc null. Bắt buộc chạy trong transaction.
    // Phải gọi TRƯỚC findJob(..., { forUpdate: true }): phía khách (vd. hủy đơn) cũng khóa đơn trước rồi mới khóa phân công.
    // Hai bên khóa cùng thứ tự thì thợ thao tác và khách hủy cùng lúc chỉ phải chờ nhau, không bị deadlock.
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

    // Lấy đầy đủ 1 việc (phân công + lượt đến + đơn + báo giá, chẩn đoán, vật tư, tiến độ). null = không có.
    // forUpdate: khóa dòng phân công (chỉ bảng phân công, không khóa các bảng JOIN); cần transaction.
    async findJob(assignmentId, { forUpdate = false } = {}) {
      if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
      // Khóa dòng phân công bằng câu riêng rồi mới đọc chi tiết: các danh sách con đọc bằng truy vấn riêng (separate),
      // nếu gắn lock vào câu chính thì Sequelize gắn cả "FOR UPDATE OF technician_assignment" vào các câu đọc bảng con
      // (không có bảng đó trong FROM) -> PostgreSQL báo lỗi. Như trước, chỉ khóa dòng phân công.
      if (forUpdate) {
        const locked = await Assignment.findOne({
          ...options, attributes: ['assignment_id'], where: { assignment_id: assignmentId }, raw: true,
          lock: { level: Transaction.LOCK.UPDATE, of: Assignment },
        });
        if (!locked) return null;
      }
      // Danh sách con (dịch vụ, bước, báo giá, chẩn đoán, vật tư, tiến độ) đọc theo lô như danh sách việc:
      // JOIN chung nhân số dòng của mọi bảng con với nhau (một việc nhiều dịch vụ x bước x báo giá... ra hàng nghìn dòng).
      const row = await Assignment.findOne({
        ...options,
        where: { assignment_id: assignmentId },
        include: [includeVisit(true, true)],
      });
      if (!row) return null;
      const job = row.get({ plain: true });
      // Thợ chính: danh mục đang giao cho thợ phụ của lượt đến (đang làm hoặc đã báo xong; bị gỡ thì phần đó về thợ chính).
      if (job.assignment_role === 'LEAD') {
        const supports = await Assignment.findAll({
          ...options, raw: true, attributes: ['support_category_ids'],
          where: { visit_id: job.visit_id, assignment_role: 'SUPPORT', assignment_status: { [Op.ne]: 'CANCELLED' } },
        });
        job.team_support_category_ids = supports.flatMap((s) => (s.support_category_ids ?? []).map(String));
      }
      return job;
    },

    // Cập nhật các cột của lượt đến (kết quả sửa, chữ ký, gia hạn...).
    async updateVisit(visitId, fields) {
      await Visit.update(fields, { ...options, where: { visit_id: visitId } });
    },

    // Cập nhật các cột của phân công (trạng thái, giờ bắt đầu đi, giờ đến...).
    async updateAssignment(assignmentId, fields) {
      await Assignment.update(fields, { ...options, where: { assignment_id: assignmentId } });
    },

    // Thợ chính nộp biên bản: kết thúc (ENDED + completed_at) mọi thợ phụ còn ACTIVE của lượt đến.
    async endSupportsOfVisit(visitId) {
      await Assignment.update(
        { assignment_status: 'ENDED', completed_at: new Date() },
        { ...options, where: { visit_id: visitId, assignment_role: 'SUPPORT', assignment_status: 'ACTIVE' } },
      );
    },

    // Thợ chính đang làm lượt đến (ACTIVE); null nếu không có.
    findLeadOfVisit(visitId) {
      return Assignment.findOne({
        ...options, attributes: ['assignment_id', 'technician_id'],
        where: { visit_id: visitId, assignment_role: 'LEAD', assignment_status: 'ACTIVE' }, raw: true,
      });
    },

    // Đổi trạng thái đơn và ghi 1 dòng lịch sử (from -> to, ai đổi, lý do).
    // Lưu ý: hàm KHÔNG kiểm tra trạng thái hiện tại có đúng là `from` không — service phải tự kiểm tra trước.
    async changeRequestStatus({ requestId, from, to, changedBy, reason }) {
      await Request.update({ request_status: to }, { ...options, where: { request_id: requestId } });
      await History.create(
        { request_id: requestId, changed_by: changedBy, previous_status: from, new_status: to, reason },
        { ...options },
      );
    },

    // Thêm bản chẩn đoán (triệu chứng, nguyên nhân, đề xuất sửa) cho lượt đến; trả dòng vừa tạo.
    async insertDiagnosis({ visitId, recordedBy, symptoms, findings, recommendation }) {
      const created = await Diagnosis.create(
        { visit_id: visitId, recorded_by: recordedBy, symptoms, findings, repair_recommendation: recommendation },
        { ...options },
      );
      return created.get({ plain: true });
    },

    // Tìm bản chẩn đoán, chỉ khi nó thuộc lượt đến này VÀ do chính thợ này ghi (thợ không sửa được bản của người khác).
    // Đang trong transaction thì khóa luôn dòng đó để sửa an toàn.
    findDiagnosis(diagnosisId, visitId, recordedBy) {
      return Diagnosis.findOne({
        ...options,
        where: { diagnosis_id: diagnosisId, visit_id: visitId, recorded_by: recordedBy },
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: Diagnosis } } : {}),
        raw: true,
      });
    },

    // Sửa bản chẩn đoán; tự đặt updated_at = bây giờ.
    async updateDiagnosis(diagnosisId, fields) {
      await Diagnosis.update({ ...fields, updated_at: new Date() }, { ...options, where: { diagnosis_id: diagnosisId } });
    },

    // Toàn bộ danh mục vật tư (không phân trang, sắp theo id).
    async listMaterials() {
      return Material.findAll({
        ...options,
        order: [['material_id', 'ASC']],
        raw: true,
      });
    },

    // 1 vật tư theo id; null = không tồn tại.
    async findMaterialById(materialId) {
      return Material.findOne({
        ...options,
        where: { material_id: materialId },
        raw: true,
      });
    },

    // Ghi 1 lần thợ dùng vật tư trong lượt đến (số lượng, ghi chú); trả dòng vừa tạo.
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

    // Tạo báo giá mới kèm các dòng hạng mục; báo giá ở trạng thái SENT ngay (gửi khách luôn, không qua nháp).
    // Lưu ý: dòng nào có material_id không tồn tại thì bị đặt về null (lặng lẽ, không báo lỗi).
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
        await insertQuotationItems(quotationId, requestId, items);
      }
      return createdQuote.get({ plain: true });
    },

    // ---- Hồ sơ làm việc của thợ (user_information: khu vực, bật/tắt nhận việc) ----
    // Khu vực làm việc + trạng thái có đang nhận việc không của thợ.
    findWorkArea(technicianId) {
      return Profile.findOne({ ...options, attributes: ['user_id', 'work_area', 'is_accepting_jobs'], where: { user_id: technicianId }, raw: true });
    },

    // Chuyên môn của chính thợ (các loại dịch vụ ADMIN đã gán), kèm tên loại và loại đó còn bật không.
    listOwnSpecialties(technicianId) {
      return Specialty.findAll({
        ...options, attributes: ['category_id'], where: { technician_id: technicianId },
        include: [{ model: models.service_category, as: 'category', attributes: ['category_name', 'is_active'], required: true }],
        order: [['category_id', 'ASC']], raw: true, nest: true,
      });
    },

    // Thợ bật/tắt "đang nhận việc". Trả số dòng đã sửa (0 = thợ chưa có hồ sơ user_information).
    async updateAvailability(technicianId, isAcceptingJobs) {
      const [count] = await Profile.update({ is_accepting_jobs: isAcceptingJobs }, { ...options, where: { user_id: technicianId }, fields: ['is_accepting_jobs'] });
      return count;
    },

    // Đổi khu vực làm việc của thợ. Trả số dòng đã sửa (0 = thợ chưa có hồ sơ user_information).
    async updateWorkArea(technicianId, workArea) {
      const [count] = await Profile.update({ work_area: workArea }, { ...options, where: { user_id: technicianId }, fields: ['work_area'] });
      return count;
    },

    // ---- Đánh giá khách dành cho thợ ----
    // Thống kê đánh giá của thợ: điểm trung bình, tổng số, số lượt 5 sao.
    // Lưu ý: Postgres trả các số này dạng chuỗi, avg = null khi chưa có đánh giá — service tự đổi sang số.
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

    // Danh sách đánh giá của thợ (mới nhất trước, có phân trang), kèm mã đơn.
    // Chỉ lấy đánh giá của chính thợ này và không lấy thông tin cá nhân của khách.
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

    // ---- Nhận / từ chối / trả đơn ----
    // Khi thợ trả việc: chuyển mọi báo giá còn đang chờ (DRAFT / SENT / REVISION_REQUESTED) của đơn sang REJECTED
    // (giống cancelByStaff). Lý do: báo giá cũ còn treo thì thợ mới nhận đơn bị kẹt chờ báo giá,
    // và tác vụ tự động "báo giá hết hạn" có thể hủy luôn đơn vì báo giá cũ đó.
    rejectPendingQuotations(requestId, reason) {
      return Quotation.update({ quotation_status: 'REJECTED', rejection_reason: reason },
        { ...options, where: { request_id: requestId, quotation_status: { [Op.in]: ['DRAFT', 'SENT', 'REVISION_REQUESTED'] } } });
    },

    // Khóa dòng đơn thợ muốn nhận (trả luôn đơn đó). Phải gọi TRƯỚC lockTechnicianForAccept:
    // văn phòng giao việc / hệ thống tự gán cũng khóa đơn trước rồi mới khóa thợ, cùng thứ tự thì không deadlock.
    lockOpenRequest(requestId) {
      return createDispatchRepository(context).findRequest(requestId, { forUpdate: true });
    },

    // Khóa theo thợ (advisory lock của Postgres, tự nhả khi transaction kết thúc; cần transaction).
    // Mục đích: nếu cùng 1 thợ bấm "Nhận" 2 đơn cùng lúc thì 2 yêu cầu phải chạy lần lượt,
    // nhờ vậy bước đếm số việc đang giữ luôn đúng và không vượt giới hạn. Dùng chung khóa với dispatch.
    lockTechnicianForAccept(technicianId) {
      return createDispatchRepository(context).lockTechnician(technicianId);
    },

    // Số việc thợ đang giữ (phân công ACTIVE). Chỉ chính xác khi đã gọi lockTechnicianForAccept trước.
    countActiveJobs(technicianId) {
      return createDispatchRepository(context).countActiveJobs(technicianId);
    },

    // Kiểm tra thợ có bị chặn nhận đơn này không. Trả { declined, timeConflict }:
    // declined = thợ đã từ chối / trả đơn này trước đó; timeConflict = trùng khung giờ với việc thợ đang giữ;
    // noLocation / tooFar = luật bán kính 20 km của dispatch (đơn có tọa độ mà thợ không có vị trí mới / ở quá xa).
    // Gọi SAU khi đã khóa theo thợ, để kết quả không bị thay đổi bởi lần "Nhận" khác chạy song song.
    async acceptBlockers(technicianId, requestId) {
      const rows = await createDispatchRepository(context).candidateRows(requestId);
      const row = rows.find((r) => String(r.user_id) === String(technicianId));
      const reasons = row ? evaluateCandidate(row).reasons : [];
      return {
        declined: Boolean(row?.declined), timeConflict: Boolean(row?.time_conflict), noShift: row?.on_shift === false,
        noLocation: reasons.includes(INELIGIBLE.NO_LOCATION), tooFar: reasons.includes(INELIGIBLE.TOO_FAR),
      };
    },

    // Chỉ lấy id + trạng thái của đơn (truy vấn nhẹ); null = không có đơn.
    findRequestStatus(requestId) {
      return Request.findOne({ ...options, attributes: ['request_id', 'request_status'], where: { request_id: requestId }, raw: true });
    },

    // Ghi nhận thợ từ chối / trả đơn này (để sau không hiện lại và không cho nhận lại).
    // Đã có bản ghi rồi thì bỏ qua (ignoreDuplicates), gọi nhiều lần không lỗi.
    async insertDecline({ requestId, technicianId, reason }) {
      await Decline.bulkCreate(
        [{ request_id: requestId, technician_id: technicianId, reason: reason ?? null }],
        { ...options, ignoreDuplicates: true },
      );
    },

    // Cập nhật các cột của đơn. Lưu ý: đổi trạng thái đơn thì dùng changeRequestStatus để có lịch sử.
    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    // ---- Tiến độ & vật tư ----
    // % tiến độ mới nhất của lượt đến; chưa cập nhật lần nào thì trả 0.
    async lastProgressPercent(visitId) {
      const row = await ProgressUpdate.findOne({
        ...options, attributes: ['progress_percent'], where: { visit_id: visitId },
        order: [['recorded_at', 'DESC'], ['progress_id', 'DESC']], raw: true,
      });
      return row ? Number(row.progress_percent) : 0;
    },

    // Thời điểm gần nhất đã nhắc khách duyệt báo giá của đơn (null = chưa nhắc lần nào).
    // Service dùng để chặn thợ bấm nhắc liên tục, tránh spam thông báo cho khách.
    async lastQuoteReminderAt(requestId) {
      const row = await Notification.findOne({
        ...options, attributes: ['created_at'],
        where: { request_id: requestId, notification_type: 'QUOTE_REMINDER' },
        order: [['created_at', 'DESC']], raw: true,
      });
      return row?.created_at ?? null;
    },

    // Thêm 1 lần cập nhật tiến độ (% + ghi chú); trả dòng vừa tạo.
    async insertProgress({ visitId, assignmentId, recordedBy, percent, note }) {
      const created = await ProgressUpdate.create(
        { visit_id: visitId, assignment_id: assignmentId, recorded_by: recordedBy, progress_percent: percent, note },
        { ...options },
      );
      return created.get({ plain: true });
    },

    // Tìm 1 cập nhật tiến độ, chỉ khi nó thuộc đúng lượt đến này (chặn sửa/xóa của đơn khác).
    // Đang trong transaction thì khóa luôn dòng đó.
    findProgress(progressId, visitId) {
      return ProgressUpdate.findOne({
        ...options,
        where: { progress_id: progressId, visit_id: visitId },
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: ProgressUpdate } } : {}),
        raw: true,
      });
    },

    // Sửa 1 cập nhật tiến độ (gọi findProgress trước để kiểm tra quyền).
    async updateProgress(progressId, fields) {
      await ProgressUpdate.update(fields, { ...options, where: { progress_id: progressId } });
    },

    // Xóa 1 cập nhật tiến độ (gọi findProgress trước để kiểm tra quyền).
    async deleteProgress(progressId) {
      await ProgressUpdate.destroy({ ...options, where: { progress_id: progressId } });
    },

    // ---- Các bước thực hiện ----
    // Tìm 1 bước thực hiện, chỉ khi nó thuộc đúng đơn này. Đang trong transaction thì khóa luôn dòng đó.
    findProcedureStep(stepId, requestId) {
      return ProcedureStep.findOne({
        ...options,
        where: { step_id: stepId, request_id: requestId },
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: ProcedureStep } } : {}),
        raw: true,
      });
    },

    // Cập nhật 1 bước thực hiện (vd. đánh dấu đã xong).
    async updateProcedureStep(stepId, fields) {
      await ProcedureStep.update(fields, { ...options, where: { step_id: stepId } });
    },

    // Trong danh sách ảnh gửi lên, lấy ra những ảnh thuộc lượt đến này VÀ do chính thợ tải lên.
    // Service so số lượng trả về với số gửi lên để chặn gắn ảnh của đơn khác / người khác vào bước.
    findVisitPhotos(attachmentIds, visitId, uploadedBy) {
      return Attachment.findAll({
        ...options,
        attributes: ['attachment_id'],
        where: { attachment_id: { [Op.in]: attachmentIds }, visit_id: visitId, uploaded_by: uploadedBy },
        raw: true,
      });
    },

    // Khách của đơn có tài khoản app không (đơn hotline có thể là khách chưa có tài khoản, user_id NULL).
    async customerHasAppAccount(requestId) {
      const row = await Request.findOne({
        ...options, attributes: ['request_id'], where: { request_id: requestId },
        include: [{ model: models.customer, as: 'customer', required: false, attributes: ['user_id'] }],
      });
      return row?.customer?.user_id != null;
    },

    // Đánh dấu ảnh là giấy tờ (DOCUMENT), vd. ảnh báo giá có chữ ký khách. Phải gọi findVisitPhotos trước.
    async markDocumentPhotos(attachmentIds) {
      await Attachment.update({ evidence_type: 'DOCUMENT' }, { ...options, where: { attachment_id: { [Op.in]: attachmentIds } } });
    },

    // Ghi khách đồng ý báo giá tại chỗ bằng chữ ký (decision_method SIGNATURE), người ghi nhận là thợ.
    async recordOnSiteApproval(quotationId, requestId, technicianId) {
      await Quotation.update({
        quotation_status: 'APPROVED', customer_decision: 'APPROVED', decided_at: new Date(),
        decision_method: 'SIGNATURE', decision_recorded_by: technicianId, rejection_reason: null,
      }, { ...options, where: { quotation_id: quotationId, request_id: requestId, quotation_status: 'SENT' } });
    },

    // Gắn các ảnh vào 1 bước thực hiện. Lưu ý: hàm không tự kiểm tra quyền, phải gọi findVisitPhotos trước.
    async linkPhotosToStep(attachmentIds, stepId) {
      await Attachment.update({ procedure_step_id: stepId }, { ...options, where: { attachment_id: { [Op.in]: attachmentIds } } });
    },

    // Số ảnh minh chứng đã gắn vào bước.
    countStepPhotos(stepId) {
      return Attachment.count({ ...options, where: { procedure_step_id: stepId } });
    },

    // Tìm 1 dòng vật tư đã dùng, chỉ khi nó thuộc đúng lượt đến này (chặn sửa/xóa của đơn khác).
    findMaterialUsage(usageId, visitId) {
      return MaterialUsage.findOne({ ...options, where: { usage_id: usageId, visit_id: visitId }, raw: true });
    },

    // Sửa 1 dòng vật tư đã dùng (gọi findMaterialUsage trước để kiểm tra quyền).
    async updateMaterialUsage(usageId, fields) {
      await MaterialUsage.update(fields, { ...options, where: { usage_id: usageId } });
    },

    // Xóa 1 dòng vật tư đã dùng (gọi findMaterialUsage trước để kiểm tra quyền).
    async deleteMaterialUsage(usageId) {
      await MaterialUsage.destroy({ ...options, where: { usage_id: usageId } });
    },

    // Khách bấm "yêu cầu báo giá lại": sửa và gửi lại CHÍNH báo giá đó, không tạo báo giá mới
    // (mỗi đơn chỉ được 1 báo giá INITIAL — ràng buộc ux_quotation_one_initial).
    // Cách làm: đưa báo giá về SENT, xóa lựa chọn cũ của khách, xóa hết hạng mục cũ rồi thêm lại hạng mục mới.
    // Lưu ý: chỉ đổi trạng thái khi báo giá đang REVISION_REQUESTED, nhưng phần xóa/thêm hạng mục thì chạy luôn
    // -> service phải chắc chắn báo giá đang ở REVISION_REQUESTED trước khi gọi.
    // Giống insertQuotation: dòng có material_id không tồn tại thì bị đặt về null.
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
      // Xóa hạng mục cũ kéo theo dòng bảo hành PENDING của chúng (ON DELETE CASCADE).
      await QuotationItem.destroy({ ...options, where: { quotation_id: quotationId } });
      const { request_id: requestId } = await Quotation.findOne({ ...options, where: { quotation_id: quotationId }, attributes: ['request_id'], raw: true });
      await insertQuotationItems(quotationId, requestId, items);
    },

    // Tìm 1 dòng báo giá, chỉ khi nó thuộc báo giá của đúng đơn này; kèm trạng thái báo giá.
    // Dùng khi thợ gắn ảnh biên lai cho linh kiện mua ngoài. null = không thấy / không thuộc đơn này.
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

    // Gắn ảnh biên lai vào dòng báo giá. Chỉ có tác dụng với dòng mua ngoài (is_external_purchase = true).
    async setQuotationItemReceipt(itemId, attachmentId) {
      await QuotationItem.update({ receipt_attachment_id: attachmentId },
        { ...options, where: { quotation_item_id: itemId, is_external_purchase: true } });
    },

    // Id các đơn thợ đang trên đường tới (đã bấm "đang đến" nhưng chưa check-in).
    // Khách của các đơn này sẽ nhận vị trí realtime của thợ.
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

    // Lưu vị trí hiện tại của thợ (mỗi thợ 1 dòng: chưa có thì thêm, có rồi thì ghi đè).
    // Tắt chia sẻ vị trí -> xóa tọa độ (null), không giữ lại vị trí cũ.
    // Phiên chia sẻ hết hạn sau 12 giờ kể từ lần gửi gần nhất.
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
