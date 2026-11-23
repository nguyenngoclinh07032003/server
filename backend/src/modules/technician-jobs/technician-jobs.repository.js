// Op: toán tử điều kiện WHERE của Sequelize (Op.in, Op.ne, Op.notIn...); Transaction: dùng hằng Transaction.LOCK.UPDATE để khóa dòng.
import { Op, Transaction } from 'sequelize';
// ormContext: lấy bộ model (mỗi model = 1 bảng) và options chứa transaction đang mở, để mọi truy vấn chạy chung 1 giao dịch.
import { ormContext } from '../../db/orm-context.js';
// Repository điều phối (dispatch): dùng lại hàm tạo phân công, khóa đơn, khóa theo thợ, đếm việc — để thợ tự nhận và văn phòng giao dùng chung 1 logic.
import { createDispatchRepository } from '../dispatch/dispatch.repository.js';
// dateRangeWhere: dựng điều kiện lọc theo khoảng ngày from/to (tính theo giờ Việt Nam).
import { dateRangeWhere } from '../../shared/utils/history-filter.js';
// containsLike: điều kiện "chứa chuỗi" không phân biệt hoa thường (ILIKE), đã thoát ký tự % _ do người dùng gõ.
import { containsLike } from '../../shared/utils/sql-like.js';

