// Op: bộ toán tử của Sequelize để viết điều kiện WHERE (Op.in = "nằm trong danh sách", Op.ne = "khác", Op.gte = "từ mốc đó trở đi"...).
import { Op } from 'sequelize';
// ormContext: lấy bộ model (mỗi model = 1 bảng) và options chứa transaction đang mở, để mọi truy vấn chạy chung 1 giao dịch.
import { ormContext } from '../../db/orm-context.js';
// dateRangeWhere: dựng điều kiện lọc theo khoảng ngày from/to (tính theo giờ Việt Nam) cho danh sách đơn.
import { dateRangeWhere } from '../../shared/utils/history-filter.js';
// containsLike: điều kiện "chứa chuỗi" không phân biệt hoa thường (ILIKE), đã thoát ký tự % _ do người dùng gõ.
import { containsLike } from '../../shared/utils/sql-like.js';

// Cột sổ địa chỉ trả về cho service (kèm tọa độ do app gửi - schema PHẦN 20).
const ADDRESS_FIELDS = [
  'address_id', 'customer_id', 'address_text', 'contact_name', 'contact_phone', 'is_default', 'ward_code', 'latitude', 'longitude',
];

// Hàm tạo repository: tầng DUY NHẤT đọc/ghi CSDL cho đơn sửa chữa và sổ địa chỉ của khách (service không tự viết SQL).
// context: kết nối DB hoặc transaction đang mở do service truyền vào (customer-requests.service, office-requests.service dùng).
export function createCustomerRequestsRepository(context) {
  // models: các bảng đã khai báo trong Sequelize; options: { transaction } được rải (...options) vào mọi truy vấn bên dưới.
  const { models, options } = ormContext(context);
  // Lấy model của từng bảng trong schema hrmss và đặt tên ngắn cho dễ đọc (vd. bảng service_request -> ServiceRequest).
  const {
    // customer: hồ sơ khách hàng (gắn với tài khoản qua user_id).
    customer: Customer,
    // service_address: sổ địa chỉ đã lưu của khách.
    service_address: ServiceAddress,
    // service_request: đơn sửa chữa (bảng chính).
    service_request: ServiceRequest,
    // service_request_service: từng dòng dịch vụ khách chọn trong đơn.
    service_request_service: RequestService,
    // service: danh mục dịch vụ đang bán (tên, giá gốc, số ngày bảo hành).
    service: Service,
    // repair_visit: các lượt thợ đến nhà làm việc của một đơn.
    repair_visit: RepairVisit,
    // request_status_history: nhật ký đổi trạng thái đơn (ai đổi, từ gì sang gì, lý do).
    request_status_history: StatusHistory,
    // quotation / quotation_item: báo giá thợ gửi khách và các hạng mục trong báo giá.
    quotation: Quotation,
    quotation_item: QuotationItem,
    // customer_review: đánh giá của khách cho thợ sau khi xong đơn.
    customer_review: CustomerReview,
    // user_information: hồ sơ cá nhân (họ tên, SĐT, ảnh) của mọi tài khoản.
    user_information: Profile,
    // user_account: tài khoản đăng nhập (model đã ẩn sẵn cột password_hash).
    user_account: Account,
    // technician_assignment: phân công thợ cho một lượt đến.
    technician_assignment: Assignment,
    // user_location_state: vị trí GPS mới nhất của thợ.
    user_location_state: LocationState,
    // repair_progress_update: các lần thợ báo tiến độ (%).
    repair_progress_update: ProgressUpdate,
    // loyalty_point_transaction: sổ cộng/trừ điểm thưởng của khách.
    loyalty_point_transaction: PointTxn,
    // service_procedure_step: quy trình mẫu của dịch vụ; request_procedure_step: bản sao quy trình gắn vào từng đơn.
    service_procedure_step: ProcedureTemplate,
    request_procedure_step: ProcedureStep,
    // diagnosis: chẩn đoán thợ ghi tại hiện trường.
    diagnosis: Diagnosis,
  } = models;

  // Chẩn đoán của thợ trên mọi lượt đến của đơn (triệu chứng, kết luận, hướng xử lý) cho app Khách.
  // Truy vấn riêng, không include lồng vào findRequestById: include hasMany lồng sẽ nhân chéo số dòng
  // với items/procedure_steps/quotations/status_history. Chỉ lấy cột khách được xem (không lấy recorded_by).
  async function findRequestDiagnoses(requestId) {
    // Đọc nhiều dòng từ bảng diagnosis (SELECT ... FROM hrmss.diagnosis).
    return Diagnosis.findAll({
      // Rải options vào để truy vấn chạy trong cùng transaction với service (nếu đang có).
      ...options,
      // Chỉ lấy các cột khách được xem: mã chẩn đoán, triệu chứng, kết luận, hướng sửa, thời điểm ghi.
      attributes: ['diagnosis_id', 'symptoms', 'findings', 'repair_recommendation', 'recorded_at'],
      // Nối (JOIN) bảng repair_visit: required: true = INNER JOIN, chỉ giữ chẩn đoán thuộc lượt đến của đơn requestId; chỉ lấy visit_number.
      include: [{
        model: RepairVisit, as: 'visit', required: true, attributes: ['visit_number'], where: { request_id: requestId },
      }],
      // Sắp xếp: theo số lượt đến tăng dần, rồi thời điểm ghi, rồi id — để app hiện đúng thứ tự thời gian.
      order: [
        [{ model: RepairVisit, as: 'visit' }, 'visit_number', 'ASC'],
        ['recorded_at', 'ASC'],
        ['diagnosis_id', 'ASC'],
      ],
      // raw: trả object thuần (nhẹ, không kèm hàm của Sequelize); nest: gom cột bảng nối thành visit: { visit_number }.
      raw: true,
      nest: true,
    });
  }

  // Đóng mọi phân công còn ACTIVE của đơn (khách hủy / từ chối báo giá) để thợ không thao tác tiếp.
  async function endActiveAssignments(requestId, reason) {
    // Lấy id mọi lượt đến (repair_visit) của đơn: phân công thợ gắn theo visit_id chứ không gắn thẳng vào đơn.
    const visits = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
    // Đơn chưa có lượt đến nào thì cũng chưa có phân công -> không có gì để đóng.
    if (!visits.length) return;
    // Cập nhật bảng technician_assignment (UPDATE ... SET ... WHERE ...).
    await Assignment.update(
      // Giá trị mới: trạng thái CANCELLED, ended_at = thời điểm hiện tại, end_reason = lý do truyền vào.
      { assignment_status: 'CANCELLED', ended_at: new Date(), end_reason: reason },
      // Điều kiện: chỉ phân công thuộc các lượt đến trên VÀ đang ACTIVE (phân công đã xong / đã hủy giữ nguyên).
      { ...options, where: { visit_id: { [Op.in]: visits.map((v) => v.visit_id) }, assignment_status: 'ACTIVE' } },
    );
  }

  // Sao chép quy trình mẫu (service_procedure_step) vào từng dòng dịch vụ của đơn mới.
  async function copyProcedureSteps(requestId, lines) {
    // Bảng tra service_id -> request_service_id (dòng dịch vụ vừa tạo), để biết bước mẫu nào gắn vào dòng nào của đơn.
    const lineOf = new Map(lines.map((l) => [String(l.service_id), l.request_service_id]));
    // Đọc quy trình mẫu (bảng service_procedure_step) của các dịch vụ có trong đơn.
    const templates = await ProcedureTemplate.findAll({
      ...options,
      // Chỉ lấy mẫu của các service_id có trong đơn (Op.in = nằm trong danh sách).
      where: { service_id: { [Op.in]: [...lineOf.keys()] } },
      // Xếp theo dịch vụ rồi theo số thứ tự bước, để chép đúng thứ tự.
      order: [['service_id', 'ASC'], ['step_no', 'ASC']],
      raw: true,
    });
    // Dịch vụ chưa có quy trình mẫu thì không có gì để chép.
    if (!templates.length) return;
    // Ghi một lượt nhiều dòng vào bảng request_procedure_step: mỗi bước mẫu thành 1 bước của đơn.
    await ProcedureStep.bulkCreate(templates.map((t) => ({
      // Bước này thuộc đơn nào.
      request_id: requestId,
      // Gắn vào đúng dòng dịch vụ của đơn (tra từ lineOf theo service_id của bước mẫu).
      request_service_id: lineOf.get(String(t.service_id)),
      // Chép nguyên nội dung bước mẫu: số thứ tự, tiêu đề, việc cần làm, thông số đo, có bắt chụp ảnh không, có bắt buộc không.
      step_no: t.step_no,
      title: t.title,
      items: t.items,
      measures: t.measures,
      require_photo: t.require_photo,
      is_required: t.is_required,
    })), { ...options });
  }

  // Trả về bộ hàm truy vấn để service gọi (service chỉ gọi hàm, không tự viết SQL).
  return {
    // Kiểm tra tài khoản của khách đã xác thực email chưa (service dùng để chặn đặt đơn khi chưa xác thực).
    // Lỗi DB không được nuốt: đang trong transaction đặt đơn, nuốt lỗi sẽ trả 403 EMAIL_NOT_VERIFIED sai và giấu sự cố.
    async isCustomerEmailVerified(userId) {
      // Chạy câu SQL thuần đọc cột email_verified của bảng user_account; COALESCE đổi NULL thành FALSE.
      // query trả về [các dòng, thông tin phụ] -> chỉ lấy phần đầu là rows (mảng dòng kết quả).
      const [rows] = await Account.sequelize.query(
        'SELECT COALESCE(email_verified, FALSE) AS email_verified FROM hrmss.user_account WHERE user_id = :userId LIMIT 1',
        // replacements: gắn giá trị userId vào chỗ :userId một cách an toàn (không nối chuỗi -> chống SQL injection).
        { ...options, replacements: { userId } }
      );
      // Fail-closed: không có tài khoản thì coi như CHƯA xác thực.
      return Boolean(rows?.[0]?.email_verified);
    },

    // Tìm hồ sơ khách (bảng customer) theo id tài khoản đăng nhập; không có thì trả null (KHÔNG tự tạo).
    findCustomerByUserId(userId) {
      return Customer.findOne({
        ...options,
        // Điều kiện: customer.user_id = id tài khoản lấy từ token.
        where: { user_id: userId },
        // raw: trả object thuần cho service dùng.
        raw: true,
      });
    },

    // Lấy hồ sơ khách theo tài khoản; chưa có thì tự tạo từ thông tin tài khoản.
    // fallbackPhone: SĐT dự phòng do app gửi (vd. SĐT liên hệ trong địa chỉ mới) khi hồ sơ chưa có SĐT.
    async findOrCreateCustomer(userId, fallbackPhone = '') {
      // Thử tìm hồ sơ khách trước; dùng let vì có thể gán lại bằng hồ sơ vừa tạo bên dưới.
      let customer = await Customer.findOne({
        ...options,
        where: { user_id: userId },
        raw: true,
      });

      // Chưa có hồ sơ khách -> phải tạo mới.
      if (!customer) {
        // Tự động liên kết hoặc tạo hồ sơ khách hàng từ user_information (chỉ lấy cột cần thiết, tuyệt đối không lấy password_hash)
        const profile = await Profile.findOne({
          ...options,
          attributes: ['user_id', 'full_name', 'phone'],
          where: { user_id: userId },
          raw: true,
        });
        // Đọc tài khoản (bảng user_account) chỉ lấy username, email để điền vào hồ sơ khách.
        const account = await Account.findOne({
          ...options,
          attributes: ['user_id', 'username', 'email'],
          where: { user_id: userId },
          raw: true,
        });

        // Tên khách: ưu tiên họ tên trong hồ sơ, không có thì dùng username, cuối cùng là chuỗi rỗng.
        const customerName = profile?.full_name || account?.username || '';
        // SĐT: ưu tiên SĐT trong hồ sơ, rồi SĐT app gửi lên, cuối cùng là chuỗi rỗng.
        const phone = profile?.phone || fallbackPhone || '';
        // Email lấy từ tài khoản, không có thì để null.
        const email = account?.email || null;

        // Thêm 1 dòng vào bảng customer với các thông tin vừa gom được.
        const created = await Customer.create(
          {
            user_id: userId,
            customer_name: customerName,
            phone,
            email,
          },
          { ...options }
        );
        // Đổi bản ghi Sequelize thành object thuần (giống kiểu raw ở trên) rồi gán vào customer.
        customer = created.get({ plain: true });
      }

      // Trả hồ sơ khách (đã có sẵn hoặc vừa tạo) cho service.
      return customer;
    },

    // Tìm 1 địa chỉ theo id nhưng phải đúng của khách này (chống dùng địa chỉ của người khác - IDOR).
    findAddressById(addressId, customerId) {
      return ServiceAddress.findOne({
        ...options,
        // Chỉ lấy các cột khai báo trong ADDRESS_FIELDS.
        attributes: ADDRESS_FIELDS,
        // Điều kiện kép: đúng address_id VÀ đúng customer_id.
        where: {
          address_id: addressId,
          customer_id: customerId,
        },
        raw: true,
      });
    },

    // Danh sách địa chỉ đã lưu của khách (màn chọn địa chỉ khi đặt lịch).
    listAddresses(customerId) {
      return ServiceAddress.findAll({
        ...options,
        attributes: ADDRESS_FIELDS,
        // Chỉ địa chỉ của chính khách này.
        where: { customer_id: customerId },
        // Địa chỉ mặc định lên đầu, sau đó địa chỉ mới thêm (id lớn) đứng trước.
        order: [['is_default', 'DESC'], ['address_id', 'DESC']],
        raw: true,
      });
    },

    // Thêm địa chỉ mới vào sổ địa chỉ (bảng service_address) của khách.
    async createAddress(customerId, addressData) {
      // Mỗi khách tối đa 1 địa chỉ mặc định: bỏ mặc định cũ trong cùng transaction (RP3 3.3).
      if (addressData.is_default) {
        // Đặt is_default = false cho địa chỉ đang là mặc định của khách này.
        await ServiceAddress.update(
          { is_default: false },
          { ...options, where: { customer_id: customerId, is_default: true } }
        );
      }
      // Thêm dòng mới; lấy rõ từng trường cho phép, không đổ nguyên addressData vào (chống gửi lén cột khác - mass assignment).
      const created = await ServiceAddress.create(
        {
          customer_id: customerId,
          address_text: addressData.address_text,
          contact_name: addressData.contact_name,
          contact_phone: addressData.contact_phone,
          // Ép về true/false; mã phường và tọa độ không gửi thì lưu null (?? null).
          is_default: Boolean(addressData.is_default),
          ward_code: addressData.ward_code ?? null,
          latitude: addressData.latitude ?? null,
          longitude: addressData.longitude ?? null,
        },
        { ...options }
      );
      // Trả địa chỉ vừa tạo dạng object thuần.
      return created.get({ plain: true });
    },

    // Lấy các dịch vụ khách chọn mà còn đang bán, để tính giá và chụp tên/giá vào đơn.
    findActiveServicesByIds(serviceIds) {
      return Service.findAll({
        ...options,
        // Chỉ cột cần: id, tên, giá gốc, trạng thái bán, số ngày bảo hành.
        attributes: ['service_id', 'service_name', 'base_price', 'is_active', 'warranty_days'],
        // service_id nằm trong danh sách khách chọn VÀ đang hoạt động; dịch vụ đã ngừng bán sẽ không trả về.
        where: {
          service_id: { [Op.in]: serviceIds },
          is_active: true,
        },
        raw: true,
      });
    },

    // Ghi đơn mới: dòng service_request + các dòng dịch vụ + lượt đến đầu tiên + lịch sử trạng thái (service gọi trong 1 transaction).
    // procedure = true: chụp quy trình mẫu của từng dịch vụ vào đơn (đơn thường; đơn bảo hành thì không).
    async insertServiceRequest({ request, items, visit, history, procedure = false }) {
      // Thêm 1 dòng vào bảng service_request (request là object các cột đã được service dựng sẵn).
      const createdReq = await ServiceRequest.create(request, { ...options });
      // Lấy id đơn vừa được DB cấp, để gắn vào các bảng con bên dưới.
      const requestId = createdReq.request_id;

      // Đơn có dịch vụ thì ghi từng dòng dịch vụ.
      if (items && items.length > 0) {
        // Chuyển mỗi dịch vụ thành 1 dòng của bảng service_request_service.
        const itemRows = items.map((it) => ({
          request_id: requestId,
          service_id: it.service_id,
          // Chụp tên và giá tại lúc đặt: sau này dịch vụ đổi tên / đổi giá thì đơn cũ không bị ảnh hưởng.
          service_name_snapshot: it.service_name_snapshot,
          selected_price: it.selected_price,
          // Số lượng mặc định 1; không có ghi chú thì lưu null.
          quantity: it.quantity || 1,
          notes: it.notes || null,
        }));
        // Ghi một lượt các dòng; returning: true để lấy lại id (request_service_id) của các dòng vừa tạo.
        const createdLines = await RequestService.bulkCreate(itemRows, { ...options, returning: true });
        // Đơn thường thì chép quy trình mẫu vào từng dòng dịch vụ (cần id dòng vừa tạo ở trên).
        if (procedure) await copyProcedureSteps(requestId, createdLines);
      }

      // Có thông tin lượt đến thì tạo lượt đến đầu tiên (bảng repair_visit).
      if (visit) {
        await RepairVisit.create(
          {
            request_id: requestId,
            // Lượt số 1 nếu không truyền; giờ hẹn bắt đầu / kết thúc; trạng thái mặc định SCHEDULED (đã lên lịch).
            visit_number: visit.visit_number || 1,
            scheduled_start: visit.scheduled_start || null,
            scheduled_end: visit.scheduled_end || null,
            visit_status: visit.visit_status || 'SCHEDULED',
          },
          { ...options }
        );
      }

      // Ghi 1 dòng lịch sử trạng thái (bảng request_status_history): ai đổi, từ trạng thái nào sang trạng thái nào, lý do.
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

      // Trả id đơn để service đọc lại chi tiết rồi trả cho app.
      return requestId;
    },

    // Danh sách đơn của khách (màn "Đơn của tôi"): lọc trạng thái, tìm mã đơn, khoảng ngày, chia trang.
    async listCustomerRequests({ customerId, status, search, from, to, page, limit }) {
      // Điều kiện gốc: chỉ đơn của chính khách này (không bao giờ thấy đơn người khác).
      const where = { customer_id: customerId };
      // Có từ khóa thì tìm mã đơn chứa từ khóa (không phân biệt hoa thường).
      if (search) where.request_code = containsLike(search);
      // Dựng điều kiện khoảng ngày tạo đơn từ from/to; không lọc ngày thì nhận null.
      const created = dateRangeWhere({ from, to });
      // Có khoảng ngày thì lọc theo cột created_at.
      if (created) where.created_at = created;

      // status do app gửi: ACTIVE / COMPLETED / CANCELLED / ALL, hoặc 1 mã trạng thái cụ thể.
      if (status === 'ACTIVE') {
        // Mọi trạng thái chưa kết thúc, gồm cả đơn bảo hành đang chờ thẩm định / ngoài bảo hành.
        where.request_status = {
          [Op.in]: [
            'RECEIVED', 'ASSIGNED', 'IN_PROGRESS',
            'DIAGNOSED_PENDING_QUOTATION', 'READY_FOR_REPAIR', 'OUT_OF_WARRANTY', 'WARRANTY_PENDING',
            'PENDING_REVIEW', 'READY_FOR_ACCEPTANCE', 'PENDING_PAYMENT', 'PARTIALLY_PAID_RECEIVABLE',
          ],
        };
      } else if (status === 'COMPLETED') {
        // Tab "Hoàn thành": chỉ đơn COMPLETED.
        where.request_status = 'COMPLETED';
      } else if (status === 'CANCELLED') {
        // Tab "Đã hủy": gồm cả khách tự hủy và nhân viên hủy.
        where.request_status = {
          [Op.in]: ['CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'],
        };
      } else if (status && status !== 'ALL') {
        // Mã trạng thái cụ thể khác thì lọc đúng trạng thái đó; ALL (hoặc không gửi) thì không lọc.
        where.request_status = status;
      }

      // Lấy 1 trang đơn và đồng thời đếm tổng số đơn khớp điều kiện (để app biết có bao nhiêu trang).
      const { rows, count } = await ServiceRequest.findAndCountAll({
        ...options,
        where,
        // Nối kèm bảng con: dòng dịch vụ, lượt đến, lịch sử trạng thái, báo giá (kèm hạng mục), đánh giá.
        // required: false = LEFT JOIN: đơn chưa có bảng con nào vẫn hiện.
        include: [
          { model: RequestService, as: 'items', required: false },
          { model: RepairVisit, as: 'visits', required: false },
          { model: StatusHistory, as: 'status_history', required: false },
          {
            model: Quotation,
            as: 'quotations',
            required: false,
            include: [{ model: QuotationItem, as: 'items', required: false }],
          },
          { model: CustomerReview, as: 'review', required: false },
        ],
        // Đơn mới nhất (id lớn) lên trước.
        order: [['request_id', 'DESC']],
        // limit = số đơn mỗi trang; offset = bỏ qua số đơn của các trang trước.
        limit,
        offset: (page - 1) * limit,
        // distinct: đếm theo số đơn khác nhau, không đếm lặp do JOIN sinh nhiều dòng con.
        distinct: true,
      });

      // Trả danh sách đơn dạng object thuần + tổng số đơn.
      return {
        items: rows.map((r) => r.get({ plain: true })),
        total: count,
      };
    },

    // Khóa dòng đơn (SELECT ... FOR UPDATE) trước khi đọc trạng thái rồi ghi, để 2 thao tác cùng lúc
    // (khách hủy / thợ nhận, bấm duyệt 2 lần) chạy lần lượt. Thứ tự khóa chung: service_request -> technician_assignment.
    async lockRequest(requestId) {
      // Khóa dòng chỉ có tác dụng trong transaction; quên mở transaction thì báo lỗi ngay để lập trình viên sửa.
      if (!options.transaction) throw new TypeError('Transaction required for row lock');
      // lock: true = FOR UPDATE: giữ khóa dòng đơn đến khi transaction kết thúc; chỉ cần cột request_id.
      return ServiceRequest.findOne({
        ...options, attributes: ['request_id'], where: { request_id: requestId }, raw: true, lock: true,
      });
    },

    // Khóa hồ sơ khách: các lần đặt đơn của cùng 1 khách chạy lần lượt (chặn bấm "Đặt" 2 lần).
    async lockCustomer(customerId) {
      // Bắt buộc có transaction thì khóa mới có nghĩa.
      if (!options.transaction) throw new TypeError('Transaction required for row lock');
      // Khóa dòng customer (FOR UPDATE): lần đặt thứ 2 phải chờ lần đầu xong mới chạy tiếp.
      return Customer.findOne({
        ...options, attributes: ['customer_id'], where: { customer_id: customerId }, raw: true, lock: true,
      });
    },

    // Đơn vừa đặt (chưa ai nhận) của khách trong `sinceMs` gần đây, kèm dịch vụ, để so trùng.
    async findRecentPendingRequests(customerId, sinceMs) {
      // Đọc bảng service_request.
      const rows = await ServiceRequest.findAll({
        ...options,
        // Chỉ cột cần để so trùng: id, mã đơn, giờ hẹn, địa chỉ đã chụp vào đơn.
        attributes: ['request_id', 'request_code', 'preferred_time', 'service_address_snapshot'],
        where: {
          // Đúng khách này.
          customer_id: customerId,
          // Đơn vừa đặt có thể đã được tự gán thợ ngay (ASSIGNED) -> vẫn tính là bấm lặp.
          request_status: { [Op.in]: ['RECEIVED', 'ASSIGNED'] },
          // Chỉ đơn thường (không tính đơn bảo hành).
          request_type: 'STANDARD',
          // Tạo trong khoảng sinceMs mili-giây vừa qua (Op.gte = từ mốc đó trở đi).
          created_at: { [Op.gte]: new Date(Date.now() - sinceMs) },
        },
        // Kèm danh sách service_id của từng đơn để so có trùng dịch vụ không.
        include: [{ model: RequestService, as: 'items', required: false, attributes: ['service_id'] }],
        // Mới nhất trước; tối đa 5 đơn là đủ để so.
        order: [['request_id', 'DESC']],
        limit: 5,
      });
      // Đổi từng bản ghi sang object thuần.
      return rows.map((r) => r.get({ plain: true }));
    },

    // Chi tiết 1 đơn kèm mọi thông tin con. Truyền customerId thì chỉ tìm trong đơn của khách đó (chống xem đơn người khác).
    async findRequestById(requestId, { customerId } = {}) {
      // Điều kiện gốc: đúng mã đơn.
      const where = { request_id: requestId };
      // Có customerId thì thêm điều kiện đơn phải thuộc khách này.
      if (customerId) where.customer_id = customerId;

      // Đọc 1 đơn từ service_request kèm các bảng con.
      const found = await ServiceRequest.findOne({
        ...options,
        where,
        // Nối kèm: dòng dịch vụ (kèm các bước thực hiện), lượt đến, lịch sử trạng thái, báo giá (kèm hạng mục), đánh giá.
        include: [
          {
            model: RequestService, as: 'items', required: false,
            include: [{ model: ProcedureStep, as: 'procedure_steps', required: false }],
          },
          { model: RepairVisit, as: 'visits', required: false },
          { model: StatusHistory, as: 'status_history', required: false },
          {
            model: Quotation,
            as: 'quotations',
            required: false,
            include: [{ model: QuotationItem, as: 'items', required: false }],
          },
          { model: CustomerReview, as: 'review', required: false },
        ],
        // Lượt đến xếp theo số thứ tự tăng dần; lịch sử trạng thái xếp theo history_id tăng dần (cũ -> mới).
        order: [
          [{ model: RepairVisit, as: 'visits' }, 'visit_number', 'ASC'],
          [{ model: StatusHistory, as: 'status_history' }, 'history_id', 'ASC'],
        ],
      });

      // Không thấy (hoặc không phải đơn của khách này) -> null, service sẽ báo không tìm thấy.
      if (!found) return null;
      // Đổi bản ghi sang object thuần để gắn thêm dữ liệu.
      const request = found.get({ plain: true });
      // Gắn thêm danh sách chẩn đoán (truy vấn riêng ở trên để tránh nhân chéo số dòng).
      request.diagnoses = await findRequestDiagnoses(request.request_id);
      // Trả chi tiết đơn đầy đủ cho service.
      return request;
    },

    // Xuất luôn hàm đọc chẩn đoán để service gọi riêng khi cần.
    findRequestDiagnoses,

    // Số đơn bảo hành (mã BH-...) đã tạo cho đơn gốc, kể cả đã xong / đã hủy — để đánh số mã bảo hành lần sau.
    countWarrantyClaims(originalRequestId) {
      // COUNT trên service_request: đơn gốc = originalRequestId, loại WARRANTY, mã bắt đầu bằng "BH-" (Op.like 'BH-%').
      return ServiceRequest.count({
        ...options,
        where: { original_request_id: originalRequestId, request_type: 'WARRANTY', request_code: { [Op.like]: 'BH-%' } },
      });
    },

    // Đơn bảo hành còn đang xử lý của một đơn gốc (chặn gửi trùng).
    findOpenWarrantyOf(originalRequestId) {
      return ServiceRequest.findOne({
        ...options,
        // Chỉ cần id và mã đơn bảo hành để báo cho khách biết đơn nào đang mở.
        attributes: ['request_id', 'request_code'],
        // Đơn bảo hành của đơn gốc này mà chưa kết thúc (Op.notIn = không thuộc: hoàn thành / khách hủy / nhân viên hủy).
        where: {
          original_request_id: originalRequestId,
          request_type: 'WARRANTY',
          request_status: { [Op.notIn]: ['COMPLETED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STAFF'] },
        },
        raw: true,
      });
    },

    // Khách hủy đơn: đóng phân công thợ, đổi trạng thái đơn, hủy lượt đến đã hẹn, ghi lịch sử.
    // previousStatus: trạng thái đơn trước khi hủy (mặc định RECEIVED) để ghi vào lịch sử.
    async cancelRequest({ requestId, customerId, changedBy, reason, previousStatus = 'RECEIVED' }) {
      // Đóng phân công đang ACTIVE để thợ không thao tác tiếp; lý do ghi kèm lời khách.
      await endActiveAssignments(requestId, `Khách hàng hủy đơn: ${reason}`);
      // Đổi trạng thái đơn (bảng service_request) sang CANCELLED_BY_CUSTOMER.
      await ServiceRequest.update(
        { request_status: 'CANCELLED_BY_CUSTOMER' },
        {
          ...options,
          // Chỉ đúng đơn này VÀ đúng của khách này (thêm 1 lớp chống hủy đơn người khác).
          where: { request_id: requestId, customer_id: customerId },
        }
      );

      // Lượt đến còn SCHEDULED (chưa làm) chuyển sang CANCELLED.
      await RepairVisit.update(
        { visit_status: 'CANCELLED' },
        {
          ...options,
          where: { request_id: requestId, visit_status: 'SCHEDULED' },
        }
      );

      // Ghi lịch sử: ai hủy, trạng thái cũ -> CANCELLED_BY_CUSTOMER, lý do khách nhập.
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

    // Báo giá mới nhất đang chờ khách trả lời (trạng thái SENT) của đơn.
    async findLatestSentQuotation(requestId) {
      // Đọc bảng quotation.
      const found = await Quotation.findOne({
        ...options,
        // Đúng đơn này và báo giá đang ở trạng thái SENT (đã gửi, chờ khách).
        where: { request_id: requestId, quotation_status: 'SENT' },
        // id giảm dần -> lấy báo giá gửi gần nhất.
        order: [['quotation_id', 'DESC']],
        raw: true,
      });
      // Trả báo giá tìm được (không có thì null).
      return found;
    },

    // Ghi quyết định của khách về báo giá (đồng ý / từ chối), đổi trạng thái đơn nếu cần, ghi lịch sử.
    // cancelVisits = true khi khách từ chối khiến đơn bị hủy.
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
      // Cập nhật báo giá: trạng thái = quyết định, thời điểm quyết định, cách quyết định APP (khách bấm trên app),
      // người ghi nhận và lý do từ chối (không có thì null).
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
          // Chỉ báo giá này VÀ phải thuộc đúng đơn này.
          where: { quotation_id: quotationId, request_id: requestId },
        }
      );

      // Trạng thái đơn có thay đổi thì mới cập nhật service_request (tránh ghi thừa).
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
        // Đóng phân công ACTIVE của thợ với lý do khách từ chối báo giá.
        await endActiveAssignments(requestId, 'Khách hàng từ chối báo giá, đơn đã hủy');
        // Lượt đến chưa xong (SCHEDULED / IN_PROGRESS) chuyển sang CANCELLED.
        await RepairVisit.update(
          { visit_status: 'CANCELLED' },
          {
            ...options,
            where: { request_id: requestId, visit_status: { [Op.in]: ['SCHEDULED', 'IN_PROGRESS'] } },
          }
        );
      }

      // Ghi lịch sử trạng thái của đơn: người quyết định, trạng thái cũ -> mới, lý do.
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
      // revision_note = điều khách muốn sửa; chỉ đổi khi báo giá thuộc đơn này và vẫn đang SENT (chưa ai quyết định).
      await Quotation.update(
        { quotation_status: 'REVISION_REQUESTED', revision_note: note },
        { ...options, where: { quotation_id: quotationId, request_id: requestId, quotation_status: 'SENT' } },
      );
    },

    // ---- Sổ địa chỉ ----
    // Sửa 1 địa chỉ của khách; fields = các cột đã được service lọc sẵn.
    async updateAddress(addressId, customerId, fields) {
      // Đặt địa chỉ này làm mặc định thì bỏ cờ mặc định ở các địa chỉ khác của khách (Op.ne = khác địa chỉ đang sửa).
      if (fields.is_default) {
        await ServiceAddress.update(
          { is_default: false },
          { ...options, where: { customer_id: customerId, is_default: true, address_id: { [Op.ne]: addressId } } },
        );
      }
      // Ghi các trường mới, chỉ khi địa chỉ đúng của khách này.
      await ServiceAddress.update(fields, { ...options, where: { address_id: addressId, customer_id: customerId } });
      // Đọc lại địa chỉ sau khi sửa để trả cho app.
      return ServiceAddress.findOne({
        ...options,
        attributes: ADDRESS_FIELDS,
        where: { address_id: addressId, customer_id: customerId },
        raw: true,
      });
    },

    // Xóa 1 địa chỉ trong sổ (đúng của khách này).
    async deleteAddress(addressId, customerId) {
      // Đơn đã đặt lưu bản chụp địa chỉ (service_address_snapshot) nên xóa sổ địa chỉ không ảnh hưởng đơn cũ.
      // destroy = DELETE; trả số dòng đã xóa (0 = không tìm thấy hoặc không phải của khách).
      return ServiceAddress.destroy({ ...options, where: { address_id: addressId, customer_id: customerId } });
    },

    // ---- Sửa đơn chờ tiếp nhận ----
    // Khách sửa đơn khi đơn còn ở trạng thái cho phép (statuses, mặc định RECEIVED); visitFields = giờ hẹn mới cho lượt đến.
    async updatePendingRequest(requestId, customerId, fields, visitFields, statuses = ['RECEIVED']) {
      // Cập nhật service_request: đúng đơn, đúng khách, trạng thái còn trong statuses. count = số dòng đã sửa.
      const [count] = await ServiceRequest.update(fields, {
        ...options, where: { request_id: requestId, customer_id: customerId, request_status: { [Op.in]: statuses } },
      });
      // Sửa đơn thành công và có giờ hẹn mới thì cập nhật cả lượt đến đang SCHEDULED.
      if (count && visitFields) {
        await RepairVisit.update(visitFields, { ...options, where: { request_id: requestId, visit_status: 'SCHEDULED' } });
      }
      // 0 = không sửa được (đơn không còn chờ hoặc không phải của khách), service sẽ báo lỗi.
      return count;
    },

    // ---- Theo dõi thợ ----
    // Phân công gần nhất của đơn (ưu tiên đang ACTIVE), kèm hồ sơ thợ, đánh giá, vị trí, tiến độ.
    async findTracking(requestId) {
      // Lấy id các lượt đến của đơn (phân công thợ gắn theo visit_id).
      const visits = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
      // Chưa có lượt đến -> chưa có thợ để theo dõi.
      if (!visits.length) return null;
      // Rút ra mảng id lượt đến để dùng trong điều kiện Op.in.
      const visitIds = visits.map((v) => v.visit_id);
      // Mọi phân công thợ (bảng technician_assignment) của các lượt đến đó, mới nhất trước.
      const assignments = await Assignment.findAll({
        ...options,
        where: { visit_id: { [Op.in]: visitIds } },
        order: [['assignment_id', 'DESC']],
        raw: true,
      });
      // Ưu tiên phân công đang ACTIVE; không có thì lấy phân công gần nhất.
      const assignment = assignments.find((a) => a.assignment_status === 'ACTIVE') || assignments[0];
      // Chưa từng giao thợ -> không có gì để hiện.
      if (!assignment) return null;
      // id tài khoản của thợ đang / đã làm đơn, dùng cho 4 truy vấn bên dưới.
      const techId = assignment.technician_id;
      // Hàm dựng SQL của Sequelize: fn = gọi hàm SQL (AVG, COUNT), col = tên cột, literal = đoạn SQL viết sẵn.
      const { fn, col, literal } = CustomerReview.sequelize;
      // Chạy 4 truy vấn song song (Promise.all) cho nhanh; kết quả lấy ra theo đúng thứ tự.
      const [profile, location, progress, rating] = await Promise.all([
        // Hồ sơ thợ (bảng user_information): họ tên, SĐT, ảnh đại diện.
        Profile.findOne({ ...options, attributes: ['full_name', 'phone', 'ava_storage_reference'], where: { user_id: techId }, raw: true }),
        // Vị trí GPS của thợ (bảng user_location_state); unscoped() bỏ phạm vi mặc định (chỉ có user_id và thời gian) để lấy được tọa độ.
        LocationState.unscoped().findOne({ ...options, where: { user_id: techId }, raw: true }),
        // Các lần thợ báo tiến độ (%) trên lượt đến của phân công này, theo thời gian tăng dần.
        ProgressUpdate.findAll({
          ...options, attributes: ['progress_percent', 'note', 'recorded_at'],
          where: { visit_id: assignment.visit_id }, order: [['recorded_at', 'ASC']], raw: true,
        }),
        // Thống kê đánh giá của thợ (bảng customer_review), trả về 1 dòng tổng hợp.
        CustomerReview.findOne({
          ...options,
          // AVG(rating) = điểm trung bình; COUNT(review_id) = tổng lượt đánh giá; COUNT(CASE WHEN rating = 5) = số lượt 5 sao.
          attributes: [
            [fn('AVG', col('rating')), 'avg'],
            [fn('COUNT', col('review_id')), 'count'],
            [fn('COUNT', literal('CASE WHEN rating = 5 THEN 1 END')), 'five_star'],
          ],
          // Chỉ tính đánh giá dành cho thợ này.
          where: { technician_id: techId },
          raw: true,
        }),
      ]);
      // Gom lại để service ghép thành dữ liệu màn "thợ đang đến" trên app.
      return { assignment, profile, location, progress, rating };
    },

    // Thợ thực hiện đơn (phân công gần nhất), dùng để gắn đánh giá cho đúng thợ.
    async findLatestTechnicianId(requestId) {
      // Lấy id các lượt đến của đơn (tên biến là tracking nhưng chứa danh sách lượt đến).
      const tracking = await RepairVisit.findAll({ ...options, attributes: ['visit_id'], where: { request_id: requestId }, raw: true });
      // Đơn chưa có lượt đến -> chưa có thợ.
      if (!tracking.length) return null;
      // Phân công gần nhất (id lớn nhất) không bị hủy trên các lượt đến đó; chỉ lấy technician_id.
      const a = await Assignment.findOne({
        ...options, attributes: ['technician_id'],
        where: { visit_id: { [Op.in]: tracking.map((v) => v.visit_id) }, assignment_status: { [Op.ne]: 'CANCELLED' } },
        order: [['assignment_id', 'DESC']], raw: true,
      });
      // Có thì trả id thợ, không có thì null.
      return a?.technician_id ?? null;
    },

    // Sổ điểm (chỉ thêm dòng); trigger trg_apply_point_transaction cộng vào customer.points / lifetime_points.
    async insertPointTransaction(fields) {
      // Thêm 1 dòng vào bảng loyalty_point_transaction (fields do service dựng sẵn).
      await PointTxn.create(fields, { ...options });
    },

    // Tìm đánh giá đã có của đơn (service dùng để chặn khách đánh giá 1 đơn 2 lần).
    async findReviewByRequestId(requestId) {
      return CustomerReview.findOne({
        ...options,
        // Đánh giá gắn với đơn này.
        where: { request_id: requestId },
        raw: true,
      });
    },

    // Lưu đánh giá của khách cho đơn và thợ: điểm chung (rating), nhận xét, điểm đúng giờ / thái độ / chuyên môn.
    // Các tham số có "= null" là không bắt buộc: app không gửi thì lưu null.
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
      // Thêm 1 dòng vào bảng customer_review; đổi tên tham số kiểu camelCase sang tên cột kiểu snake_case.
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
      // Trả đánh giá vừa lưu dạng object thuần.
      return created.get({ plain: true });
    },
  };
}
