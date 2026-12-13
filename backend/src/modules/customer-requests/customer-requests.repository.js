import { Op, QueryTypes } from 'sequelize';
import { ormContext } from '../../db/orm-context.js';
import { dateRangeWhere } from '../../shared/utils/history-filter.js';
import { likePattern } from '../../shared/utils/sql-like.js';

// Cột sổ địa chỉ trả về cho service (kèm tọa độ do app gửi - schema PHẦN 20).
const ADDRESS_FIELDS = [
  'address_id', 'customer_id', 'address_text', 'contact_name', 'contact_phone', 'is_default', 'ward_code', 'latitude', 'longitude',
];

// Đọc bảng con dạng JSON mà vẫn giữ đúng kiểu như truy vấn ORM thường (pg tự đổi kiểu):
// BIGINT / DECIMAL ép ::text trong SQL (pg trả chuỗi), cột DATE (timestamp không múi giờ, lưu theo UTC) đổi lại thành Date.
// Tên cột lấy từ model (định nghĩa trong code, không phải dữ liệu người dùng) nên ghép vào SQL được.
const TEXT_TYPES = new Set(['BIGINT', 'DECIMAL']);
const columnsOf = (model, alias) => Object.keys(model.rawAttributes).map((name) => `${alias}."${name}"`).join(', ');
function rowJson(model, alias) {
  const casts = Object.entries(model.rawAttributes).filter(([, a]) => TEXT_TYPES.has(a.type.key))
    .map(([name]) => `'${name}', ${alias}."${name}"::text`);
  return `(to_jsonb(${alias}) || jsonb_build_object(${casts.join(', ')}))`;
}
// Object thường đúng tập cột của model (như get({ plain: true })), kèm các danh sách con.
function fromJson(model, json, children = {}) {
  const row = {};
  for (const [name, a] of Object.entries(model.rawAttributes)) {
    const value = json[name] ?? null;
    row[name] = value !== null && a.type.key === 'DATE' ? new Date(`${value}Z`) : value;
  }
  return Object.assign(row, children);
}

// Câu SQL chi tiết đơn: 1 lượt gọi DB thay vì 9 (đơn + 7 bảng con + chẩn đoán); PostgreSQL gom bảng con thành JSON.
// Đo 14/12/2026 (TC-PERF-003): Node tốn CPU chủ yếu ở Sequelize dựng include, không phải ở PostgreSQL.
// Thứ tự giống bản ORM cũ: dịch vụ -> bước, lượt đến, lịch sử, báo giá -> dòng -> bảo hành linh kiện (kể cả REPLACED / VOID).
const detailSqlCache = new WeakMap();
function detailSql(m) {
  if (detailSqlCache.has(m)) return detailSqlCache.get(m);
  const list = (json, from, order) => `(SELECT COALESCE(jsonb_agg(${json} ORDER BY ${order}), '[]'::jsonb) FROM ${from})`;
  const sql = `
    SELECT ${columnsOf(m.service_request, 'r')},
      ${list(`${rowJson(m.service_request_service, 's')} || jsonb_build_object('procedure_steps', ${list(rowJson(m.request_procedure_step, 'p'),
        'hrmss.request_procedure_step p WHERE p.request_service_id = s.request_service_id', 'p.step_no, p.step_id')})`,
        'hrmss.service_request_service s WHERE s.request_id = r.request_id', 's.request_service_id')} AS items,
      ${list(rowJson(m.repair_visit, 'v'), 'hrmss.repair_visit v WHERE v.request_id = r.request_id', 'v.visit_number')} AS visits,
      ${list(rowJson(m.request_status_history, 'h'), 'hrmss.request_status_history h WHERE h.request_id = r.request_id', 'h.history_id')} AS status_history,
      ${list(`${rowJson(m.quotation, 'q')} || jsonb_build_object('items', ${list(
        `${rowJson(m.quotation_item, 'i')} || jsonb_build_object('warranties', ${list(rowJson(m.material_warranty, 'w'),
          'hrmss.material_warranty w WHERE w.quotation_item_id = i.quotation_item_id', 'w.material_warranty_id')})`,
        'hrmss.quotation_item i WHERE i.quotation_id = q.quotation_id', 'i.quotation_item_id')})`,
        'hrmss.quotation q WHERE q.request_id = r.request_id', 'q.quotation_id')} AS quotations,
      (SELECT ${rowJson(m.customer_review, 'rv')} FROM hrmss.customer_review rv WHERE rv.request_id = r.request_id) AS review,
      ${list(`jsonb_build_object('diagnosis_id', d.diagnosis_id::text, 'symptoms', d.symptoms, 'findings', d.findings,
        'repair_recommendation', d.repair_recommendation, 'recorded_at', d.recorded_at, 'visit', jsonb_build_object('visit_number', dv.visit_number::text))`,
        'hrmss.diagnosis d JOIN hrmss.repair_visit dv ON dv.visit_id = d.visit_id WHERE dv.request_id = r.request_id',
        'dv.visit_number, d.recorded_at, d.diagnosis_id')} AS diagnoses
    FROM hrmss.service_request r
    WHERE r.request_id = $requestId AND ($customerId::bigint IS NULL OR r.customer_id = $customerId)`;
  detailSqlCache.set(m, sql);
  return sql;
}