// Truy vấn việc được giao cho thợ; mọi SQL của phân hệ Technician nằm ở tầng này.
// context: kết nối DB hoặc transaction đang mở do technician-jobs.service truyền vào.
export function createTechnicianJobsRepository(context) {
  // models: các bảng đã khai báo trong Sequelize; options: { transaction } được rải (...options) vào mọi truy vấn bên dưới.
  const { models, options } = ormContext(context);
  // Lấy model của từng bảng trong schema hrmss và đặt tên ngắn cho dễ đọc.
  const {
    // technician_assignment: phân công thợ cho 1 lượt đến (mỗi "việc" của thợ là 1 dòng ở đây).
    technician_assignment: Assignment,
    // repair_visit: lượt thợ đến nhà; service_request: đơn sửa chữa; service_request_service: dòng dịch vụ của đơn.
    repair_visit: Visit,
    service_request: Request,
    service_request_service: RequestService,
    // request_status_history: nhật ký đổi trạng thái đơn.
    request_status_history: History,
    // diagnosis: chẩn đoán; material / material_usage: danh mục vật tư và vật tư thợ đã dùng.
    diagnosis: Diagnosis,
    material: Material,
    material_usage: MaterialUsage,
    // quotation / quotation_item: báo giá và các hạng mục báo giá.
    quotation: Quotation,
    quotation_item: QuotationItem,
    // user_location_state: vị trí GPS của thợ.
    user_location_state: LocationState,
    // open_request_decline: đơn mở mà thợ đã bấm từ chối (để không hiện lại cho thợ đó).
    open_request_decline: Decline,
    // repair_progress_update: các lần báo tiến độ (%).
    repair_progress_update: ProgressUpdate,
    // customer_review: đánh giá khách dành cho thợ; notification: thông báo đã gửi.
    customer_review: Review,
    notification: Notification,
    // user_information: hồ sơ cá nhân (khu vực làm việc, bật/tắt nhận việc).
    user_information: Profile,
    // service: dịch vụ; technician_specialty: chuyên môn (loại dịch vụ) ADMIN gán cho thợ.
    service: Service,
    technician_specialty: Specialty,
    // voucher: mẫu voucher; customer_voucher: voucher đã phát vào ví khách.
    voucher: Voucher,
    customer_voucher: CustomerVoucher,
    // request_procedure_step: các bước thực hiện của đơn; attachment: file / ảnh tải lên.
    request_procedure_step: ProcedureStep,
    attachment: Attachment,
  } = models;

  // Hàm dựng phần include (JOIN) dùng chung: phân công -> lượt đến -> đơn -> các bảng con, để app Thợ có đủ dữ liệu 1 việc.
  // withDetails = true thì kèm thêm báo giá, chẩn đoán, vật tư, tiến độ; false thì chỉ phần cơ bản.
  const includeVisit = (withDetails = true) => ({
    // Nối bảng repair_visit qua quan hệ 'visit'; required: true = INNER JOIN (phân công phải có lượt đến).
    model: Visit,
    as: 'visit',
    required: true,
    // Chỉ lấy các cột lượt đến app Thợ cần: giờ hẹn, kết quả làm, nghiệm thu, chữ ký, xin gia hạn...
    attributes: [
      'visit_id', 'request_id', 'visit_number', 'visit_status',
      'scheduled_start', 'scheduled_end', 'work_performed', 'testing_result', 'handover_result', 'safety_checklist',
      'customer_signature', 'follow_up_reason', 'remaining_work',
      'extension_status', 'extension_requested_at', 'proposed_end', 'extension_reason', 'extension_decided_at', 'extension_decision_notes',
    ],
    include: [
      {
        // Nối tiếp bảng service_request (đơn của lượt đến); INNER JOIN.
        model: Request,
        as: 'request',
        required: true,
        // Cột đơn app Thợ cần: mô tả lỗi, giờ hẹn, địa chỉ + liên hệ đã chụp, đi trễ, bảo hành, tọa độ nhà khách, hạng khách.
        attributes: [
          'request_id', 'request_code', 'request_status', 'problem_description',
          'preferred_time', 'preferred_time_end', 'site_condition', 'preferred_payment_method',
          'service_address_snapshot', 'contact_name_snapshot', 'contact_phone_snapshot',
          'late_minutes', 'late_tier', 'request_type', 'out_of_warranty_at', 'out_of_warranty_reason',
          'service_latitude', 'service_longitude',
          'customer_tier_code', 'warranty_days', 'warranty_start_date', 'warranty_end_date',
        ],
        include: [
          {
            // Các dòng dịch vụ của đơn (LEFT JOIN: không có dòng nào vẫn trả đơn).
            model: RequestService,
            as: 'items',
            required: false,
            attributes: ['request_service_id', 'request_id', 'service_id', 'service_name_snapshot', 'selected_price', 'quantity'],
            // Các bước thực hiện của dòng dịch vụ + id ảnh minh chứng đã gắn vào từng bước.
            include: [{
              model: ProcedureStep,
              as: 'procedure_steps',
              required: false,
              include: [{ model: Attachment, as: 'photos', required: false, attributes: ['attachment_id'] }],
            }],
          },
          // Chỉ khi withDetails: kèm các báo giá của đơn và hạng mục từng báo giá (...[] = không thêm gì).
          ...(withDetails ? [{
            model: Quotation,
            as: 'quotations',
            required: false,
            attributes: [
              'quotation_id', 'request_id', 'quotation_code', 'quotation_type', 'quotation_status',
              'total_amount', 'sent_at', 'customer_decision', 'rejection_reason', 'revision_note',
            ],
            include: [{
              model: QuotationItem,
              as: 'items',
              required: false,
              // Hạng mục: loại, mô tả, số lượng, đơn giá, có mua ngoài không, id biên lai mua ngoài.
              attributes: ['quotation_item_id', 'quotation_id', 'item_type', 'description_snapshot', 'quantity', 'unit_price',
                'is_external_purchase', 'receipt_attachment_id'],
            }],
          }] : []),
        ],
      },
      // Chỉ khi withDetails: kèm chẩn đoán, vật tư đã dùng, tiến độ của lượt đến.
      ...(withDetails ? [
        {
          model: Diagnosis,
          as: 'diagnoses',
          required: false,
          // recorded_by chỉ dùng trong service (chống ghi trùng), mapper không trả ra ngoài.
          attributes: ['diagnosis_id', 'visit_id', 'recorded_by', 'symptoms', 'findings', 'repair_recommendation', 'recorded_at'],
        },
        {
          // Vật tư thợ đã dùng trong lượt đến, kèm tên và đơn vị tính của vật tư.
          model: MaterialUsage,
          as: 'material_usages',
          required: false,
          attributes: ['usage_id', 'visit_id', 'material_id', 'used_quantity', 'notes', 'recorded_at'],
          include: [{
            model: Material,
            as: 'material',
            required: false,
            attributes: ['material_id', 'material_name', 'unit_of_measure'],
          }],
        },
        {
          // Các lần báo tiến độ (%) kèm ghi chú.
          model: ProgressUpdate,
          as: 'progress_updates',
          required: false,
          attributes: ['progress_id', 'visit_id', 'progress_percent', 'note', 'recorded_at'],
        },
      ] : []),
    ],
  });

  // Trả về bộ hàm truy vấn để technician-jobs.service gọi.
  return {
    // Lịch sử việc của thợ: lọc trạng thái phân công, tìm theo mã đơn, khoảng ngày nhận việc (giờ VN).
    async listJobs({ technicianId, status, search = null, from, to, page, limit }) {
      // Điều kiện gốc: chỉ phân công của chính thợ đang đăng nhập.
      const where = { technician_id: technicianId };
      // Lọc theo trạng thái phân công (ACTIVE, COMPLETED...); ALL thì không lọc.
      if (status !== 'ALL') where.assignment_status = status;
      // Dựng điều kiện khoảng ngày từ from/to; không lọc ngày thì nhận null.
      const assigned = dateRangeWhere({ from, to });
      // Có khoảng ngày thì lọc theo thời điểm nhận việc (assigned_at).
      if (assigned) where.assigned_at = assigned;
      // Có từ khóa tìm mã đơn.
      if (search) {
        // Lọc trước visit của các đơn khớp mã: tránh điều kiện cột lồng ($visit.request...$) bị lỗi khi có limit.
        const visits = await Visit.findAll({
          ...options,
          attributes: ['visit_id'],
          // INNER JOIN service_request chỉ để lọc mã đơn chứa từ khóa; attributes: [] = không lấy cột nào của đơn.
          include: [{ model: Request, as: 'request', required: true, attributes: [], where: { request_code: containsLike(search) } }],
          raw: true,
        });
        // Chỉ giữ phân công thuộc các lượt đến vừa tìm được.
        where.visit_id = { [Op.in]: visits.map((v) => v.visit_id) };
      }
      // Lấy 1 trang phân công + đếm tổng số để app chia trang.
      const { rows, count } = await Assignment.findAndCountAll({
        ...options,
        where,
        // Kèm đầy đủ lượt đến, đơn và các bảng con (withDetails = true).
        include: [includeVisit(true)],
        // Việc mới nhất (id lớn) lên trước.
        order: [['assignment_id', 'DESC']],
        // limit = số việc mỗi trang; offset = bỏ qua các việc của trang trước.
        limit,
        offset: (page - 1) * limit,
        // distinct: đếm số phân công khác nhau, không đếm lặp do JOIN.
        distinct: true,
      });
      // Trả danh sách dạng object thuần + tổng số.
      return { items: rows.map((r) => r.get({ plain: true })), total: count };
    },

    // Đơn chờ nhận; bỏ các đơn thợ này đã từ chối (open_request_decline).
    async listOpenRequests(technicianId = null) {
      // Chỉ đơn đã mở cho thợ tự nhận (hệ thống không tự gán được / văn phòng chưa gán).
      const where = { request_status: 'RECEIVED', opened_to_technicians_at: { [Op.ne]: null } };
      // Biết thợ nào đang xem thì loại các đơn thợ đó đã từ chối.
      if (technicianId) {
        // Đọc id các đơn thợ này đã bấm từ chối (bảng open_request_decline).
        const declined = await Decline.findAll({ ...options, attributes: ['request_id'], where: { technician_id: technicianId }, raw: true });
        // Có đơn đã từ chối thì thêm điều kiện request_id KHÔNG nằm trong danh sách đó (Op.notIn).
        if (declined.length) where.request_id = { [Op.notIn]: declined.map((d) => d.request_id) };
      }
      // Đọc các đơn chờ nhận từ service_request.
      const rows = await Request.findAll({
        ...options,
        where,
        // Chỉ cột cần cho thẻ đơn trên app Thợ: mã, mô tả lỗi, giờ hẹn, địa chỉ, liên hệ, ngày tạo.
        attributes: [
          'request_id', 'request_code', 'request_status', 'problem_description',
          'preferred_time', 'service_address_snapshot', 'contact_name_snapshot',
          'contact_phone_snapshot', 'created_at',
        ],
        // Kèm các dòng dịch vụ (tên, giá) của đơn.
        include: [
          {
            model: RequestService,
            as: 'items',
            required: false,
            attributes: ['request_service_id', 'service_id', 'service_name_snapshot', 'selected_price'],
          },
        ],
        // Đơn mới nhất trước; tối đa 200 đơn để danh sách không quá nặng.
        order: [['request_id', 'DESC']],
        limit: 200,
      });
      // Đổi sang object thuần.
      return rows.map((r) => r.get({ plain: true }));
    },

    // ---- Voucher bồi thường / xin lỗi phát vào ví khách của đơn ----
    // Tìm mẫu voucher đang bật theo tiền tố mã (code_prefix), để biết mức giảm và số ngày hiệu lực.
    findActiveVoucherTemplate(codePrefix) {
      return Voucher.findOne({
        ...options,
        // Chỉ cột cần để phát voucher: id, tiền tố, nhãn, số tiền / % giảm, mức giảm tối đa, số ngày hiệu lực.
        attributes: ['voucher_id', 'code_prefix', 'label', 'discount_amount', 'discount_percent', 'max_discount_amount', 'valid_days'],
        // Đúng tiền tố và mẫu còn đang bật.
        where: { code_prefix: codePrefix, is_active: true },
        raw: true,
      });
    },

    // Lấy id khách của đơn (để biết phát voucher vào ví của ai).
    async customerIdOfRequest(requestId) {
      // Đọc đúng 1 cột customer_id của đơn.
      const row = await Request.findOne({ ...options, attributes: ['customer_id'], where: { request_id: requestId }, raw: true });
      // Không thấy đơn thì trả null.
      return row?.customer_id ?? null;
    },

    // Đơn đã được phát mẫu voucher này chưa (mỗi đơn mỗi loại 1 lần).
    async hasIssuedVoucher(requestId, voucherId) {
      // Đếm voucher trong ví khách có nguồn là đơn này và đúng mẫu này; > 0 nghĩa là đã phát rồi.
      return (await CustomerVoucher.count({ ...options, where: { source_request_id: requestId, voucher_id: voucherId } })) > 0;
    },

    // Kiểm tra mã voucher sinh ra đã bị dùng chưa (service sinh mã mới cho tới khi không trùng).
    async walletCodeExists(code) {
      return (await CustomerVoucher.count({ ...options, where: { voucher_code: code } })) > 0;
    },

    // Thêm 1 voucher vào ví khách (bảng customer_voucher); fields do service dựng sẵn.
    async insertWalletVoucher(fields) {
      const row = await CustomerVoucher.create(fields, { ...options });
      // Trả voucher vừa tạo dạng object thuần.
      return row.get({ plain: true });
    },

    // Danh mục thợ có chuyên môn (ADMIN gán ở web). Rỗng = chưa gán.
    async technicianCategoryIds(technicianId) {
      // Đọc các category_id thợ được gán trong bảng technician_specialty.
      const rows = await Specialty.findAll({ ...options, attributes: ['category_id'], where: { technician_id: technicianId }, raw: true });
      // Đổi sang chuỗi để so sánh với id ở chỗ khác không bị lệch kiểu số / chuỗi.
      return rows.map((r) => String(r.category_id));
    },

    // service_id -> category_id của các dịch vụ trong đơn.
    async serviceCategoryMap(serviceIds) {
      // Không có dịch vụ nào thì trả bảng tra rỗng, khỏi truy vấn.
      if (!serviceIds.length) return new Map();
      // Đọc loại (category_id) của từng dịch vụ trong danh sách.
      const rows = await Service.findAll({
        ...options, attributes: ['service_id', 'category_id'], where: { service_id: { [Op.in]: serviceIds } }, raw: true,
      });
      // Dựng bảng tra service_id -> category_id (đều đổi sang chuỗi).
      return new Map(rows.map((r) => [String(r.service_id), String(r.category_id)]));
    },

    // Danh sách service_id có trong đơn (dạng chuỗi), để xét thợ có đúng chuyên môn không.
    findRequestServiceIds(requestId) {
      return RequestService.findAll({ ...options, attributes: ['service_id'], where: { request_id: requestId }, raw: true })
        .then((rows) => rows.map((r) => String(r.service_id)));
    },

    // Thợ tự nhận đơn đã mở cho thợ (opened_to_technicians_at): dùng chung hàm tạo phân công với hệ thống / văn phòng.
    acceptOpenRequest({ technicianId, requestId }) {
      // Ghi chú lưu vào phân công và lý do trong lịch sử trạng thái.
      const note = 'Kỹ thuật viên nhận việc trên ứng dụng Thợ HRMSS';
      // Gọi hàm tạo phân công của dispatch: thợ tự giao cho chính mình (source SELF_ACCEPT);
      // requireOpen: true = đơn phải đang mở cho thợ nhận, không thì không tạo (trả null).
      return createDispatchRepository(context).createAssignment({
        requestId, technicianId, assignedBy: technicianId, source: 'SELF_ACCEPT', changedBy: technicianId, requireOpen: true,
        note, reason: note,
      });
    },

    // Khóa dòng đơn của phân công TRƯỚC khi khóa phân công: cùng thứ tự với phía khách
    // (service_request -> technician_assignment) để thợ thao tác và khách hủy cùng lúc không bị deadlock.
    async lockRequestOfAssignment(assignmentId) {
      // Khóa dòng chỉ có tác dụng trong transaction; thiếu thì báo lỗi ngay.
      if (!options.transaction) throw new TypeError('Transaction required for row lock');
      // SQL thuần: đi từ phân công -> lượt đến -> đơn, rồi FOR UPDATE OF sr = chỉ khóa dòng đơn (service_request).
      // :assignmentId là tham số an toàn (replacements), không nối chuỗi.
      const [rows] = await Request.sequelize.query(
        `SELECT sr.request_id
           FROM hrmss.technician_assignment ta
           JOIN hrmss.repair_visit rv ON rv.visit_id = ta.visit_id
           JOIN hrmss.service_request sr ON sr.request_id = rv.request_id
          WHERE ta.assignment_id = :assignmentId
          FOR UPDATE OF sr`,
        { ...options, replacements: { assignmentId } },
      );
      // Trả id đơn đã khóa; không có phân công thì null.
      return rows[0]?.request_id ?? null;
    },

    // Đọc 1 việc (phân công) kèm toàn bộ lượt đến, đơn và bảng con.
    // forUpdate = true: khóa dòng phân công để đọc rồi sửa an toàn khi nhiều thao tác cùng lúc.
    async findJob(assignmentId, { forUpdate = false } = {}) {
      // Muốn khóa mà không có transaction thì báo lỗi ngay.
      if (forUpdate && !options.transaction) throw new TypeError('Transaction required for row lock');
      // Đọc bảng technician_assignment.
      const row = await Assignment.findOne({
        ...options,
        // Đúng phân công cần tìm.
        where: { assignment_id: assignmentId },
        // Kèm đầy đủ chi tiết (withDetails = true).
        include: [includeVisit(true)],
        // forUpdate: FOR UPDATE OF technician_assignment = chỉ khóa dòng phân công, không khóa các bảng JOIN.
        ...(forUpdate ? { lock: { level: Transaction.LOCK.UPDATE, of: Assignment } } : {}),
      });
      // Có thì trả object thuần, không có thì null.
      return row ? row.get({ plain: true }) : null;
    },

    // Cập nhật các cột của 1 lượt đến (repair_visit); fields do service chọn (vd. visit_status, work_performed...).
    async updateVisit(visitId, fields) {
      await Visit.update(fields, { ...options, where: { visit_id: visitId } });
    },

    // Cập nhật các cột của 1 phân công (technician_assignment); vd. giờ bắt đầu đi, giờ đến, trạng thái.
    async updateAssignment(assignmentId, fields) {
      await Assignment.update(fields, { ...options, where: { assignment_id: assignmentId } });
    },

    // Đổi trạng thái đơn và ghi lịch sử cùng lúc: from = trạng thái cũ, to = trạng thái mới, changedBy = người đổi.
    async changeRequestStatus({ requestId, from, to, changedBy, reason }) {
      // Ghi trạng thái mới vào service_request.
      await Request.update({ request_status: to }, { ...options, where: { request_id: requestId } });
      // Thêm 1 dòng vào request_status_history để sau này xem lại ai đổi, khi nào, vì sao.
      await History.create(
        { request_id: requestId, changed_by: changedBy, previous_status: from, new_status: to, reason },
        { ...options },
      );
    },

    // Lưu chẩn đoán thợ ghi tại hiện trường: triệu chứng, kết luận, hướng sửa (bảng diagnosis).
    async insertDiagnosis({ visitId, recordedBy, symptoms, findings, recommendation }) {
      // recorded_by = id thợ ghi; recommendation (tên tham số) được lưu vào cột repair_recommendation.
      const created = await Diagnosis.create(
        { visit_id: visitId, recorded_by: recordedBy, symptoms, findings, repair_recommendation: recommendation },
        { ...options },
      );
      // Trả chẩn đoán vừa lưu dạng object thuần.
      return created.get({ plain: true });
    },

    // Chỉ bản chẩn đoán của chính thợ trên lượt đến hiện tại.
    findDiagnosis(diagnosisId, visitId, recordedBy) {
      return Diagnosis.findOne({
        ...options,
        // Điều kiện 3 lớp: đúng id chẩn đoán, đúng lượt đến, đúng thợ đã ghi (chống sửa chẩn đoán của người khác).
        where: { diagnosis_id: diagnosisId, visit_id: visitId, recorded_by: recordedBy },
        // Đang trong transaction thì khóa dòng chẩn đoán (FOR UPDATE) để sửa an toàn; không có transaction thì đọc bình thường.
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: Diagnosis } } : {}),
        raw: true,
      });
    },

    // Sửa chẩn đoán; tự ghi updated_at = bây giờ để biết lần sửa cuối.
    async updateDiagnosis(diagnosisId, fields) {
      await Diagnosis.update({ ...fields, updated_at: new Date() }, { ...options, where: { diagnosis_id: diagnosisId } });
    },

    // Danh mục vật tư (bảng material) cho thợ chọn khi ghi vật tư đã dùng.
    async listMaterials() {
      return Material.findAll({
        ...options,
        // Xếp theo id tăng dần cho thứ tự ổn định.
        order: [['material_id', 'ASC']],
        raw: true,
      });
    },

    // Tìm 1 vật tư theo id (kiểm tra vật tư thợ chọn có tồn tại không).
    async findMaterialById(materialId) {
      return Material.findOne({
        ...options,
        where: { material_id: materialId },
        raw: true,
      });
    },

    // Ghi vật tư thợ đã dùng trong lượt đến (bảng material_usage).
    async insertMaterialUsage({ visitId, materialId, recordedBy, usedQuantity, notes }) {
      // Thêm 1 dòng: lượt đến, vật tư, thợ ghi, số lượng đã dùng, ghi chú.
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
      // Trả dòng vừa tạo dạng object thuần.
      return created.get({ plain: true });
    },

    // Thợ tạo báo giá mới gửi khách: 1 dòng quotation (trạng thái SENT) + các dòng hạng mục quotation_item.
    async insertQuotation({ requestId, createdBy, quotationCode, quotationType, totalAmount, items }) {
      // Thêm báo giá: mã, đơn, thợ tạo, loại báo giá, trạng thái SENT (đã gửi khách), tổng tiền, thời điểm gửi.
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
      // Lấy id báo giá vừa được DB cấp, để gắn vào từng hạng mục.
      const quotationId = createdQuote.quotation_id;

      // Có hạng mục thì ghi hạng mục.
      if (items && items.length > 0) {
        // Gom các material_id app gửi lên (bỏ rỗng, bỏ trùng nhờ Set).
        const matIds = [...new Set(items.map((it) => it.material_id).filter(Boolean))];
        // Tập id vật tư có thật trong DB; mặc định rỗng, dùng let vì sẽ gán lại.
        let validMatIds = new Set();
        // Có material_id thì kiểm tra trong bảng material.
        if (matIds.length > 0) {
          // Đọc các vật tư có id nằm trong danh sách (truyền mảng vào where = điều kiện IN).
          const existing = await Material.findAll({ ...options, attributes: ['material_id'], where: { material_id: matIds }, raw: true });
          // Lưu lại id hợp lệ (dạng chuỗi) để tra nhanh.
          validMatIds = new Set(existing.map((m) => String(m.material_id)));
        }
        // Chuyển mỗi hạng mục thành 1 dòng quotation_item.
        const rows = items.map((it) => ({
          quotation_id: quotationId,
          item_type: it.item_type,
          request_service_id: it.request_service_id || null,
          // material_id chỉ giữ nếu vật tư có thật; id lạ thì lưu null (tránh lỗi khóa ngoại).
          material_id: it.material_id && validMatIds.has(String(it.material_id)) ? it.material_id : null,
          description_snapshot: it.description_snapshot,
          quantity: it.quantity,
          unit_price: it.unit_price,
          // Ép về true/false: hạng mục có phải linh kiện thợ mua ngoài không.
          is_external_purchase: Boolean(it.external_purchase),
        }));
        // Ghi một lượt tất cả hạng mục.
        await QuotationItem.bulkCreate(rows, { ...options });
      }
      // Trả báo giá vừa tạo dạng object thuần.
      return createdQuote.get({ plain: true });
    },

    // ---- Giới hạn việc, từ chối đơn ----
    // ---- Khu vực làm việc của thợ (user_information.work_area) ----
    // Đọc khu vực làm việc và trạng thái bật/tắt nhận việc của thợ (bảng user_information).
    findWorkArea(technicianId) {
      return Profile.findOne({ ...options, attributes: ['user_id', 'work_area', 'is_accepting_jobs'], where: { user_id: technicianId }, raw: true });
    },

    // Chuyên môn của chính thợ (loại dịch vụ ADMIN đã gán), kèm tên loại.
    listOwnSpecialties(technicianId) {
      // Đọc technician_specialty của thợ; INNER JOIN service_category để lấy tên loại và loại còn bật không.
      // Sắp theo category_id; nest: gom cột bảng nối thành category: { category_name, is_active }.
      return Specialty.findAll({
        ...options, attributes: ['category_id'], where: { technician_id: technicianId },
        include: [{ model: models.service_category, as: 'category', attributes: ['category_name', 'is_active'], required: true }],
        order: [['category_id', 'ASC']], raw: true, nest: true,
      });
    },

    // Thợ bật / tắt nhận việc mới (cột is_accepting_jobs).
    async updateAvailability(technicianId, isAcceptingJobs) {
      // fields: ['is_accepting_jobs'] = chỉ cho phép ghi đúng 1 cột này; count = số dòng đã sửa.
      const [count] = await Profile.update({ is_accepting_jobs: isAcceptingJobs }, { ...options, where: { user_id: technicianId }, fields: ['is_accepting_jobs'] });
      // 0 = không tìm thấy hồ sơ thợ.
      return count;
    },

    // Thợ đổi khu vực làm việc (cột work_area).
    async updateWorkArea(technicianId, workArea) {
      // Chỉ ghi đúng cột work_area của chính thợ; count = số dòng đã sửa.
      const [count] = await Profile.update({ work_area: workArea }, { ...options, where: { user_id: technicianId }, fields: ['work_area'] });
      return count;
    },

    // ---- Đánh giá khách dành cho thợ ----
    // Thống kê đánh giá của thợ: điểm trung bình, tổng lượt, số lượt 5 sao (1 dòng tổng hợp).
    async reviewStats(technicianId) {
      // Hàm dựng SQL của Sequelize: fn = hàm SQL (AVG, COUNT), col = tên cột, literal = đoạn SQL viết sẵn.
      const { fn, col, literal } = Review.sequelize;
      return Review.findOne({
        ...options,
        // AVG(rating) = điểm trung bình; COUNT(review_id) = tổng lượt; COUNT(CASE WHEN rating = 5) = số lượt 5 sao.
        attributes: [
          [fn('AVG', col('rating')), 'avg'],
          [fn('COUNT', col('review_id')), 'count'],
          [fn('COUNT', literal('CASE WHEN rating = 5 THEN 1 END')), 'five_star'],
        ],
        // Chỉ đánh giá dành cho thợ này.
        where: { technician_id: technicianId },
        raw: true,
      });
    },

    // Chỉ đánh giá gắn với chính thợ này; không trả thông tin cá nhân của khách.
    async listReviews(technicianId, { page, limit }) {
      // Lấy 1 trang đánh giá + đếm tổng số để app chia trang.
      const { rows, count } = await Review.findAndCountAll({
        ...options,
        // Chỉ cột nội dung đánh giá (không có customer_id) để không lộ khách là ai.
        attributes: ['review_id', 'request_id', 'rating', 'review_text', 'punctuality_rating', 'attitude_rating', 'expertise_rating', 'created_at'],
        where: { technician_id: technicianId },
        // Kèm mã đơn để thợ biết đánh giá thuộc đơn nào (LEFT JOIN service_request).
        include: [{ model: Request, as: 'request', attributes: ['request_code'], required: false }],
        // Mới nhất trước; cùng thời điểm thì id lớn trước.
        order: [['created_at', 'DESC'], ['review_id', 'DESC']],
        // limit/offset để chia trang; raw + nest trả object thuần có request: { request_code }.
        limit, offset: (page - 1) * limit, raw: true, nest: true,
      });
      // Trả các dòng và tổng số.
      return { rows, count };
    },

    // Thợ trả việc: báo giá đang chờ của thợ cũ bị từ chối (như cancelByStaff) để thợ mới không kẹt QUOTATION_PENDING
    // và tác vụ hết hạn báo giá không tự hủy đơn vì báo giá cũ.
    rejectPendingQuotations(requestId, reason) {
      // Đổi các báo giá của đơn đang ở DRAFT / SENT / REVISION_REQUESTED sang REJECTED, ghi lý do.
      return Quotation.update({ quotation_status: 'REJECTED', rejection_reason: reason },
        { ...options, where: { request_id: requestId, quotation_status: { [Op.in]: ['DRAFT', 'SENT', 'REVISION_REQUESTED'] } } });
    },

    // Khóa dòng đơn đang mở TRƯỚC khi khóa theo thợ: cùng thứ tự với văn phòng giao / hệ thống tự gán (tránh deadlock).
    lockOpenRequest(requestId) {
      // Dùng hàm đọc đơn của dispatch với forUpdate: true (SELECT ... FOR UPDATE trên service_request).
      return createDispatchRepository(context).findRequest(requestId, { forUpdate: true });
    },

    // Khóa theo thợ (advisory lock, tự nhả khi transaction kết thúc): 2 lần "Nhận" cùng lúc của cùng
    // một thợ chạy lần lượt, nên bước đếm số việc đang giữ không bị vượt giới hạn. Dùng chung khóa với dispatch.
    lockTechnicianForAccept(technicianId) {
      return createDispatchRepository(context).lockTechnician(technicianId);
    },

    // Đếm số việc ACTIVE thợ đang giữ (để chặn nhận quá giới hạn); dùng lại hàm của dispatch.
    countActiveJobs(technicianId) {
      return createDispatchRepository(context).countActiveJobs(technicianId);
    },

    // Lý do chặn thợ tự nhận, tính SAU khi đã khóa theo thợ: đã từ chối / trả đơn này, trùng giờ việc đang giữ.
    async acceptBlockers(technicianId, requestId) {
      // Lấy danh sách thợ ứng viên của đơn (kèm cờ declined, time_conflict) từ truy vấn chung của dispatch.
      const rows = await createDispatchRepository(context).candidateRows(requestId);
      // Tìm dòng của chính thợ đang bấm "Nhận" (so dạng chuỗi để không lệch kiểu).
      const row = rows.find((r) => String(r.user_id) === String(technicianId));
      // Không thấy dòng thì 2 cờ là false; ép Boolean cho chắc chắn true/false.
      return { declined: Boolean(row?.declined), timeConflict: Boolean(row?.time_conflict) };
    },

    // Đọc trạng thái hiện tại của đơn (chỉ id và request_status).
    findRequestStatus(requestId) {
      return Request.findOne({ ...options, attributes: ['request_id', 'request_status'], where: { request_id: requestId }, raw: true });
    },

    // Ghi nhận thợ từ chối / trả đơn (bảng open_request_decline) để đơn không hiện lại cho thợ đó.
    async insertDecline({ requestId, technicianId, reason }) {
      // bulkCreate với ignoreDuplicates: true = nếu thợ đã từ chối đơn này rồi thì bỏ qua, không báo lỗi trùng.
      await Decline.bulkCreate(
        [{ request_id: requestId, technician_id: technicianId, reason: reason ?? null }],
        { ...options, ignoreDuplicates: true },
      );
    },

    // Cập nhật các cột của đơn (service_request); fields do service chọn.
    async updateRequest(requestId, fields) {
      await Request.update(fields, { ...options, where: { request_id: requestId } });
    },

    // ---- Tiến độ & vật tư ----
    // % tiến độ gần nhất thợ đã báo cho lượt đến; service dùng làm % mặc định khi app báo tiến độ mà không gửi % (giữ nguyên % cũ).
    async lastProgressPercent(visitId) {
      // Lấy 1 dòng repair_progress_update mới nhất (theo thời điểm ghi, rồi theo id) của lượt đến; chỉ cần cột %.
      const row = await ProgressUpdate.findOne({
        ...options, attributes: ['progress_percent'], where: { visit_id: visitId },
        order: [['recorded_at', 'DESC'], ['progress_id', 'DESC']], raw: true,
      });
      // Có thì đổi sang số; chưa báo lần nào thì coi là 0%.
      return row ? Number(row.progress_percent) : 0;
    },

    // Lần nhắc duyệt báo giá gần nhất của đơn (chống spam thông báo cho khách).
    async lastQuoteReminderAt(requestId) {
      // Thông báo loại QUOTE_REMINDER mới nhất của đơn (bảng notification); chỉ lấy thời điểm tạo.
      const row = await Notification.findOne({
        ...options, attributes: ['created_at'],
        where: { request_id: requestId, notification_type: 'QUOTE_REMINDER' },
        order: [['created_at', 'DESC']], raw: true,
      });
      // Chưa từng nhắc thì null.
      return row?.created_at ?? null;
    },

    // Ghi 1 lần báo tiến độ: lượt đến, phân công, thợ ghi, % tiến độ, ghi chú (bảng repair_progress_update).
    async insertProgress({ visitId, assignmentId, recordedBy, percent, note }) {
      const created = await ProgressUpdate.create(
        { visit_id: visitId, assignment_id: assignmentId, recorded_by: recordedBy, progress_percent: percent, note },
        { ...options },
      );
      // Trả dòng vừa tạo dạng object thuần.
      return created.get({ plain: true });
    },

    // Tìm 1 lần báo tiến độ, phải thuộc đúng lượt đến (chống sửa tiến độ của việc khác).
    findProgress(progressId, visitId) {
      return ProgressUpdate.findOne({
        ...options,
        where: { progress_id: progressId, visit_id: visitId },
        // Đang trong transaction thì khóa dòng (FOR UPDATE) để sửa / xóa an toàn.
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: ProgressUpdate } } : {}),
        raw: true,
      });
    },

    // Sửa 1 lần báo tiến độ (fields do service chọn).
    async updateProgress(progressId, fields) {
      await ProgressUpdate.update(fields, { ...options, where: { progress_id: progressId } });
    },

    // Xóa 1 lần báo tiến độ (DELETE theo progress_id).
    async deleteProgress(progressId) {
      await ProgressUpdate.destroy({ ...options, where: { progress_id: progressId } });
    },

    // ---- Các bước thực hiện ----
    // Tìm 1 bước thực hiện, phải thuộc đúng đơn này (chống sửa bước của đơn khác).
    findProcedureStep(stepId, requestId) {
      return ProcedureStep.findOne({
        ...options,
        where: { step_id: stepId, request_id: requestId },
        // Đang trong transaction thì khóa dòng bước (FOR UPDATE) để cập nhật an toàn.
        ...(options.transaction ? { lock: { level: Transaction.LOCK.UPDATE, of: ProcedureStep } } : {}),
        raw: true,
      });
    },

    // Cập nhật 1 bước thực hiện (service truyền: step_status, measurements = số đo, checked_items = mục đã tích, note).
    async updateProcedureStep(stepId, fields) {
      await ProcedureStep.update(fields, { ...options, where: { step_id: stepId } });
    },

    // Ảnh của lần sửa này do chính thợ tải lên (chặn gắn ảnh của đơn khác vào bước).
    findVisitPhotos(attachmentIds, visitId, uploadedBy) {
      return Attachment.findAll({
        ...options,
        attributes: ['attachment_id'],
        // id ảnh nằm trong danh sách app gửi VÀ thuộc lượt đến này VÀ do chính thợ này tải lên.
        where: { attachment_id: { [Op.in]: attachmentIds }, visit_id: visitId, uploaded_by: uploadedBy },
        raw: true,
      });
    },

    // Gắn các ảnh (bảng attachment) vào 1 bước thực hiện bằng cách ghi procedure_step_id.
    async linkPhotosToStep(attachmentIds, stepId) {
      await Attachment.update({ procedure_step_id: stepId }, { ...options, where: { attachment_id: { [Op.in]: attachmentIds } } });
    },

    // Đếm số ảnh đã gắn vào bước (bước bắt chụp ảnh mà chưa có ảnh thì không cho hoàn thành).
    countStepPhotos(stepId) {
      return Attachment.count({ ...options, where: { procedure_step_id: stepId } });
    },

    // Tìm 1 dòng vật tư đã dùng, phải thuộc đúng lượt đến (chống sửa vật tư của việc khác).
    findMaterialUsage(usageId, visitId) {
      return MaterialUsage.findOne({ ...options, where: { usage_id: usageId, visit_id: visitId }, raw: true });
    },

    // Sửa 1 dòng vật tư đã dùng (số lượng, ghi chú...).
    async updateMaterialUsage(usageId, fields) {
      await MaterialUsage.update(fields, { ...options, where: { usage_id: usageId } });
    },

    // Xóa 1 dòng vật tư đã dùng.
    async deleteMaterialUsage(usageId) {
      await MaterialUsage.destroy({ ...options, where: { usage_id: usageId } });
    },

    // Báo giá INITIAL bị khách yêu cầu báo giá lại: thay hạng mục và gửi lại chính báo giá đó
    // (mỗi đơn chỉ 1 báo giá INITIAL - ux_quotation_one_initial).
    async reviseQuotation({ quotationId, totalAmount, items }) {
      // Đưa báo giá về SENT với tổng tiền mới, giờ gửi mới; xóa quyết định / lý do / ghi chú cũ của khách.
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
        // Chỉ khi báo giá đang REVISION_REQUESTED (khách đã yêu cầu báo lại).
        { ...options, where: { quotation_id: quotationId, quotation_status: 'REVISION_REQUESTED' } },
      );
      // Xóa toàn bộ hạng mục cũ của báo giá.
      await QuotationItem.destroy({ ...options, where: { quotation_id: quotationId } });
      // Ghi lại một lượt các hạng mục mới (cột giống insertQuotation).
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
      // Đọc quotation_item theo id, INNER JOIN quotation có request_id = đơn này (hạng mục đơn khác sẽ không tìm thấy).
      const row = await QuotationItem.findOne({
        ...options, where: { quotation_item_id: itemId },
        attributes: ['quotation_item_id', 'is_external_purchase', 'receipt_attachment_id'],
        include: [{ model: Quotation, as: 'quotation', required: true, where: { request_id: requestId },
          attributes: ['quotation_id', 'quotation_status'] }],
        raw: true, nest: true,
      });
      // Không thấy thì null.
      return row ?? null;
    },

    // Gắn ảnh biên lai (receipt_attachment_id) vào hạng mục; chỉ hạng mục mua ngoài (is_external_purchase) mới được gắn.
    async setQuotationItemReceipt(itemId, attachmentId) {
      await QuotationItem.update({ receipt_attachment_id: attachmentId },
        { ...options, where: { quotation_item_id: itemId, is_external_purchase: true } });
    },

    // Đơn mà thợ đang trên đường tới (đã bấm "đang đến", chưa check-in): nhận vị trí realtime.
    async onTheWayRequestIds(technicianId) {
      const rows = await Assignment.findAll({
        ...options,
        // attributes: [] = không lấy cột nào của phân công, chỉ cần request_id từ bảng nối.
        attributes: [],
        // Phân công của thợ, đang ACTIVE, đã bắt đầu đi (travel_started_at khác null), chưa đến nơi (arrived_at null).
        where: { technician_id: technicianId, assignment_status: 'ACTIVE', travel_started_at: { [Op.ne]: null }, arrived_at: null },
        // INNER JOIN repair_visit để lấy request_id của lượt đến.
        include: [{ model: Visit, as: 'visit', attributes: ['request_id'], required: true }],
        raw: true,
        nest: true,
      });
      // Rút ra mảng id đơn.
      return rows.map((r) => r.visit.request_id);
    },

    // Lưu vị trí GPS mới nhất của thợ (bảng user_location_state, mỗi thợ 1 dòng).
    async upsertTechnicianLocation({ technicianId, latitude, longitude, accuracy, sharingEnabled }) {
      // Thời điểm hiện tại, dùng cho giờ ghi / giờ nhận vị trí.
      const now = new Date();
      // Phiên chia sẻ vị trí hết hạn sau 12 giờ (12 * 3600 * 1000 mili-giây).
      const expiresAt = new Date(now.getTime() + 12 * 3600 * 1000);
      // Thợ có bật chia sẻ vị trí không (ép về true/false).
      const isEnabled = Boolean(sharingEnabled);
      // upsert = có dòng của thợ rồi thì cập nhật, chưa có thì thêm mới.
      // Tắt chia sẻ thì xóa tọa độ (null) để khách không thấy vị trí cũ.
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
      // Trả lại cho app trạng thái vừa lưu (tọa độ đổi sang số, thời gian dạng chuỗi ISO).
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