// Repository đơn của khách: sổ địa chỉ, đặt / hủy / sửa đơn, báo giá, theo dõi thợ, đánh giá, điểm thưởng.
// Lưu ý: context là client/transaction; các thao tác ghi nhiều bảng phải được service gọi trong withTransaction.
export function createCustomerRequestsRepository(context) {
  const { models, database, options } = ormContext(context);
  const {
    customer: Customer,
    service_address: ServiceAddress,
    service_request: ServiceRequest,
    service_request_service: RequestService,
    service: Service,
    repair_visit: RepairVisit,
    request_status_history: StatusHistory,
    quotation: Quotation,
    quotation_item: QuotationItem,
    material_warranty: MaterialWarranty,
    customer_review: CustomerReview,
    user_information: Profile,
    user_account: Account,
    technician_assignment: Assignment,
    user_location_state: LocationState,
    repair_progress_update: ProgressUpdate,
    loyalty_point_transaction: PointTxn,
    service_procedure_step: ProcedureTemplate,
    request_procedure_step: ProcedureStep,
    diagnosis: Diagnosis,
  } = models;

  // Đóng mọi phân công còn ACTIVE của đơn (khách hủy / từ chối báo giá) để thợ không thao tác tiếp.
  async function endActiveAssignments(requestId, reason) {
    const visits = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
    if (!visits.length) return;
    await Assignment.update(
      { assignment_status: 'CANCELLED', ended_at: new Date(), end_reason: reason },
      { ...options, where: { visit_id: { [Op.in]: visits.map((v) => v.visit_id) }, assignment_status: 'ACTIVE' } },
    );
  }

  // Sao chép quy trình mẫu (service_procedure_step) vào từng dòng dịch vụ của đơn mới.
  async function copyProcedureSteps(requestId, lines) {
    const lineOf = new Map(lines.map((l) => [String(l.service_id), l.request_service_id]));
    const templates = await ProcedureTemplate.findAll({
      ...options,
      where: { service_id: { [Op.in]: [...lineOf.keys()] } },
      order: [['service_id', 'ASC'], ['step_no', 'ASC']],
      raw: true,
    });
    if (!templates.length) return;
    await ProcedureStep.bulkCreate(templates.map((t) => ({
      request_id: requestId,
      request_service_id: lineOf.get(String(t.service_id)),
      step_no: t.step_no,
      title: t.title,
      items: t.items,
      require_photo: t.require_photo,
      is_required: t.is_required,
    })), { ...options });
  }

  return {
    // Tài khoản đã xác thực email chưa (điều kiện để đặt đơn).
    // Lỗi DB không được nuốt: đang trong transaction đặt đơn, nuốt lỗi sẽ trả 403 EMAIL_NOT_VERIFIED sai và giấu sự cố.
    async isCustomerEmailVerified(userId) {
      const [rows] = await Account.sequelize.query(
        'SELECT COALESCE(email_verified, FALSE) AS email_verified FROM hrmss.user_account WHERE user_id = :userId LIMIT 1',
        { ...options, replacements: { userId } }
      );
      // Fail-closed: không có tài khoản thì coi như CHƯA xác thực.
      return Boolean(rows?.[0]?.email_verified);
    },

    // Hồ sơ khách của một tài khoản; chưa có trả null.
    findCustomerByUserId(userId) {
      return Customer.findOne({
        ...options,
        where: { user_id: userId },
        raw: true,
      });
    },

    // Lấy hồ sơ khách của tài khoản; chưa có thì tạo mới từ tên/SĐT trong user_information và email tài khoản.
    async findOrCreateCustomer(userId, fallbackPhone = '') {
      let customer = await Customer.findOne({
        ...options,
        where: { user_id: userId },
        raw: true,
      });

      if (!customer) {
        // Tự động liên kết hoặc tạo hồ sơ khách hàng từ user_information (chỉ lấy cột cần thiết, tuyệt đối không lấy password_hash)
        const profile = await Profile.findOne({
          ...options,
          attributes: ['user_id', 'full_name', 'phone'],
          where: { user_id: userId },
          raw: true,
        });
        const account = await Account.findOne({
          ...options,
          attributes: ['user_id', 'username', 'email'],
          where: { user_id: userId },
          raw: true,
        });

        const customerName = profile?.full_name || account?.username || '';
        const phone = profile?.phone || fallbackPhone || '';
        const email = account?.email || null;

        const created = await Customer.create(
          {
            user_id: userId,
            customer_name: customerName,
            phone,
            email,
          },
          { ...options }
        );
        customer = created.get({ plain: true });
      }

      return customer;
    },

    // Tên + SĐT tài khoản (user_information, màn "Thông tin cá nhân") để quyết định có điền SĐT từ sổ địa chỉ không.
    findProfileContact(userId) {
      return Profile.findOne({ ...options, attributes: ['full_name', 'phone'], where: { user_id: userId }, raw: true });
    },

    // Điền SĐT tài khoản / hồ sơ khách CHỈ khi đang trống (điều kiện nằm trong câu UPDATE nên không ghi đè số đã có).
    // Trả số dòng đã ghi (0 = đã có số, không đổi gì).
    async setProfilePhoneIfEmpty(userId, phone) {
      const [changed] = await Profile.update(
        { phone },
        { ...options, where: { user_id: userId, [Op.or]: [{ phone: null }, { phone: '' }] } },
      );
      return changed;
    },
    async setCustomerPhoneIfEmpty(customerId, phone) {
      const [changed] = await Customer.update(
        { phone },
        { ...options, where: { customer_id: customerId, [Op.or]: [{ phone: null }, { phone: '' }] } },
      );
      return changed;
    },

    // Địa chỉ trong sổ, chỉ khi thuộc đúng khách (không khớp -> null).
    findAddressById(addressId, customerId) {
      return ServiceAddress.findOne({
        ...options,
        attributes: ADDRESS_FIELDS,
        where: {
          address_id: addressId,
          customer_id: customerId,
        },
        raw: true,
      });
    },

    // Sổ địa chỉ của khách: địa chỉ mặc định lên đầu, sau đó mới nhất trước.
    listAddresses(customerId) {
      return ServiceAddress.findAll({
        ...options,
        attributes: ADDRESS_FIELDS,
        where: { customer_id: customerId },
        order: [['is_default', 'DESC'], ['address_id', 'DESC']],
        raw: true,
      });
    },

    // Thêm địa chỉ vào sổ của khách.
    async createAddress(customerId, addressData) {
      // Mỗi khách tối đa 1 địa chỉ mặc định: bỏ mặc định cũ trong cùng transaction (RP3 3.3).
      if (addressData.is_default) {
        await ServiceAddress.update(
          { is_default: false },
          { ...options, where: { customer_id: customerId, is_default: true } }
        );
      }
      const created = await ServiceAddress.create(
        {
          customer_id: customerId,
          address_text: addressData.address_text,
          contact_name: addressData.contact_name,
          contact_phone: addressData.contact_phone,
          is_default: Boolean(addressData.is_default),
          ward_code: addressData.ward_code ?? null,
          latitude: addressData.latitude ?? null,
          longitude: addressData.longitude ?? null,
        },
        { ...options }
      );
      return created.get({ plain: true });
    },

    // Số ngày bảo hành của các dịch vụ (kể cả dịch vụ đã ẩn) -> Map service_id -> warranty_days (null = không bảo hành).
    // Dùng khi tạo đơn bảo hành: chỉ giữ dịch vụ có bảo hành.
    async findServiceWarrantyDays(serviceIds) {
      const ids = [...new Set((serviceIds || []).filter(Boolean).map(String))];
      if (!ids.length) return new Map();
      const rows = await Service.findAll({
        ...options, attributes: ['service_id', 'warranty_days'], where: { service_id: { [Op.in]: ids } }, raw: true,
      });
      return new Map(rows.map((r) => [String(r.service_id), r.warranty_days]));
    },

    // Các dịch vụ đang hoạt động trong danh sách ID (dịch vụ đã ẩn bị bỏ qua, không báo lỗi).
    findActiveServicesByIds(serviceIds) {
      return Service.findAll({
        ...options,
        attributes: ['service_id', 'service_name', 'base_price', 'is_active', 'warranty_days'],
        where: {
          service_id: { [Op.in]: serviceIds },
          is_active: true,
        },
        raw: true,
      });
    },

    // Tạo đơn kèm các dòng dịch vụ, lượt đến đầu tiên và dòng lịch sử trạng thái (nếu truyền); trả request_id.
    // procedure = true: chụp quy trình mẫu của từng dịch vụ vào đơn (đơn thường; đơn bảo hành thì không).
    async insertServiceRequest({ request, items, visit, history, procedure = false }) {
      const createdReq = await ServiceRequest.create(request, { ...options });
      const requestId = createdReq.request_id;

      if (items && items.length > 0) {
        const itemRows = items.map((it) => ({
          request_id: requestId,
          service_id: it.service_id,
          service_name_snapshot: it.service_name_snapshot,
          selected_price: it.selected_price,
          quantity: it.quantity || 1,
          notes: it.notes || null,
        }));
        const createdLines = await RequestService.bulkCreate(itemRows, { ...options, returning: true });
        if (procedure) await copyProcedureSteps(requestId, createdLines);
      }

      if (visit) {
        await RepairVisit.create(
          {
            request_id: requestId,
            visit_number: visit.visit_number || 1,
            scheduled_start: visit.scheduled_start || null,
            scheduled_end: visit.scheduled_end || null,
            visit_status: visit.visit_status || 'SCHEDULED',
          },
          { ...options }
        );
      }

      if (history) {
        await StatusHistory.create(
          {
            request_id: requestId,
            changed_by: history.changed_by,
            previous_status: history.previous_status || null,
            new_status: history.new_status,
            reason: history.reason || null,
          },
          { ...options }
        );
      }

      return requestId;
    },

    // Danh sách đơn của khách có phân trang, lọc theo nhóm (ACTIVE/COMPLETED/CANCELLED) hoặc từng trạng thái,
    // tìm theo mã đơn, khoảng ngày tạo; mới nhất trước. Trả { items, total }.
    async listCustomerRequests({ userId, status, search, from, to, page, limit }) {
      let statuses = null;
      const created = dateRangeWhere({ from, to });

      if (status === 'ACTIVE') {
        // Mọi trạng thái chưa kết thúc, gồm cả đơn bảo hành đang chờ thẩm định / ngoài bảo hành.
        statuses = [
          'RECEIVED', 'ASSIGNED', 'IN_PROGRESS',
          'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR', 'OUT_OF_WARRANTY', 'WARRANTY_PENDING',
          'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE',
        ];
      } else if (status === 'CANCELLED') {
        statuses = ['CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'];
      } else if (status && status !== 'ALL') {
        statuses = [status];
      }

      // Chỉ tổng hợp quan hệ cho các đơn trong trang. Đếm trong cùng snapshot,
      // kể cả khi trang rỗng. Kiểu BIGINT và mốc UTC được giữ khi tạo JSON con.
      const rows = await database.query(`
        WITH filtered AS NOT MATERIALIZED (
          SELECT r.* FROM hrmss.service_request r
          WHERE r.customer_id = (SELECT customer_id FROM hrmss.customer WHERE user_id = $userId)
            AND ($statuses::text[] IS NULL OR r.request_status = ANY($statuses))
            AND ($search::text IS NULL OR r.request_code ILIKE $search)
            AND ($from::timestamptz IS NULL OR r.created_at >= ($from AT TIME ZONE 'UTC'))
            AND ($to::timestamptz IS NULL OR r.created_at < ($to AT TIME ZONE 'UTC'))
        )
        SELECT p.*, totals.total, services.items, visits.visits, history.status_history,
          quotes.quotations, review.review
        FROM (SELECT count(*) AS total FROM filtered) totals
        LEFT JOIN LATERAL (
          SELECT * FROM filtered ORDER BY request_id DESC LIMIT $limit OFFSET $offset
        ) p ON true
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
            'service_id', s.service_id::text, 'service_name_snapshot', s.service_name_snapshot,
            'selected_price', s.selected_price, 'quantity', s.quantity, 'notes', s.notes
          ) ORDER BY s.request_service_id) AS items
          FROM hrmss.service_request_service s WHERE s.request_id = p.request_id
        ) services ON true
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
            'visit_number', v.visit_number::text, 'visit_status', v.visit_status,
            'scheduled_start', v.scheduled_start AT TIME ZONE 'UTC',
            'scheduled_end', v.scheduled_end AT TIME ZONE 'UTC',
            'work_performed', v.work_performed, 'customer_signature', v.customer_signature,
            'follow_up_reason', v.follow_up_reason
          ) ORDER BY v.visit_number) AS visits
          FROM hrmss.repair_visit v WHERE v.request_id = p.request_id
        ) visits ON true
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
            'previous_status', h.previous_status, 'new_status', h.new_status,
            'reason', h.reason, 'changed_at', h.changed_at AT TIME ZONE 'UTC'
          ) ORDER BY h.history_id) AS status_history
          FROM hrmss.request_status_history h WHERE h.request_id = p.request_id
        ) history ON true
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
            'quotation_id', q.quotation_id::text, 'quotation_code', q.quotation_code,
            'quotation_type', q.quotation_type, 'quotation_status', q.quotation_status,
            'total_amount', q.total_amount, 'sent_at', q.sent_at AT TIME ZONE 'UTC',
            'customer_decision', q.customer_decision, 'decided_at', q.decided_at AT TIME ZONE 'UTC',
            'rejection_reason', q.rejection_reason, 'revision_note', q.revision_note, 'items', lines.items
          ) ORDER BY q.quotation_id) AS quotations
          FROM hrmss.quotation q
          LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
              'quotation_item_id', i.quotation_item_id::text, 'item_type', i.item_type,
              'description_snapshot', i.description_snapshot, 'quantity', i.quantity, 'unit_price', i.unit_price,
              'is_external_purchase', i.is_external_purchase, 'receipt_attachment_id', i.receipt_attachment_id::text
            ) ORDER BY i.quotation_item_id) AS items
            FROM hrmss.quotation_item i WHERE i.quotation_id = q.quotation_id
          ) lines ON true
          WHERE q.request_id = p.request_id
        ) quotes ON true
        LEFT JOIN LATERAL (
          SELECT jsonb_build_object(
            'rating', rv.rating, 'review_text', rv.review_text, 'punctuality_rating', rv.punctuality_rating,
            'attitude_rating', rv.attitude_rating, 'expertise_rating', rv.expertise_rating,
            'created_at', rv.created_at AT TIME ZONE 'UTC'
          ) AS review
          FROM hrmss.customer_review rv WHERE rv.request_id = p.request_id
        ) review ON true
        ORDER BY p.request_id DESC
      `, {
        ...options,
        type: QueryTypes.SELECT,
        bind: {
          userId, statuses, search: search ? likePattern(search) : null,
          from: created?.[Op.gte] ?? null, to: created?.[Op.lt] ?? null,
          limit, offset: (page - 1) * limit,
        },
      });

      return {
        items: rows.filter(row => row.request_id !== null),
        total: Number(rows[0].total),
      };
    },

    // Khóa dòng đơn (SELECT ... FOR UPDATE) trước khi đọc trạng thái rồi ghi, để 2 thao tác cùng lúc
    // (khách hủy / thợ nhận, bấm duyệt 2 lần) chạy lần lượt. Thứ tự khóa chung: service_request -> technician_assignment.
    async lockRequest(requestId) {
      if (!options.transaction) throw new TypeError('Transaction required for row lock');
      return ServiceRequest.findOne({
        ...options, attributes: ['request_id'], where: { request_id: requestId }, raw: true, lock: true,
      });
    },

    // Khóa hồ sơ khách: các lần đặt đơn của cùng 1 khách chạy lần lượt (chặn bấm "Đặt" 2 lần).
    async lockCustomer(customerId) {
      if (!options.transaction) throw new TypeError('Transaction required for row lock');
      return Customer.findOne({
        ...options, attributes: ['customer_id'], where: { customer_id: customerId }, raw: true, lock: true,
      });
    },

    // Đơn vừa đặt (chưa ai nhận) của khách trong `sinceMs` gần đây, kèm dịch vụ, để so trùng.
    async findRecentPendingRequests(customerId, sinceMs) {
      const rows = await ServiceRequest.findAll({
        ...options,
        attributes: ['request_id', 'request_code', 'preferred_time', 'service_address_snapshot'],
        where: {
          customer_id: customerId,
          // Đơn vừa đặt có thể đã được tự gán thợ ngay (ASSIGNED) -> vẫn tính là bấm lặp.
          request_status: { [Op.in]: ['RECEIVED', 'ASSIGNED'] },
          request_type: 'STANDARD',
          created_at: { [Op.gte]: new Date(Date.now() - sinceMs) },
        },
        include: [{ model: RequestService, as: 'items', required: false, attributes: ['service_id'] }],
        order: [['request_id', 'DESC']],
        limit: 5,
      });
      return rows.map((r) => r.get({ plain: true }));
    },

    // Phần tối thiểu để xác thực quyền và dựng điểm đến/trạng thái tracking.
    findTrackingRequest(requestId) {
      return ServiceRequest.findOne({
        ...options,
        attributes: ['request_id', 'customer_id', 'request_status', 'service_latitude', 'service_longitude'],
        where: { request_id: requestId },
        raw: true,
      });
    },

    // Đơn đầy đủ (dịch vụ + bước quy trình, lượt đến, lịch sử, báo giá, đánh giá, chẩn đoán); truyền customerId để chỉ lấy đơn của khách đó.
    // Một câu SQL (detailSql); kết quả cùng dạng / kiểu với bản include ORM trước đây. Không thấy -> null.
    // Chẩn đoán chỉ lấy cột khách được xem (không lấy recorded_by).
    async findRequestById(requestId, { customerId } = {}) {
      const [row] = await database.query(detailSql(models), {
        ...options, type: QueryTypes.SELECT, bind: { requestId, customerId: customerId || null },
      });
      if (!row) return null;
      const { items, visits, status_history, quotations, review, diagnoses, ...request } = row;
      // Thứ tự khóa giữ như bản ORM cũ (JSON trả ra app / web không đổi).
      return Object.assign(request, {
        review: review ? fromJson(CustomerReview, review) : null,
        visits: visits.map((v) => fromJson(RepairVisit, v)),
        status_history: status_history.map((h) => fromJson(StatusHistory, h)),
        items: items.map((s) => fromJson(RequestService, s, { procedure_steps: s.procedure_steps.map((p) => fromJson(ProcedureStep, p)) })),
        quotations: quotations.map((q) => fromJson(Quotation, q, {
          items: q.items.map((i) => fromJson(QuotationItem, i, { warranties: i.warranties.map((w) => fromJson(MaterialWarranty, w)) })),
        })),
        diagnoses: diagnoses.map((d) => ({
          diagnosis_id: d.diagnosis_id, symptoms: d.symptoms, findings: d.findings, repair_recommendation: d.repair_recommendation,
          recorded_at: d.recorded_at === null ? null : new Date(`${d.recorded_at}Z`), visit: d.visit,
        })),
      });
    },

    // Response sau khi tạo: lúc này chưa thể có báo giá, chẩn đoán hay đánh giá, nên không join các bảng đó.
    async findCreatedRequestById(requestId, { customerId } = {}) {
      const where = { request_id: requestId };
      if (customerId) where.customer_id = customerId;
      const found = await ServiceRequest.findOne({
        ...options,
        where,
        include: [
          {
            model: RequestService, as: 'items', required: false,
            include: [{ model: ProcedureStep, as: 'procedure_steps', required: false }],
          },
          { model: RepairVisit, as: 'visits', required: false },
          { model: StatusHistory, as: 'status_history', required: false },
        ],
        order: [
          [{ model: RepairVisit, as: 'visits' }, 'visit_number', 'ASC'],
          [{ model: StatusHistory, as: 'status_history' }, 'history_id', 'ASC'],
        ],
      });
      return found?.get({ plain: true }) ?? null;
    },

    // Số đơn bảo hành (mã BH-...) đã tạo cho đơn gốc, kể cả đã xong / đã hủy — để đánh số mã bảo hành lần sau.
    countWarrantyClaims(originalRequestId) {
      return ServiceRequest.count({
        ...options,
        where: { original_request_id: originalRequestId, request_type: 'WARRANTY', request_code: { [Op.like]: 'BH-%' } },
      });
    },

    // Đơn bảo hành còn đang xử lý của một đơn gốc (chặn gửi trùng).
    findOpenWarrantyOf(originalRequestId) {
      return ServiceRequest.findOne({
        ...options,
        attributes: ['request_id', 'request_code'],
        where: {
          original_request_id: originalRequestId,
          request_type: 'WARRANTY',
          request_status: { [Op.notIn]: ['COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'] },
        },
        raw: true,
      });
    },

    // Khách hủy đơn: đóng phân công ACTIVE, đổi đơn sang CANCELLED_BY_CUSTOMER, hủy lượt đến SCHEDULED, ghi lịch sử.
    // Lưu ý: không tự kiểm tra trạng thái — service phải khóa đơn (lockRequest) và kiểm tra trước.
    async cancelRequest({ requestId, customerId, changedBy, reason, previousStatus = 'RECEIVED' }) {
      await endActiveAssignments(requestId, `Khách hàng hủy đơn: ${reason}`);
      await ServiceRequest.update(
        { request_status: 'CANCELLED_BY_CUSTOMER' },
        {
          ...options,
          where: { request_id: requestId, customer_id: customerId },
        }
      );

      await RepairVisit.update(
        { visit_status: 'CANCELLED' },
        {
          ...options,
          where: { request_id: requestId, visit_status: 'SCHEDULED' },
        }
      );

      await StatusHistory.create(
        {
          request_id: requestId,
          changed_by: changedBy,
          previous_status: previousStatus,
          new_status: 'CANCELLED_BY_CUSTOMER',
          reason,
        },
        { ...options }
      );
    },

    // Báo giá SENT mới nhất của đơn (đang chờ khách quyết định); không có -> null.
    async findLatestSentQuotation(requestId) {
      const found = await Quotation.findOne({
        ...options,
        where: { request_id: requestId, quotation_status: 'SENT' },
        order: [['quotation_id', 'DESC']],
        raw: true,
      });
      return found;
    },

    // Ghi quyết định của khách lên báo giá (APP), đổi trạng thái đơn nếu khác, ghi lịch sử;
    // cancelVisits = true thì đóng phân công và hủy các lượt đến còn mở.
    async decideQuotation({
      quotationId,
      requestId,
      decision,
      rejectionReason,
      userId,
      previousStatus,
      newStatus,
      historyReason,
      cancelVisits = false,
    }) {
      await Quotation.update(
        {
          quotation_status: decision,
          customer_decision: decision,
          decided_at: new Date(),
          decision_method: 'APP',
          decision_recorded_by: userId,
          rejection_reason: rejectionReason || null,
        },
        {
          ...options,
          where: { quotation_id: quotationId, request_id: requestId },
        }
      );

      if (newStatus !== previousStatus) {
        await ServiceRequest.update(
          { request_status: newStatus },
          {
            ...options,
            where: { request_id: requestId },
          }
        );
      }

      // Huỷ đơn thì đóng chuyến thăm còn mở và phân công của thợ để thợ không thể tiếp tục thao tác.
      if (cancelVisits) {
        await endActiveAssignments(requestId, 'Khách hàng từ chối báo giá, đơn đã hủy');
        await RepairVisit.update(
          { visit_status: 'CANCELLED' },
          {
            ...options,
            where: { request_id: requestId, visit_status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] } },
          }
        );
      }

      await StatusHistory.create(
        {
          request_id: requestId,
          changed_by: userId,
          previous_status: previousStatus,
          new_status: newStatus,
          reason: historyReason,
        },
        { ...options }
      );
    },

    // Khách yêu cầu báo giá lại: báo giá SENT -> REVISION_REQUESTED, trạng thái đơn giữ nguyên để thợ gửi báo giá mới.
    async requestQuotationRevision({ quotationId, requestId, note }) {
      await Quotation.update(
        { quotation_status: 'REVISION_REQUESTED', revision_note: note },
        { ...options, where: { quotation_id: quotationId, request_id: requestId, quotation_status: 'SENT' } },
      );
    },

    // ---- Sổ địa chỉ ----
    // Sửa địa chỉ của khách (đặt mặc định thì bỏ mặc định các địa chỉ khác); trả bản ghi sau khi sửa hoặc null.
    async updateAddress(addressId, customerId, fields) {
      if (fields.is_default) {
        await ServiceAddress.update(
          { is_default: false },
          { ...options, where: { customer_id: customerId, is_default: true, address_id: { [Op.ne]: addressId } } },
        );
      }
      await ServiceAddress.update(fields, { ...options, where: { address_id: addressId, customer_id: customerId } });
      return ServiceAddress.findOne({
        ...options,
        attributes: ADDRESS_FIELDS,
        where: { address_id: addressId, customer_id: customerId },
        raw: true,
      });
    },

    // Xóa địa chỉ của khách; trả số dòng đã xóa (0 = không thấy).
    async deleteAddress(addressId, customerId) {
      // Đơn đã đặt lưu bản chụp địa chỉ (service_address_snapshot) nên xóa sổ địa chỉ không ảnh hưởng đơn cũ.
      return ServiceAddress.destroy({ ...options, where: { address_id: addressId, customer_id: customerId } });
    },

    // ---- Sửa đơn chờ tiếp nhận ----
    // Chỉ cập nhật khi đơn của khách còn ở một trong `statuses`; có sửa thì cập nhật luôn giờ hẹn lượt đến SCHEDULED.
    // Trả số dòng đơn đã cập nhật (0 = sai chủ hoặc trạng thái không còn cho sửa).
    async updatePendingRequest(requestId, customerId, fields, visitFields, statuses = ['RECEIVED']) {
      const [count] = await ServiceRequest.update(fields, {
        ...options, where: { request_id: requestId, customer_id: customerId, request_status: { [Op.in]: statuses } },
      });
      if (count && visitFields) {
        await RepairVisit.update(visitFields, { ...options, where: { request_id: requestId, visit_status: 'SCHEDULED' } });
      }
      return count;
    },

    // ---- Theo dõi thợ ----
    // Phân công gần nhất của thợ CHÍNH (ưu tiên đang ACTIVE), kèm hồ sơ thợ, đánh giá, vị trí, tiến độ;
    // supports = thợ phụ đang làm cùng lượt đến (chỉ tên + sao + danh mục, không SĐT).
    async findTracking(requestId) {
      const visits = await RepairVisit.findAll({ ...options, attributes: ['visit_id', 'visit_status'], where: { request_id: requestId }, raw: true });
      if (!visits.length) return null;
      const visitIds = visits.map((v) => v.visit_id);
      const assignments = await Assignment.findAll({
        ...options,
        where: { visit_id: { [Op.in]: visitIds } },
        order: [['assignment_id', 'DESC']],
        raw: true,
      });
      const leads = assignments.filter((a) => (a.assignment_role ?? 'LEAD') === 'LEAD');
      const assignment = leads.find((a) => a.assignment_status === 'ACTIVE') || leads[0];
      if (!assignment) return null;
      const techId = assignment.technician_id;
      const { fn, col, literal } = CustomerReview.sequelize;
      const supportRows = assignments.filter((a) => a.assignment_role === 'SUPPORT' && a.assignment_status === 'ACTIVE'
        && String(a.visit_id) === String(assignment.visit_id));
      const supportIds = supportRows.map((a) => a.technician_id);
      const [supportProfiles, supportRatings] = supportIds.length ? await Promise.all([
        Profile.findAll({ ...options, attributes: ['user_id', 'full_name'], where: { user_id: { [Op.in]: supportIds } }, raw: true }),
        CustomerReview.findAll({
          ...options, attributes: ['technician_id', [fn('AVG', col('rating')), 'avg']],
          where: { technician_id: { [Op.in]: supportIds } }, group: ['technician_id'], raw: true,
        }),
      ]) : [[], []];
      const supports = supportRows.map((a) => ({
        technician_id: a.technician_id,
        full_name: supportProfiles.find((p) => String(p.user_id) === String(a.technician_id))?.full_name ?? null,
        rating_avg: supportRatings.find((r) => String(r.technician_id) === String(a.technician_id))?.avg ?? null,
        category_ids: a.support_category_ids ?? [],
      }));
      const [profile, location, progress, rating] = await Promise.all([
        Profile.findOne({ ...options, attributes: ['full_name', 'phone', 'ava_storage_reference'], where: { user_id: techId }, raw: true }),
        LocationState.unscoped().findOne({ ...options, where: { user_id: techId }, raw: true }),
        ProgressUpdate.findAll({
          ...options, attributes: ['progress_percent', 'note', 'recorded_at'],
          where: { visit_id: assignment.visit_id }, order: [['recorded_at', 'ASC']], raw: true,
        }),
        CustomerReview.findOne({
          ...options,
          attributes: [
            [fn('AVG', col('rating')), 'avg'],
            [fn('COUNT', col('review_id')), 'count'],
            [fn('COUNT', literal('CASE WHEN rating = 5 THEN 1 END')), 'five_star'],
          ],
          where: { technician_id: techId },
          raw: true,
        }),
      ]);
      const visitStatuses = new Map(visits.map((v) => [String(v.visit_id), v.visit_status]));
      const arrivalAssignments = assignments.filter((a) => a.arrival_confirmation_requested_at).map((a) => ({
        ...a,
        visit_status: visitStatuses.get(String(a.visit_id)),
      }));
      return { assignment, profile, location, progress, rating, supports, arrivalAssignments };
    },

    // Thợ CHÍNH thực hiện đơn (phân công gần nhất, bỏ qua thợ phụ), dùng để gắn đánh giá cho đúng thợ.
    async findLatestTechnicianId(requestId) {
      const tracking = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
      if (!tracking.length) return null;
      const a = await Assignment.findOne({
        ...options, attributes: ['technician_id'],
        where: { visit_id: { [Op.in]: tracking.map((v) => v.visit_id) }, assignment_role: 'LEAD', assignment_status: { [Op.ne]: 'CANCELLED' } },
        order: [['assignment_id', 'DESC']], raw: true,
      });
      return a?.technician_id ?? null;
    },

    // Sổ điểm (chỉ thêm dòng); trigger trg_apply_point_transaction cộng vào customer.points / lifetime_points.
    async insertPointTransaction(fields) {
      await PointTxn.create(fields, { ...options });
    },

    // Đánh giá đã có của đơn (null nếu chưa đánh giá).
    async findReviewByRequestId(requestId) {
      return CustomerReview.findOne({
        ...options,
        where: { request_id: requestId },
        raw: true,
      });
    },

    // Lưu đánh giá của khách cho đơn (gắn với thợ nếu có).
    async insertReview({
      requestId,
      customerId,
      technicianId = null,
      rating,
      reviewText = null,
      punctualityRating = null,
      attitudeRating = null,
      expertiseRating = null,
    }) {
      const created = await CustomerReview.create(
        {
          request_id: requestId,
          customer_id: customerId,
          technician_id: technicianId,
          rating,
          review_text: reviewText,
          punctuality_rating: punctualityRating,
          attitude_rating: attitudeRating,
          expertise_rating: expertiseRating,
        },
        { ...options }
      );
      return created.get({ plain: true });
    },
  };
}
