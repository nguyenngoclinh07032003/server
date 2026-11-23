// File này "dạy" Sequelize biết từng bảng trong schema hrmss có những cột gì và nối với nhau ra sao,
// để các repository đọc / ghi DB bằng model (Model.findAll, Model.create...) thay vì viết SQL tay.
// Cấu trúc bảng thật nằm ở database/schema.sql; Sequelize KHÔNG tạo hay sửa bảng (không gọi sync).
// DataTypes: bộ kiểu dữ liệu của Sequelize (BIGINT, STRING, DATE...) dùng để khai báo kiểu từng cột.
import { DataTypes } from "sequelize";
// Kết nối Sequelize mặc định tới PostgreSQL (mặc định dùng schema hrmss, không tự đổi tên bảng).
import { sequelize } from "../config/sequelize.js";
// Trạm phát sự kiện realtime (Socket.IO): dùng để báo app / web ngay khi trạng thái đơn thay đổi.
import { realtimeHub } from "../shared/realtime/realtime-hub.js";
// toId: đổi id BIGINT (thư viện pg trả về dạng chuỗi) thành số để app nhận request_id là số.
import { toId } from "../shared/utils/format.js";

// Bộ nhớ đệm: mỗi kết nối DB chỉ khai báo model 1 lần rồi dùng lại.
// WeakMap: kết nối nào bị bỏ đi (vd. kết nối tạm trong test) thì bộ model của nó tự được dọn khỏi bộ nhớ.
const registry = new WeakMap();
// Khai báo kiểu dữ liệu và quan hệ theo schema hiện có; DB vẫn quản lý identity, default và trigger.
// getModels: trả về toàn bộ model; database mặc định là kết nối chính của app, test có thể truyền kết nối khác.
// orm-context.js gọi hàm này để mọi repository dùng chung một bộ model (kèm transaction nếu có).
export function getModels(database = sequelize) {
  // Kết nối này đã khai báo model rồi thì trả lại bộ cũ, tránh define lại mỗi lần repository được tạo.
  if (registry.has(database)) return registry.get(database);
  // id(...): hàm nhỏ tạo cấu hình cột KHÓA CHÍNH kiểu BIGINT, để khỏi viết lặp 3 dòng ở mọi bảng.
  // id(true): khóa tự tăng, DB tự sinh số (GENERATED ... AS IDENTITY) nên lúc thêm dòng mới code không cần gửi id.
  // id(): khóa KHÔNG tự tăng, giá trị lấy từ bảng khác (khóa kép như role_permission, hoặc 1-1 như user_information).
  const id = (autoIncrement = false) => ({
    // Kiểu số nguyên lớn, khớp cột BIGINT trong schema.sql.
    type: DataTypes.BIGINT,
    // Đánh dấu cột là khóa chính: findByPk, update, destroy... dựa vào cột này để tìm đúng dòng.
    primaryKey: true,
    // true = báo Sequelize cột do DB tự sinh; false (mặc định) = code phải tự điền giá trị.
    autoIncrement,
  });
  // times: 2 cột giờ tạo / giờ sửa dùng chung, trải vào model bằng ...times cho gọn.
  // Cấu hình timestamps: false nên Sequelize không tự ghi 2 cột này: DB tự điền giờ tạo, trigger DB tự cập nhật updated_at.
  const times = { created_at: DataTypes.DATE, updated_at: DataTypes.DATE };
  // Model "role" (bảng hrmss.role): các vai trò CUSTOMER, TECHNICIAN, OFFICE_STAFF, MANAGER, ADMIN.
  const Role = database.define("role", {
    // Mã vai trò, khóa chính tự tăng.
    role_id: id(true),
    // Mã vai trò dạng chữ (vd. CUSTOMER), code dùng để phân biệt khách / thợ / văn phòng.
    role_code: DataTypes.STRING(40),
    // Tên vai trò tiếng Việt để hiển thị (vd. "Khách hàng").
    role_name: DataTypes.STRING(100),
    // Mô tả vai trò.
    description: DataTypes.TEXT,
    // true = vai trò nội bộ (thợ, nhân viên); false = khách hàng. Dùng để tách luồng đăng nhập của khách với nội bộ.
    is_internal: DataTypes.BOOLEAN,
    // Giờ tạo / giờ sửa (created_at, updated_at).
    ...times,
  });
  // Model "permission" (bảng hrmss.permission): danh sách mã quyền (vd. request.read.own = xem đơn của mình).
  const Permission = database.define("permission", {
    // Mã quyền dạng số, khóa chính tự tăng.
    permission_id: id(true),
    // Mã quyền dạng chữ mà middleware requirePermission kiểm tra.
    permission_code: DataTypes.STRING(100),
    // Mô tả quyền cho người quản trị đọc.
    description: DataTypes.TEXT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "role_permission": bảng nối vai trò - quyền (vai trò nào được những quyền nào).
  const RolePermission = database.define("role_permission", {
    // Khóa chính kép (role_id, permission_id), dùng id() không tự tăng vì giá trị lấy từ bảng role và permission.
    role_id: id(),
    // Phần thứ hai của khóa kép: quyền được gán cho vai trò.
    permission_id: id(),
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Menu động cho sidebar web (bảng hrmss.menu trong database/schema.sql).
  const Menu = database.define("menu", {
    // Khóa chính tự tăng của mục menu.
    menu_id: id(true),
    // Khóa chữ duy nhất của mục menu (web dùng làm key).
    menu_key: DataTypes.STRING(50),
    // Mục cha (menu nhiều cấp); NULL = mục ở cấp gốc.
    parent_id: DataTypes.BIGINT,
    // Loại dòng: item (mục bấm được), heading (tiêu đề nhóm), separator (đường kẻ ngăn cách).
    type: DataTypes.STRING(20),
    // Chữ hiển thị của mục.
    title: DataTypes.STRING(100),
    // Đường dẫn trang web mà mục mở ra.
    path: DataTypes.STRING(255),
    // Tên icon của mục.
    icon: DataTypes.STRING(100),
    // Nhãn nhỏ cạnh mục (vd. "Mới").
    badge: DataTypes.STRING(30),
    // Kiểu màu của nhãn (mặc định primary).
    badge_variant: DataTypes.STRING(20),
    // Quyền cần có để thấy mục này (trỏ bảng permission); NULL = mục không gắn quyền.
    permission_id: DataTypes.BIGINT,
    // Thứ tự sắp xếp trong sidebar.
    sort_order: DataTypes.SMALLINT,
    // Bật / tắt hiển thị mục.
    is_active: DataTypes.BOOLEAN,
    // true = đường dẫn ra trang bên ngoài hệ thống.
    is_external: DataTypes.BOOLEAN,
    // true = nhóm menu có thể thu gọn / mở rộng.
    is_collapse: DataTypes.BOOLEAN,
    // Chữ hiển thị cho nút thu gọn và nút mở rộng của nhóm.
    collapse_title: DataTypes.STRING(50),
    expand_title: DataTypes.STRING(50),
    // Tài khoản đã tạo / sửa mục menu gần nhất.
    created_by: DataTypes.BIGINT,
    updated_by: DataTypes.BIGINT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "position" (bảng hrmss.position): chức vụ của nhân sự, dùng cho hồ sơ nhân viên / thợ.
  const Position = database.define("position", {
    // Khóa chính tự tăng.
    position_id: id(true),
    // Tên chức vụ.
    name: DataTypes.STRING(100),
    // Mô tả chức vụ.
    description: DataTypes.TEXT,
    // Lương mặc định của chức vụ (có thể để trống).
    default_salary: DataTypes.DECIMAL(12, 2),
    // Chức vụ còn dùng hay đã ngưng.
    is_active: DataTypes.BOOLEAN,
    // Role mà chức vụ thuộc về; NULL = chưa gắn, dùng cho role nào cũng được.
    role_id: DataTypes.BIGINT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "user_account": tài khoản đăng nhập của MỌI người dùng (khách, thợ, nhân viên văn phòng, quản lý, admin).
  const UserAccount = database.define(
    // Tên bảng trong schema hrmss.
    "user_account",
    // Danh sách cột của bảng.
    {
      // Mã tài khoản, khóa chính tự tăng; token đăng nhập gắn với id này (req.auth.account.user_id).
      user_id: id(true),
      // Vai trò của tài khoản (trỏ bảng role), quyết định tài khoản được làm gì.
      role_id: DataTypes.BIGINT,
      // Tên đăng nhập (không trùng).
      username: DataTypes.STRING(100),
      // Email (không trùng, có thể để trống).
      email: DataTypes.STRING(254),
      // Mật khẩu ĐÃ BĂM (không bao giờ lưu mật khẩu thật).
      password_hash: DataTypes.STRING(255),
      // Trạng thái tài khoản: ACTIVE (dùng được), INACTIVE (ngưng), LOCKED (bị khóa).
      account_status: DataTypes.STRING(30),
      // Mã nhân viên (không trùng), dùng cho hồ sơ nhân sự.
      employee_code: DataTypes.STRING(50),
      // Lần đăng nhập gần nhất.
      last_login_at: DataTypes.DATE,
      // Email đã được xác thực hay chưa.
      email_verified: DataTypes.BOOLEAN,
      // Số lần nhập sai mật khẩu và mốc hết khóa tạm: cột có trong DB, hiện code backend chưa đọc / ghi.
      failed_login_attempts: DataTypes.INTEGER,
      locked_until: DataTypes.DATE,
      // Giờ tạo / giờ sửa.
      ...times,
    },
    // defaultScope: mặc định mọi truy vấn KHÔNG lấy cột password_hash, tránh lộ mật khẩu băm ra API.
    { defaultScope: { attributes: { exclude: ["password_hash"] } } },
  );
  // Model "user_information": hồ sơ cá nhân đi kèm 1-1 với user_account (họ tên, SĐT, ảnh, thông tin nhân sự).
  const UserInformation = database.define("user_information", {
    // Khóa chính cũng chính là user_id của tài khoản (quan hệ 1-1) nên dùng id() không tự tăng.
    user_id: id(),
    // Họ tên đầy đủ.
    full_name: DataTypes.STRING(200),
    // Địa chỉ liên hệ.
    address: DataTypes.TEXT,
    // Số điện thoại.
    phone: DataTypes.STRING(30),
    // Đường dẫn ảnh đại diện đã tải lên.
    ava_storage_reference: DataTypes.STRING(255),
    // Chức vụ (trỏ bảng position).
    position_id: DataTypes.BIGINT,
    // Phòng ban.
    department: DataTypes.STRING(100),
    // Ngày vào làm.
    hire_date: DataTypes.DATEONLY,
    // Tình trạng làm việc: active (đang làm), on_leave (nghỉ phép), terminated (đã nghỉ việc).
    employment_status: DataTypes.STRING(30),
    // Số CCCD.
    id_card_number: DataTypes.STRING(30),
    // Ngày sinh.
    date_of_birth: DataTypes.DATEONLY,
    // Số tài khoản ngân hàng và tên ngân hàng của nhân sự.
    bank_account: DataTypes.STRING(50),
    bank_name: DataTypes.STRING(100),
    // Ghi chú nội bộ.
    notes: DataTypes.TEXT,
    // Khu vực làm việc của thợ (app Thợ: techProfile.area).
    work_area: DataTypes.STRING(200),
    // Thợ bật / tắt nhận việc (schema PHẦN 23); tắt thì không được tự gán, không nhận thông báo việc mới.
    is_accepting_jobs: DataTypes.BOOLEAN,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "user_location_state": vị trí GPS mới nhất của thợ (mỗi tài khoản 1 dòng), dùng cho bản đồ "thợ đang đến".
  const UserLocationState = database.define(
    // Tên bảng.
    "user_location_state",
    // Danh sách cột.
    {
      // Khóa chính = user_id của thợ (1-1 với user_account), không tự tăng.
      user_id: id(),
      // Thợ có đang bật chia sẻ vị trí không; tắt thì DB bắt buộc xóa hết tọa độ (không giữ vị trí cũ).
      location_sharing_enabled: DataTypes.BOOLEAN,
      // Vĩ độ, kinh độ của lần gửi vị trí gần nhất.
      latitude: DataTypes.DECIMAL(10, 7),
      longitude: DataTypes.DECIMAL(10, 7),
      // Độ chính xác (sai số) GPS của lần đo đó.
      location_accuracy: DataTypes.DECIMAL(10, 2),
      // Lúc điện thoại đo vị trí và lúc server nhận được.
      location_recorded_at: DataTypes.DATE,
      location_received_at: DataTypes.DATE,
      // Hạn của phiên chia sẻ vị trí; quá hạn thì code không dùng vị trí này nữa.
      location_session_expires_at: DataTypes.DATE,
      // Số phiên bản của bản ghi vị trí (code hiện ghi cố định 1).
      location_state_version: DataTypes.BIGINT,
      // Giờ tạo / giờ sửa.
      ...times,
    },
    // defaultScope: mặc định chỉ lấy user_id và giờ tạo / sửa, KHÔNG lấy tọa độ; muốn lấy phải ghi rõ cột (giữ riêng tư vị trí).
    { defaultScope: { attributes: ["user_id", "created_at", "updated_at"] } },
  );
  // Model "service_category": danh mục dịch vụ (nhóm lớn như điện lạnh, điện nước) hiện trên app khách.
  const ServiceCategory = database.define("service_category", {
    // Khóa chính tự tăng.
    category_id: id(true),
    // Tên danh mục.
    category_name: DataTypes.STRING(200),
    // Mô tả danh mục.
    description: DataTypes.TEXT,
    // Danh mục còn hiển thị hay đã ẩn.
    is_active: DataTypes.BOOLEAN,
    // Mã icon riêng của app mobile (vd. "may-lanh"), có thể để trống.
    type_icon: DataTypes.STRING(50),
    // Tên icon Lucide (kebab-case) và màu icon hex.
    icon: DataTypes.STRING(50),
    color_icon: DataTypes.STRING(20),
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "service": từng dịch vụ cụ thể trong danh mục (tên, giá) mà khách chọn khi đặt đơn.
  const Service = database.define("service", {
    // Khóa chính tự tăng.
    service_id: id(true),
    // Danh mục chứa dịch vụ (trỏ service_category).
    category_id: DataTypes.BIGINT,
    // Tên dịch vụ.
    service_name: DataTypes.STRING(200),
    // Mô tả dịch vụ.
    description: DataTypes.TEXT,
    // Giá niêm yết của dịch vụ.
    base_price: DataTypes.DECIMAL(15, 2),
    // Dịch vụ còn bán hay đã ngưng.
    is_active: DataTypes.BOOLEAN,
    // Số ngày bảo hành của dịch vụ; NULL = dịch vụ không có bảo hành (schema.sql phần 29).
    warranty_days: DataTypes.INTEGER,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Ảnh dịch vụ (migration 20261115_service_image.sql); file nằm trong UPLOAD_DIR trên VPS.
  const ServiceImage = database.define("service_image", {
    // Khóa chính tự tăng.
    image_id: id(true),
    // Dịch vụ mà ảnh thuộc về.
    service_id: DataTypes.BIGINT,
    // Đường dẫn tương đối của file trong UPLOAD_DIR; API dựng link xem ảnh từ khóa này.
    storage_key: DataTypes.STRING(255),
    // Tên file gốc lúc tải lên.
    original_file_name: DataTypes.STRING(255),
    // Loại file (vd. image/webp).
    mime_type: DataTypes.STRING(50),
    // Dung lượng file (byte).
    file_size: DataTypes.INTEGER,
    // Chiều rộng, chiều cao của ảnh.
    width: DataTypes.INTEGER,
    height: DataTypes.INTEGER,
    // Thứ tự hiển thị trong bộ ảnh của dịch vụ.
    sort_order: DataTypes.INTEGER,
    // Ảnh đại diện; mỗi dịch vụ tối đa 1 ảnh đại diện.
    is_primary: DataTypes.BOOLEAN,
    // Tài khoản đã tải ảnh lên.
    uploaded_by: DataTypes.BIGINT,
    // Giờ tải lên (bảng này không có updated_at).
    created_at: DataTypes.DATE,
  });
  // Khóa chính kép (technician_id, category_id); maintained_by là ADMIN gán gần nhất.
  // Model "technician_specialty": thợ nào làm được danh mục dịch vụ nào (để chọn đúng thợ cho đơn).
  const TechnicianSpecialty = database.define("technician_specialty", {
    // Phần 1 của khóa kép: user_id của thợ (không tự tăng).
    technician_id: id(),
    // Phần 2 của khóa kép: danh mục thợ làm được.
    category_id: id(),
    // Tài khoản đã gán chuyên môn này gần nhất.
    maintained_by: DataTypes.BIGINT,
    // Giờ tạo / giờ sửa.
    ...times,
  });

  // Phân hệ Khách hàng & Sổ địa chỉ
  // Model "customer": hồ sơ khách hàng; có thể gắn tài khoản app (user_id) hoặc là khách gọi hotline chưa có tài khoản.
  const Customer = database.define("customer", {
    // Mã khách hàng, khóa chính tự tăng (khác với user_id của tài khoản).
    customer_id: id(true),
    // Tài khoản app của khách (1-1); NULL = khách chưa có tài khoản app.
    user_id: DataTypes.BIGINT,
    // Tên khách.
    customer_name: DataTypes.STRING(200),
    // Số điện thoại của khách.
    phone: DataTypes.STRING(30),
    // Email của khách.
    email: DataTypes.STRING(254),
    // Ghi chú về khách.
    notes: DataTypes.TEXT,
    // Số dư điểm do trigger trg_apply_point_transaction cập nhật; không ghi trực tiếp.
    points: DataTypes.INTEGER,
    // Điểm tích lũy trọn đời (không giảm khi đổi voucher), dùng để tính hạng khách; cũng do trigger cập nhật.
    lifetime_points: DataTypes.INTEGER,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "service_address": sổ địa chỉ của khách, để chọn nhanh địa chỉ khi đặt lịch trên app.
  const ServiceAddress = database.define("service_address", {
    // Khóa chính tự tăng.
    address_id: id(true),
    // Khách sở hữu địa chỉ; service kiểm tra đúng chủ trước khi cho sửa / xóa.
    customer_id: DataTypes.BIGINT,
    // Địa chỉ dạng chữ đầy đủ.
    address_text: DataTypes.TEXT,
    // Người liên hệ và SĐT tại địa chỉ đó (có thể khác chủ tài khoản).
    contact_name: DataTypes.STRING(200),
    contact_phone: DataTypes.STRING(30),
    // Địa chỉ mặc định; mỗi khách tối đa 1 địa chỉ mặc định.
    is_default: DataTypes.BOOLEAN,
    // Mã phường/xã Hà Nội sau sáp nhập (migration 20261118); NULL = địa chỉ nhập tự do trước đó.
    ward_code: DataTypes.INTEGER,
    // Tọa độ do app khách gửi (schema PHẦN 20); NULL = chưa có.
    latitude: DataTypes.DECIMAL(10, 7),
    longitude: DataTypes.DECIMAL(10, 7),
    // Giờ tạo / giờ sửa.
    ...times,
  });

  // Phân hệ Yêu cầu dịch vụ & Lịch sử
  // Model "service_request": ĐƠN sửa chữa, bảng trung tâm; thợ, báo giá, thanh toán, đánh giá... đều trỏ về đây.
  const ServiceRequest = database.define("service_request", {
    // Mã đơn dạng số, khóa chính tự tăng (chính là :id trên URL của app).
    request_id: id(true),
    // Mã đơn dạng chữ để hiển thị cho người dùng (không trùng).
    request_code: DataTypes.STRING(50),
    // Khách của đơn (trỏ customer); dùng để kiểm tra đơn có đúng của khách đang đăng nhập không.
    customer_id: DataTypes.BIGINT,
    // Tài khoản đã tạo đơn (khách tự đặt trên app, hoặc nhân viên đặt hộ).
    created_by: DataTypes.BIGINT,
    // Loại đơn: STANDARD (đơn thường) hoặc WARRANTY (đơn bảo hành).
    request_type: DataTypes.STRING(20),
    // Đơn gốc mà đơn bảo hành trỏ về; đơn thường thì NULL.
    original_request_id: DataTypes.BIGINT,
    // Khách mô tả sự cố.
    problem_description: DataTypes.TEXT,
    // Bản chụp địa chỉ, tên và SĐT liên hệ lúc đặt: khách sửa sổ địa chỉ sau này thì đơn cũ không bị đổi theo.
    service_address_snapshot: DataTypes.TEXT,
    contact_name_snapshot: DataTypes.STRING(200),
    contact_phone_snapshot: DataTypes.STRING(30),
    // Giờ hẹn khách chọn (đầu khung giờ).
    preferred_time: DataTypes.DATE,
    // Trạng thái đơn (RECEIVED, ASSIGNED, IN_PROGRESS, ..., COMPLETED, CANCELLED_...); mỗi lần đổi đều ghi request_status_history.
    request_status: DataTypes.STRING(40),
    // Hạn thanh toán.
    payment_due_date: DataTypes.DATEONLY,
    // Ngày bắt đầu và ngày hết hạn bảo hành của đơn.
    warranty_start_date: DataTypes.DATEONLY,
    warranty_end_date: DataTypes.DATEONLY,
    // Có giá trị = đơn được mở cho thợ tự nhận (giao việc 2 chế độ).
    opened_to_technicians_at: DataTypes.DATE,
    // Nguồn tạo đơn APP / HOTLINE / REWORK và mốc đã báo văn phòng "chưa có thợ nhận" (schema PHẦN 24).
    request_source: DataTypes.STRING(20),
    unassigned_alerted_at: DataTypes.DATE,
    // Màn "Xác nhận đặt lịch" của app (migration 20261110).
    // Cuối khung giờ hẹn (khách chọn một khoảng giờ).
    preferred_time_end: DataTypes.DATE,
    // Loại nơi sửa: nha-pho, chung-cu, vi-tri-cao, van-phong.
    site_condition: DataTypes.STRING(30),
    // Mã thợ khách muốn chọn (nếu có).
    preferred_technician_code: DataTypes.STRING(50),
    // Cách khách định trả tiền (CASH, BANK_TRANSFER, PAYOS...).
    preferred_payment_method: DataTypes.STRING(40),
    // Tiền hàng (tổng tiền dịch vụ) lúc đặt.
    goods_amount: DataTypes.DECIMAL(15, 2),
    // Tiền giảm giá sản phẩm lúc đặt.
    product_discount_amount: DataTypes.DECIMAL(15, 2),
    // Tiền giảm combo và tên combo được áp.
    combo_discount_amount: DataTypes.DECIMAL(15, 2),
    combo_label: DataTypes.STRING(100),
    // Voucher công khai đã áp (vd. THO20).
    voucher_id: DataTypes.BIGINT,
    // HOẶC mã trong ví của khách đã áp; DB chỉ cho dùng 1 trong 2 nguồn voucher.
    customer_voucher_id: DataTypes.BIGINT,
    // Bản chụp mã voucher đã dùng.
    voucher_code_snapshot: DataTypes.STRING(50),
    // Số tiền được giảm nhờ voucher.
    voucher_discount_amount: DataTypes.DECIMAL(15, 2),
    // Tổng tạm tính khách phải trả lúc đặt.
    estimated_total: DataTypes.DECIMAL(15, 2),
    // Hạng khách lúc đặt: member / silver / gold / diamond.
    customer_tier_code: DataTypes.STRING(20),
    // Số ngày bảo hành chụp lúc đặt (số lớn nhất trong các dịch vụ có bảo hành); NULL = đơn không bảo hành.
    warranty_days: DataTypes.INTEGER,
    // % giảm tiền vật tư theo hạng khách.
    tier_part_discount_percent: DataTypes.DECIMAL(5, 2),
    // Thợ đến muộn bao nhiêu phút.
    late_minutes: DataTypes.INTEGER,
    // Mức muộn: soft / mid / severe.
    late_tier: DataTypes.STRING(10),
    // % bồi thường cho khách khi thợ muộn.
    late_compensation_percent: DataTypes.DECIMAL(5, 2),
    // Mức bồi thường tối đa (đồng).
    late_compensation_max: DataTypes.DECIMAL(15, 2),
    // Đơn bảo hành thợ xác định ngoài bảo hành (migration 20261117) -> tính tiền như đơn thường.
    // Thời điểm xác định ngoài bảo hành.
    out_of_warranty_at: DataTypes.DATE,
    // Lý do ngoài bảo hành (bắt buộc khi có out_of_warranty_at).
    out_of_warranty_reason: DataTypes.TEXT,
    // Tọa độ nhà khách chụp lúc đặt (schema PHẦN 20), dùng kiểm tra bán kính check-in.
    service_latitude: DataTypes.DECIMAL(10, 7),
    service_longitude: DataTypes.DECIMAL(10, 7),
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "service_request_service": các dòng dịch vụ trong 1 đơn (giống giỏ hàng: dịch vụ nào, giá bao nhiêu, mấy cái).
  const ServiceRequestService = database.define("service_request_service", {
    // Khóa chính tự tăng của từng dòng.
    request_service_id: id(true),
    // Đơn chứa dòng này.
    request_id: DataTypes.BIGINT,
    // Dịch vụ được chọn (trỏ service).
    service_id: DataTypes.BIGINT,
    // Bản chụp tên dịch vụ lúc đặt: đổi tên dịch vụ sau này không làm đổi đơn cũ.
    service_name_snapshot: DataTypes.STRING(200),
    // Đơn giá thực tế áp cho dòng này lúc đặt.
    selected_price: DataTypes.DECIMAL(15, 2),
    // Số lượng (1-20).
    quantity: DataTypes.INTEGER,
    // Giá niêm yết lúc đặt (không nhỏ hơn selected_price), để biết phần được giảm.
    list_price_snapshot: DataTypes.DECIMAL(15, 2),
    // Ghi chú cho dòng dịch vụ.
    notes: DataTypes.TEXT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "request_status_history": nhật ký mọi lần đơn đổi trạng thái (ai đổi, từ gì sang gì, lý do).
  const RequestStatusHistory = database.define("request_status_history", {
    // Khóa chính tự tăng.
    history_id: id(true),
    // Đơn bị đổi trạng thái.
    request_id: DataTypes.BIGINT,
    // Tài khoản đã đổi; NULL = hệ thống tự đổi (tác vụ định kỳ).
    changed_by: DataTypes.BIGINT,
    // Trạng thái cũ (có thể NULL).
    previous_status: DataTypes.STRING(40),
    // Trạng thái mới.
    new_status: DataTypes.STRING(40),
    // Lý do đổi (vd. lý do hủy).
    reason: DataTypes.TEXT,
    // Thời điểm đổi trạng thái.
    changed_at: DataTypes.DATE,
    // Giờ ghi dòng (bảng nhật ký chỉ thêm, không sửa nên không có updated_at).
    created_at: DataTypes.DATE,
  });
  // Mọi lần đổi trạng thái đơn đều ghi 1 dòng lịch sử -> phát realtime tại đây cho đủ mọi luồng
  // (đặt đơn, gán thợ, thợ làm việc, thanh toán, hủy, scheduler...). Chỉ phát sau khi commit.
  // afterCreate: Sequelize tự gọi hàm này ngay sau mỗi lần RequestStatusHistory.create(...) ghi xong 1 dòng.
  // row = dòng vừa tạo; options = tùy chọn của lệnh create (có transaction nếu đang chạy trong transaction).
  RequestStatusHistory.addHook("afterCreate", (row, options) => {
    // Gói dữ liệu gửi cho app / web: chỉ những gì cần để cập nhật màn hình, không có dữ liệu nhạy cảm.
    const payload = {
      // Mã đơn; toId đổi chuỗi BIGINT thành số cho app dễ so sánh.
      request_id: toId(row.request_id),
      // Trạng thái cũ; không có thì gửi null để JSON luôn có trường này.
      previous_status: row.previous_status ?? null,
      // Trạng thái mới của đơn.
      new_status: row.new_status,
      // Thời điểm đổi dạng chuỗi ISO; thiếu changed_at thì lấy created_at, thiếu nữa thì lấy giờ hiện tại.
      changed_at: new Date(row.changed_at ?? row.created_at ?? Date.now()).toISOString(),
    };
    // Gửi sự kiện "request:status" vào phòng của đơn: app nào đã đăng ký theo dõi đơn này (đã kiểm tra quyền) sẽ nhận.
    // Truyền options để hub chờ transaction commit rồi mới phát; transaction bị hủy (rollback) thì không phát.
    realtimeHub.toRequest(row.request_id, "request:status", payload, options);
    // Gửi cùng sự kiện vào phòng văn phòng để màn điều phối trên web cập nhật ngay.
    realtimeHub.toOffice("request:status", payload, options);
  });
  // Model "repair_visit": một LƯỢT thợ đến nhà khách cho 1 đơn (1 đơn có thể có nhiều lượt đến).
  const RepairVisit = database.define("repair_visit", {
    // Khóa chính tự tăng.
    visit_id: id(true),
    // Đơn mà lượt đến này thuộc về.
    request_id: DataTypes.BIGINT,
    // Lượt thứ mấy của đơn (1, 2, ...).
    visit_number: DataTypes.BIGINT,
    // Giờ hẹn bắt đầu và kết thúc của lượt đến.
    scheduled_start: DataTypes.DATE,
    scheduled_end: DataTypes.DATE,
    // Trạng thái lượt: SCHEDULED, IN_PROGRESS, WORK_COMPLETED, REVISION_REQUIRED, CANCELLED.
    visit_status: DataTypes.STRING(40),
    // Lý do cần thêm lượt sau và phần việc còn lại (khi chưa xong trong 1 lượt).
    follow_up_reason: DataTypes.TEXT,
    remaining_work: DataTypes.TEXT,
    // Biên bản của thợ: việc đã làm, kết quả chạy thử, kết quả bàn giao cho khách.
    work_performed: DataTypes.TEXT,
    testing_result: DataTypes.TEXT,
    handover_result: DataTypes.TEXT,
    // Hoàn tất kỹ thuật toàn visit và đề nghị kéo dài gần nhất (RP3 RepairVisit).
    // Lúc lượt đến được xác nhận hoàn tất kỹ thuật.
    technical_completed_at: DataTypes.DATE,
    // Người xin kéo dài giờ làm và lúc xin.
    extension_requested_by: DataTypes.BIGINT,
    extension_requested_at: DataTypes.DATE,
    // Giờ kết thúc mới được đề xuất (có thể chưa biết).
    proposed_end: DataTypes.DATE,
    // Lý do xin kéo dài.
    extension_reason: DataTypes.TEXT,
    // Kết quả đề nghị: PENDING (chờ duyệt), APPROVED (đồng ý), REJECTED (từ chối).
    extension_status: DataTypes.STRING(20),
    // Người duyệt, lúc duyệt và ghi chú khi duyệt đề nghị kéo dài.
    extension_decided_by: DataTypes.BIGINT,
    extension_decided_at: DataTypes.DATE,
    extension_decision_notes: DataTypes.TEXT,
    // Mảng JSON các mục an toàn thợ đã xác nhận khi hoàn thành.
    safety_checklist: DataTypes.JSONB,
    // Chữ ký / xác nhận của khách (chuỗi, không bắt buộc).
    customer_signature: DataTypes.TEXT,
    // Giờ tạo / giờ sửa.
    ...times,
  });

  // Phân hệ Điều phối thợ & Chẩn đoán hiện trường
  // Model "technician_assignment": giao 1 thợ cho 1 lượt đến; đổi thợ thì kết thúc dòng cũ và tạo dòng mới.
  const TechnicianAssignment = database.define("technician_assignment", {
    // Khóa chính tự tăng.
    assignment_id: id(true),
    // Lượt đến được giao (trỏ repair_visit).
    visit_id: DataTypes.BIGINT,
    // Thợ được giao (user_id của thợ); service dùng để kiểm tra thợ có quyền thao tác lượt này không.
    technician_id: DataTypes.BIGINT,
    // ended_at = kết thúc hành chính (đổi/hủy thợ); completed_at = thợ tự xác nhận xong phần việc (RP3).
    // Người giao việc; thợ tự nhận hoặc hệ thống tự gán thì cột này bằng chính thợ.
    assigned_by: DataTypes.BIGINT,
    // Lúc giao việc.
    assigned_at: DataTypes.DATE,
    // Lúc kết thúc phân công (đổi / hủy thợ).
    ended_at: DataTypes.DATE,
    // Trạng thái phân công: ACTIVE (đang giao), ENDED (đã kết thúc), CANCELLED (đã hủy).
    assignment_status: DataTypes.STRING(40),
    // Ghi chú khi giao việc.
    notes: DataTypes.TEXT,
    // Khung giờ dự kiến riêng của thợ này.
    planned_start: DataTypes.DATE,
    planned_end: DataTypes.DATE,
    // Lúc thợ bắt đầu làm.
    started_at: DataTypes.DATE,
    // Lúc thợ xác nhận xong phần việc.
    completed_at: DataTypes.DATE,
    // Ghi chú khi thợ báo xong.
    completion_note: DataTypes.TEXT,
    // MANAGER = Manager phân công; SELF_ACCEPT = thợ tự nhận đơn được mở trên app.
    // Ngoài ra còn SYSTEM = hệ thống tự gán thợ phù hợp (schema PHẦN 23).
    assignment_source: DataTypes.STRING(20),
    // Lý do kết thúc phân công.
    end_reason: DataTypes.TEXT,
    // Hành trình từng thợ: xuất phát -> đến nơi (check-in GPS).
    // Lúc thợ bấm xuất phát.
    travel_started_at: DataTypes.DATE,
    // Lúc thợ check-in đã đến nơi.
    arrived_at: DataTypes.DATE,
    // Tọa độ và độ chính xác GPS lúc check-in.
    check_in_latitude: DataTypes.DECIMAL(10, 7),
    check_in_longitude: DataTypes.DECIMAL(10, 7),
    check_in_accuracy: DataTypes.DECIMAL(10, 2),
    // Tác vụ định kỳ đã báo "quá giờ hẹn thợ chưa xuất phát" (schema PHẦN 24).
    late_alerted_at: DataTypes.DATE,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "diagnosis": kết quả thợ kiểm tra / chẩn đoán lỗi tại nhà khách trong 1 lượt đến.
  const Diagnosis = database.define("diagnosis", {
    // Khóa chính tự tăng.
    diagnosis_id: id(true),
    // Lượt đến mà thợ chẩn đoán.
    visit_id: DataTypes.BIGINT,
    // Người ghi chẩn đoán.
    recorded_by: DataTypes.BIGINT,
    // Triệu chứng hỏng.
    symptoms: DataTypes.TEXT,
    // Phát hiện / nguyên nhân thợ tìm ra.
    findings: DataTypes.TEXT,
    // Đề xuất cách sửa.
    repair_recommendation: DataTypes.TEXT,
    // Lúc ghi chẩn đoán.
    recorded_at: DataTypes.DATE,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "material": danh mục vật tư / linh kiện (tên, đơn vị tính, đơn giá).
  const Material = database.define("material", {
    // Khóa chính tự tăng.
    material_id: id(true),
    // Tên vật tư.
    material_name: DataTypes.STRING(200),
    // Đơn vị tính (cái, mét...).
    unit_of_measure: DataTypes.STRING(50),
    // Đơn giá niêm yết (có thể để trống).
    unit_price: DataTypes.DECIMAL(12, 2),
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "material_usage": vật tư thợ thực tế đã dùng trong 1 lượt đến.
  const MaterialUsage = database.define("material_usage", {
    // Khóa chính tự tăng.
    usage_id: id(true),
    // Lượt đến đã dùng vật tư.
    visit_id: DataTypes.BIGINT,
    // Vật tư đã dùng (trỏ material).
    material_id: DataTypes.BIGINT,
    // Người ghi nhận.
    recorded_by: DataTypes.BIGINT,
    // Số lượng đã dùng (cho phép số lẻ, vd. 1.5 mét).
    used_quantity: DataTypes.DECIMAL(12, 3),
    // Ghi chú.
    notes: DataTypes.TEXT,
    // Lúc ghi nhận.
    recorded_at: DataTypes.DATE,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "quotation": BÁO GIÁ gửi khách duyệt (báo giá đầu hoặc báo giá phát sinh) của 1 đơn.
  const Quotation = database.define("quotation", {
    // Khóa chính tự tăng.
    quotation_id: id(true),
    // Mã báo giá để hiển thị (không trùng).
    quotation_code: DataTypes.STRING(50),
    // Đơn mà báo giá thuộc về.
    request_id: DataTypes.BIGINT,
    // Người lập báo giá.
    created_by: DataTypes.BIGINT,
    // INITIAL (báo giá đầu) hoặc SUPPLEMENTAL (báo giá phát sinh thêm).
    quotation_type: DataTypes.STRING(30),
    // DRAFT (nháp), SENT (đã gửi khách), REVISION_REQUESTED (khách đòi báo lại), APPROVED, REJECTED.
    quotation_status: DataTypes.STRING(30),
    // Tổng tiền báo giá.
    total_amount: DataTypes.DECIMAL(15, 2),
    // Lúc gửi báo giá cho khách.
    sent_at: DataTypes.DATE,
    // Quyết định của khách: APPROVED (đồng ý) hoặc REJECTED (từ chối).
    customer_decision: DataTypes.STRING(20),
    // Lúc khách quyết định.
    decided_at: DataTypes.DATE,
    // Khách quyết định bằng cách nào: APP, VERBAL (nói miệng), SIGNATURE (ký).
    decision_method: DataTypes.STRING(30),
    // Người ghi nhận quyết định của khách.
    decision_recorded_by: DataTypes.BIGINT,
    // Lý do khách từ chối.
    rejection_reason: DataTypes.TEXT,
    // Khách bấm "Yêu cầu báo giá lại" (quotation_status = REVISION_REQUESTED).
    revision_note: DataTypes.TEXT,
    // Tác vụ định kỳ đã nhắc khách trả lời báo giá (schema PHẦN 24).
    reminded_at: DataTypes.DATE,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "quotation_item": từng dòng trong báo giá (dịch vụ, vật tư, tiền công, khác).
  const QuotationItem = database.define("quotation_item", {
    // Khóa chính tự tăng.
    quotation_item_id: id(true),
    // Báo giá chứa dòng này.
    quotation_id: DataTypes.BIGINT,
    // Dòng dịch vụ của đơn mà dòng báo giá tính tiền (nếu là dịch vụ).
    request_service_id: DataTypes.BIGINT,
    // Vật tư mà dòng báo giá tính tiền (nếu là vật tư); không có cả 2 cùng lúc.
    material_id: DataTypes.BIGINT,
    // Loại dòng: SERVICE, MATERIAL, LABOR (tiền công), OTHER.
    item_type: DataTypes.STRING(30),
    // Bản chụp mô tả dòng lúc lập báo giá.
    description_snapshot: DataTypes.STRING(255),
    // Số lượng (cho phép số lẻ).
    quantity: DataTypes.DECIMAL(12, 3),
    // Đơn giá.
    unit_price: DataTypes.DECIMAL(15, 2),
    // Linh kiện thợ mua ngoài (khách duyệt trong báo giá) và ảnh biên lai mua hàng (schema PHẦN 25).
    is_external_purchase: DataTypes.BOOLEAN,
    receipt_attachment_id: DataTypes.BIGINT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "customer_review": khách đánh giá thợ sau khi đơn hoàn thành (mỗi đơn chỉ 1 đánh giá).
  const CustomerReview = database.define("customer_review", {
    // Khóa chính tự tăng.
    review_id: id(true),
    // Đơn được đánh giá (không trùng: 1 đơn chỉ đánh giá 1 lần).
    request_id: DataTypes.BIGINT,
    // Khách đánh giá.
    customer_id: DataTypes.BIGINT,
    // Thợ được đánh giá.
    technician_id: DataTypes.BIGINT,
    // Số sao tổng (1-5).
    rating: DataTypes.INTEGER,
    // Nhận xét bằng chữ.
    review_text: DataTypes.TEXT,
    // Điểm 1-5 cho đúng giờ, thái độ, chuyên môn.
    punctuality_rating: DataTypes.INTEGER,
    attitude_rating: DataTypes.INTEGER,
    expertise_rating: DataTypes.INTEGER,
    // Giờ tạo / giờ sửa.
    ...times,
  });

  // Ca làm & lịch sử đổi lịch (Manager)
  // Model "technician_shift": ca làm việc của thợ (khung giờ thợ làm được, để biết giao việc cho ai).
  const TechnicianShift = database.define("technician_shift", {
    // Khóa chính tự tăng.
    shift_id: id(true),
    // Thợ của ca.
    technician_id: DataTypes.BIGINT,
    // Giờ bắt đầu và kết thúc ca.
    starts_at: DataTypes.DATE,
    ends_at: DataTypes.DATE,
    // Trạng thái ca: AVAILABLE (làm được), UNAVAILABLE (không làm được), CANCELLED (đã hủy).
    shift_status: DataTypes.STRING(20),
    // Lý do (bắt buộc khi ca không phải AVAILABLE).
    status_reason: DataTypes.TEXT,
    // Người tạo ca và người sửa ca gần nhất.
    created_by: DataTypes.BIGINT,
    updated_by: DataTypes.BIGINT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "schedule_change_history": nhật ký đổi giờ hẹn của lượt đến (giờ cũ -> giờ mới, ai đổi, lý do).
  const ScheduleChangeHistory = database.define("schedule_change_history", {
    // Khóa chính tự tăng.
    change_id: id(true),
    // Lượt đến bị đổi lịch.
    visit_id: DataTypes.BIGINT,
    // Phân công thợ liên quan (nếu có).
    assignment_id: DataTypes.BIGINT,
    // Người đổi lịch.
    changed_by: DataTypes.BIGINT,
    // Khung giờ cũ.
    old_start: DataTypes.DATE,
    old_end: DataTypes.DATE,
    // Khung giờ mới.
    new_start: DataTypes.DATE,
    new_end: DataTypes.DATE,
    // Lý do đổi lịch.
    reason: DataTypes.TEXT,
    // Lúc đổi.
    changed_at: DataTypes.DATE,
    // Giờ tạo / giờ sửa.
    ...times,
  });

  // Duyệt kết quả, nghiệm thu, hóa đơn & tệp đính kèm (Office Staff)
  // Model "repair_result_review": văn phòng duyệt kết quả sửa của 1 lượt đến (đạt, hay yêu cầu thợ sửa lại).
  const RepairResultReview = database.define("repair_result_review", {
    // Khóa chính tự tăng.
    review_id: id(true),
    // Lượt đến được duyệt.
    visit_id: DataTypes.BIGINT,
    // Người duyệt.
    reviewed_by: DataTypes.BIGINT,
    // Kết quả: APPROVED (đạt) hoặc CORRECTION_REQUIRED (phải sửa lại).
    review_outcome: DataTypes.STRING(40),
    // Nội dung yêu cầu sửa lại.
    correction_request: DataTypes.TEXT,
    // Ghi chú khi duyệt.
    review_notes: DataTypes.TEXT,
    // Lúc duyệt.
    reviewed_at: DataTypes.DATE,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "acceptance_record": biên bản nghiệm thu đơn với khách (đạt / không đạt).
  const AcceptanceRecord = database.define("acceptance_record", {
    // Khóa chính tự tăng.
    acceptance_id: id(true),
    // Đơn được nghiệm thu.
    request_id: DataTypes.BIGINT,
    // Người lập biên bản (tài khoản "system" khi hệ thống tự nghiệm thu sau khi khách trả đủ qua payOS).
    recorded_by: DataTypes.BIGINT,
    // Thời điểm nghiệm thu.
    acceptance_date: DataTypes.DATE,
    // Kết quả: PASSED (đạt) hoặc FAILED (không đạt).
    acceptance_outcome: DataTypes.STRING(40),
    // Khách xác nhận bằng: APP_SIGNATURE, OTP, PAPER (giấy), PAYOS_AUTO (tự động khi trả đủ qua payOS).
    customer_confirmation_method: DataTypes.STRING(40),
    // Ghi chú.
    notes: DataTypes.TEXT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "invoice_record": hóa đơn của đơn sửa chữa.
  const InvoiceRecord = database.define("invoice_record", {
    // Khóa chính tự tăng.
    invoice_id: id(true),
    // Đơn của hóa đơn.
    request_id: DataTypes.BIGINT,
    // Người lập hóa đơn.
    recorded_by: DataTypes.BIGINT,
    // Số / mã tham chiếu của hóa đơn.
    invoice_reference: DataTypes.STRING(100),
    // Ngày xuất hóa đơn.
    issued_date: DataTypes.DATEONLY,
    // Số tiền hóa đơn.
    invoice_amount: DataTypes.DECIMAL(15, 2),
    // Trạng thái: ISSUED (đã xuất), CANCELLED (đã hủy), PAID (đã thanh toán).
    invoice_status: DataTypes.STRING(40),
    // Ghi chú.
    notes: DataTypes.TEXT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Mỗi tệp thuộc đúng 1 chủ: request / visit / diagnosis / acceptance / invoice (ràng buộc ở DB).
  // Model "attachment": ảnh / tệp đính kèm (ảnh trước - sau khi sửa, ảnh sự cố, giấy tờ, biên lai...).
  const Attachment = database.define("attachment", {
    // Khóa chính tự tăng.
    attachment_id: id(true),
    // 5 cột chủ của tệp: đơn, lượt đến, chẩn đoán, biên bản nghiệm thu, hóa đơn; chỉ 1 cột có giá trị.
    request_id: DataTypes.BIGINT,
    visit_id: DataTypes.BIGINT,
    diagnosis_id: DataTypes.BIGINT,
    acceptance_id: DataTypes.BIGINT,
    invoice_id: DataTypes.BIGINT,
    // Người tải lên.
    uploaded_by: DataTypes.BIGINT,
    // Loại ảnh của lượt đến: BEFORE_REPAIR, AFTER_REPAIR, PROBLEM_PHOTO, DOCUMENT (chỉ dùng khi tệp thuộc visit).
    evidence_type: DataTypes.STRING(30),
    // Tên file gốc.
    original_file_name: DataTypes.STRING(255),
    // Đường dẫn nơi lưu file.
    storage_reference: DataTypes.STRING(1000),
    // Loại file (vd. image/jpeg).
    mime_type: DataTypes.STRING(150),
    // Dung lượng file (byte).
    file_size: DataTypes.BIGINT,
    // Mô tả tệp.
    description: DataTypes.TEXT,
    // Lúc tải lên.
    uploaded_at: DataTypes.DATE,
    // Bước quy trình mà ảnh làm minh chứng (chỉ gắn thêm, không tính là chủ của tệp).
    procedure_step_id: DataTypes.BIGINT,
    // Giờ tạo / giờ sửa.
    ...times,
  });

  // Thanh toán, bàn giao tiền & công nợ
  // Model "payment": mỗi khoản tiền khách trả cho đơn (1 đơn có thể trả nhiều lần).
  const Payment = database.define("payment", {
    // Khóa chính tự tăng.
    payment_id: id(true),
    // Đơn được trả tiền.
    request_id: DataTypes.BIGINT,
    // Số tiền của khoản này (lớn hơn 0).
    amount: DataTypes.DECIMAL(15, 2),
    // Cách trả: CASH (tiền mặt), BANK_TRANSFER, PAYOS, VNPAY...
    payment_method: DataTypes.STRING(40),
    // DIRECT (trả trực tiếp) hoặc ONLINE (qua cổng thanh toán).
    payment_channel: DataTypes.STRING(40),
    // PENDING (đang chờ), CONFIRMED (đã xác nhận), FAILED (thất bại).
    payment_status: DataTypes.STRING(40),
    // Mã giao dịch tham chiếu (vd. mã chuyển khoản).
    transaction_reference: DataTypes.STRING(200),
    // Lúc trả tiền.
    paid_at: DataTypes.DATE,
    // Người ghi nhận khoản tiền vào hệ thống.
    recorded_by: DataTypes.BIGINT,
    // Người cầm tiền (vd. thợ thu tiền mặt, sau đó nộp về văn phòng).
    received_by: DataTypes.BIGINT,
    // Ghi chú.
    notes: DataTypes.TEXT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "online_payment_transaction": giao dịch qua cổng thanh toán online (hiện dùng payOS) của 1 đơn.
  const OnlinePaymentTransaction = database.define(
    // Tên bảng.
    "online_payment_transaction",
    // Danh sách cột.
    {
      // Khóa chính tự tăng.
      online_transaction_id: id(true),
      // Khoản payment tương ứng (mỗi payment tối đa 1 giao dịch online; cột có thể trống).
      payment_id: DataTypes.BIGINT,
      // Đơn được thanh toán.
      request_id: DataTypes.BIGINT,
      // Tên cổng thanh toán (vd. PAYOS).
      provider: DataTypes.STRING(100),
      // Mã giao dịch phía cổng (payOS: orderCode).
      provider_transaction_reference: DataTypes.STRING(200),
      // Số tiền yêu cầu khách trả.
      requested_amount: DataTypes.DECIMAL(15, 2),
      // INITIATED (đã tạo), SUCCESS (đã nhận tiền), FAILED (thất bại).
      transaction_status: DataTypes.STRING(40),
      // Lúc tạo giao dịch.
      initiated_at: DataTypes.DATE,
      // Lúc cổng xác nhận đã nhận tiền.
      confirmed_at: DataTypes.DATE,
      // Dữ liệu link payOS (paymentLinkId, checkoutUrl, qrCode, tài khoản nhận, nội dung CK, hạn) - schema.sql 20261119.
      provider_payload: DataTypes.JSONB,
      // Giờ tạo / giờ sửa.
      ...times,
    },
  );
  // Model "collection_handover": một đợt thợ nộp tiền mặt đã thu của khách về văn phòng.
  const CollectionHandover = database.define("collection_handover", {
    // Khóa chính tự tăng.
    handover_id: id(true),
    // Thợ nộp tiền.
    technician_id: DataTypes.BIGINT,
    // Nhân viên xác nhận đã nhận tiền.
    confirmed_by: DataTypes.BIGINT,
    // Lúc thợ nộp và lúc văn phòng xác nhận.
    submitted_at: DataTypes.DATE,
    confirmed_at: DataTypes.DATE,
    // SUBMITTED (đã nộp), CONFIRMED (đã nhận), REJECTED (bị từ chối).
    handover_status: DataTypes.STRING(40),
    // Ghi chú.
    notes: DataTypes.TEXT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Khóa chính kép (handover_id, payment_id); payment_id duy nhất: mỗi khoản chỉ nộp 1 đợt.
  // Model "collection_handover_item": các khoản payment nằm trong 1 đợt nộp tiền.
  const CollectionHandoverItem = database.define("collection_handover_item", {
    // Phần 1 của khóa kép: đợt nộp tiền (không tự tăng).
    handover_id: id(),
    // Phần 2 của khóa kép: khoản tiền được nộp.
    payment_id: id(),
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "receivable_follow_up": nhật ký văn phòng nhắc nợ khách với đơn còn nợ tiền.
  const ReceivableFollowUp = database.define("receivable_follow_up", {
    // Khóa chính tự tăng.
    follow_up_id: id(true),
    // Đơn còn nợ.
    request_id: DataTypes.BIGINT,
    // Nhân viên ghi nhận.
    recorded_by: DataTypes.BIGINT,
    // Lúc liên hệ nhắc nợ.
    follow_up_at: DataTypes.DATE,
    // Kết quả lần nhắc nợ.
    collection_outcome: DataTypes.TEXT,
    // Khách cam kết trả thế nào.
    payment_commitment: DataTypes.TEXT,
    // Ngày khách hẹn trả.
    promised_payment_date: DataTypes.DATEONLY,
    // Ghi chú.
    notes: DataTypes.TEXT,
    // Giờ tạo / giờ sửa.
    ...times,
  });

  // App Khách hàng & Thợ: giao việc 2 chế độ, tiến độ, thông báo
  // Model "open_request_decline": thợ từ chối 1 đơn đang mở cho thợ tự nhận -> đơn đó không hiện lại cho thợ này.
  const OpenRequestDecline = database.define("open_request_decline", {
    // Khóa chính kép (request_id, technician_id): mỗi thợ từ chối 1 đơn tối đa 1 dòng.
    request_id: id(),
    technician_id: id(),
    // Lý do từ chối.
    reason: DataTypes.TEXT,
    // Lúc từ chối (bảng này không có created_at / updated_at).
    declined_at: DataTypes.DATE,
  });
  // Model "repair_progress_update": thợ cập nhật % tiến độ sửa trong 1 lượt đến.
  const RepairProgressUpdate = database.define("repair_progress_update", {
    // Khóa chính tự tăng.
    progress_id: id(true),
    // Lượt đến.
    visit_id: DataTypes.BIGINT,
    // Phân công của thợ cập nhật (có thể trống).
    assignment_id: DataTypes.BIGINT,
    // Người cập nhật.
    recorded_by: DataTypes.BIGINT,
    // % hoàn thành (0-100).
    progress_percent: DataTypes.SMALLINT,
    // Ghi chú tiến độ.
    note: DataTypes.TEXT,
    // Lúc cập nhật.
    recorded_at: DataTypes.DATE,
  });
  // Các bước thực hiện (schema PHẦN 19): quy trình mẫu theo dịch vụ và bản chụp vào từng dòng dịch vụ của đơn.
  // procedureFields: nhóm cột dùng chung cho 2 bảng bước quy trình bên dưới, viết 1 lần rồi trải vào bằng ...procedureFields.
  const procedureFields = {
    // Số thứ tự bước (1-30).
    step_no: DataTypes.SMALLINT,
    // Tên bước.
    title: DataTypes.STRING(200),
    // Mảng JSON các việc nhỏ cần tick trong bước.
    items: DataTypes.JSONB,
    // Mảng JSON các chỉ số cần đo, dạng [{ key, label, unit }].
    measures: DataTypes.JSONB,
    // Bước bắt buộc chụp ảnh minh chứng.
    require_photo: DataTypes.BOOLEAN,
    // Bước bắt buộc (không được bỏ qua).
    is_required: DataTypes.BOOLEAN,
  };
  // Model "service_procedure_step": quy trình MẪU của từng dịch vụ (khách xem trước khi đặt).
  const ServiceProcedureStep = database.define("service_procedure_step", {
    // Khóa chính tự tăng.
    template_step_id: id(true),
    // Dịch vụ sở hữu quy trình mẫu.
    service_id: DataTypes.BIGINT,
    // Trải 6 cột chung ở trên (step_no, title, items...).
    ...procedureFields,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "request_procedure_step": bản chụp quy trình vào từng dòng dịch vụ của đơn lúc đặt; thợ tick từng bước.
  // Chụp lại nên sửa quy trình mẫu sau này không làm đổi đơn cũ.
  const RequestProcedureStep = database.define("request_procedure_step", {
    // Khóa chính tự tăng.
    step_id: id(true),
    // Đơn chứa bước.
    request_id: DataTypes.BIGINT,
    // Dòng dịch vụ của đơn mà bước thuộc về.
    request_service_id: DataTypes.BIGINT,
    // 6 cột chung, chép từ quy trình mẫu lúc đặt.
    ...procedureFields,
    // PENDING (chưa làm), DONE (đã xong), SKIPPED (bỏ qua, chỉ với bước không bắt buộc).
    step_status: DataTypes.STRING(20),
    // Mảng JSON các việc nhỏ thợ đã tick.
    checked_items: DataTypes.JSONB,
    // Object JSON số đo thợ nhập, dạng { key: giá trị }.
    measurements: DataTypes.JSONB,
    // Ghi chú của thợ cho bước.
    note: DataTypes.TEXT,
    // Lúc xong bước và người làm.
    done_at: DataTypes.DATE,
    done_by: DataTypes.BIGINT,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "notification": hộp thông báo trong app của từng tài khoản.
  const Notification = database.define("notification", {
    // Khóa chính tự tăng.
    notification_id: id(true),
    // Tài khoản nhận thông báo.
    recipient_id: DataTypes.BIGINT,
    // Loại thông báo, chữ IN HOA (vd. PAYMENT_RECEIVED, REQUEST_CANCELLED).
    notification_type: DataTypes.STRING(40),
    // Tiêu đề thông báo.
    title: DataTypes.STRING(200),
    // Nội dung thông báo.
    body: DataTypes.TEXT,
    // Icon ngắn hiển thị cạnh thông báo (vd. emoji 💰).
    icon: DataTypes.STRING(16),
    // Đơn liên quan (để bấm vào mở đơn); có thể trống.
    request_id: DataTypes.BIGINT,
    // Đã đọc hay chưa.
    is_read: DataTypes.BOOLEAN,
    // Lúc tạo thông báo.
    created_at: DataTypes.DATE,
    // Lúc đọc (có giá trị khi is_read = true).
    read_at: DataTypes.DATE,
  });

  // Điểm và voucher (migration 20261110)
  // PUBLIC có voucher_code; REDEEM / LATE_COMPENSATION / APOLOGY là mẫu có code_prefix để phát mã vào ví.
  // Model "voucher": mã giảm giá công khai, hoặc MẪU để phát mã riêng vào ví của khách.
  const Voucher = database.define("voucher", {
    // Khóa chính tự tăng.
    voucher_id: id(true),
    // Nguồn: PUBLIC (công khai), REDEEM (đổi điểm), LATE_COMPENSATION (bồi thường thợ muộn), APOLOGY (xin lỗi).
    voucher_source: DataTypes.STRING(30),
    // Mã công khai khách tự gõ (vd. THO20); chỉ voucher PUBLIC mới có.
    voucher_code: DataTypes.STRING(50),
    // Tiền tố để sinh mã riêng vào ví (vd. DIEM20K); chỉ voucher mẫu mới có.
    code_prefix: DataTypes.STRING(20),
    // Mô tả hiển thị trên app (vd. "Giảm 20.000đ cho đơn từ 150.000đ").
    label: DataTypes.STRING(200),
    // Giảm theo số tiền HOẶC theo %, DB chỉ cho có 1 trong 2.
    discount_amount: DataTypes.DECIMAL(15, 2),
    discount_percent: DataTypes.DECIMAL(5, 2),
    // Mức giảm tối đa (dùng khi giảm theo %).
    max_discount_amount: DataTypes.DECIMAL(15, 2),
    // Giá trị đơn tối thiểu để dùng được voucher.
    min_order_amount: DataTypes.DECIMAL(15, 2),
    // Số điểm cần để đổi (chỉ voucher REDEEM mới có).
    point_cost: DataTypes.INTEGER,
    // Số ngày dùng được của mã phát vào ví, tính từ lúc phát; trống = mã không hết hạn.
    valid_days: DataTypes.INTEGER,
    // Khoảng thời gian voucher có hiệu lực.
    valid_from: DataTypes.DATE,
    valid_to: DataTypes.DATE,
    // Bật / tắt voucher.
    is_active: DataTypes.BOOLEAN,
    // Giờ tạo / giờ sửa.
    ...times,
  });
  // Model "customer_voucher": VÍ voucher của khách; mỗi mã riêng được phát cho khách là 1 dòng.
  const CustomerVoucher = database.define("customer_voucher", {
    // Khóa chính tự tăng.
    customer_voucher_id: id(true),
    // Khách sở hữu mã.
    customer_id: DataTypes.BIGINT,
    // Mẫu voucher đã sinh ra mã này.
    voucher_id: DataTypes.BIGINT,
    // Mã riêng (không trùng) khách dùng khi đặt đơn.
    voucher_code: DataTypes.STRING(50),
    // AVAILABLE (còn dùng được), USED (đã dùng), EXPIRED (hết hạn).
    voucher_status: DataTypes.STRING(20),
    // Đơn gây ra việc phát mã (vd. bồi thường thợ đến muộn, xin lỗi đổi thợ).
    source_request_id: DataTypes.BIGINT,
    // Đơn đã dùng mã này.
    used_request_id: DataTypes.BIGINT,
    // Lúc phát mã.
    issued_at: DataTypes.DATE,
    // Hạn dùng.
    expires_at: DataTypes.DATE,
    // Lúc dùng (có giá trị khi voucher_status = USED).
    used_at: DataTypes.DATE,
  });
  // Sổ điểm chỉ thêm dòng; trigger cập nhật customer.points / lifetime_points.
  // Model "loyalty_point_transaction": từng lần cộng / trừ điểm của khách (lịch sử điểm).
  const LoyaltyPointTransaction = database.define("loyalty_point_transaction", {
    // Khóa chính tự tăng.
    point_transaction_id: id(true),
    // Khách được cộng / trừ điểm.
    customer_id: DataTypes.BIGINT,
    // Lý do: ORDER_COMPLETED (xong đơn), REVIEW (đánh giá), REDEEM (đổi voucher), ADJUSTMENT (điều chỉnh).
    reason_type: DataTypes.STRING(30),
    // Số điểm thay đổi: dương = cộng, âm = trừ.
    points_delta: DataTypes.INTEGER,
    // Dòng mô tả hiển thị trong lịch sử điểm.
    title: DataTypes.STRING(255),
    // Đơn liên quan (nếu có); mỗi đơn chỉ được cộng điểm xong đơn 1 lần và điểm đánh giá 1 lần.
    request_id: DataTypes.BIGINT,
    // Mã trong ví liên quan (vd. mã vừa đổi bằng điểm).
    customer_voucher_id: DataTypes.BIGINT,
    // Người tạo dòng (có thể trống).
    created_by: DataTypes.BIGINT,
    // Lúc ghi (sổ chỉ thêm dòng, không sửa nên không có updated_at).
    created_at: DataTypes.DATE,
  });

  // ===== QUAN HỆ GIỮA CÁC BẢNG (associations) =====
  // belongsTo = bảng này giữ cột khóa ngoại trỏ sang bảng kia (nhiều -> 1, hoặc 1 -> 1).
  // hasMany = 1 dòng ở bảng này có nhiều dòng ở bảng kia; hasOne = chỉ có 1 dòng; belongsToMany = nhiều - nhiều qua bảng nối.
  // as = tên gọi khi lấy kèm: include: [{ model: X, as: "tên" }] -> Sequelize tự JOIN, kết quả nằm ở thuộc tính "tên".
  // foreignKey = cột dùng để nối 2 bảng. Khai báo ở đây chỉ để Sequelize biết cách JOIN, không tạo / sửa khóa ngoại trong DB.
  // Thường khai báo cả 2 chiều (A.belongsTo(B) và B.hasMany(A)) để truy vấn từ phía nào cũng được.
  // Phân công thợ thuộc 1 lượt đến; include "visit" để từ việc của thợ lấy ra lượt đến và request_id của đơn.
  TechnicianAssignment.belongsTo(RepairVisit, {
    // Tên khi include: assignment.visit.
    as: "visit",
    // Cột nối: visit_id nằm trong bảng technician_assignment.
    foreignKey: "visit_id",
  });
  // Chiều ngược lại: 1 lượt đến có nhiều phân công thợ (đổi thợ, hoặc nhiều thợ); văn phòng include "assignments" khi duyệt kết quả.
  RepairVisit.hasMany(TechnicianAssignment, {
    as: "assignments",
    foreignKey: "visit_id",
  });
  // 1 lượt đến có nhiều bản chẩn đoán; app thợ include "diagnoses" khi xem chi tiết việc.
  RepairVisit.hasMany(Diagnosis, { as: "diagnoses", foreignKey: "visit_id" });
  // Chẩn đoán thuộc 1 lượt đến.
  Diagnosis.belongsTo(RepairVisit, { as: "visit", foreignKey: "visit_id" });
  // 1 lượt đến có nhiều dòng vật tư đã dùng (include "material_usages").
  RepairVisit.hasMany(MaterialUsage, {
    as: "material_usages",
    foreignKey: "visit_id",
  });
  // Dòng vật tư đã dùng thuộc 1 lượt đến.
  MaterialUsage.belongsTo(RepairVisit, { as: "visit", foreignKey: "visit_id" });
  // Dòng vật tư đã dùng trỏ tới vật tư trong danh mục; include "material" để lấy tên, đơn vị tính.
  MaterialUsage.belongsTo(Material, {
    as: "material",
    foreignKey: "material_id",
  });
  // 1 đơn có nhiều báo giá; chi tiết đơn (app khách, app thợ) include "quotations".
  ServiceRequest.hasMany(Quotation, {
    as: "quotations",
    foreignKey: "request_id",
  });
  // Báo giá thuộc 1 đơn.
  Quotation.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  // 1 báo giá có nhiều dòng; include "items" để hiện chi tiết từng dòng của báo giá.
  Quotation.hasMany(QuotationItem, { as: "items", foreignKey: "quotation_id" });
  // Dòng báo giá thuộc 1 báo giá.
  QuotationItem.belongsTo(Quotation, {
    as: "quotation",
    foreignKey: "quotation_id",
  });
  // 1 đơn có tối đa 1 đánh giá; chi tiết đơn của khách include "review" để biết đơn đã được đánh giá chưa.
  ServiceRequest.hasOne(CustomerReview, {
    as: "review",
    foreignKey: "request_id",
  });
  // Đánh giá thuộc 1 đơn.
  CustomerReview.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });

  // Tài khoản thuộc 1 vai trò; include "role" để biết tài khoản là khách, thợ hay nhân viên.
  UserAccount.belongsTo(Role, { as: "role", foreignKey: "role_id" });
  // Tài khoản có 1 hồ sơ cá nhân; include "profile" để lấy họ tên, SĐT (vd. tên thợ hiện cho khách / văn phòng).
  UserAccount.hasOne(UserInformation, { as: "profile", foreignKey: "user_id" });
  // Hồ sơ thuộc 1 chức vụ; include "position" để hiện chức vụ trong danh sách nhân sự.
  UserInformation.belongsTo(Position, {
    as: "position",
    foreignKey: "position_id",
  });
  // Chiều ngược lại: 1 chức vụ có nhiều nhân sự.
  Position.hasMany(UserInformation, {
    as: "employees",
    foreignKey: "position_id",
  });
  // Chức vụ thuộc 1 vai trò (có thể trống).
  Position.belongsTo(Role, { as: "role", foreignKey: "role_id" });
  // Vai trò - quyền là quan hệ nhiều - nhiều, nối qua bảng role_permission.
  Role.belongsToMany(Permission, {
    // include "permissions" để lấy danh sách quyền của 1 vai trò.
    as: "permissions",
    // Bảng nối ở giữa.
    through: RolePermission,
    // Cột trong bảng nối trỏ về vai trò.
    foreignKey: "role_id",
    // Cột trong bảng nối trỏ về quyền.
    otherKey: "permission_id",
  });
  // Chiều ngược lại: 1 quyền được gán cho nhiều vai trò (include "roles").
  Permission.belongsToMany(Role, {
    as: "roles",
    through: RolePermission,
    foreignKey: "permission_id",
    otherKey: "role_id",
  });
  // Dịch vụ thuộc 1 danh mục; danh mục dịch vụ include "category" để lấy tên, icon của danh mục.
  Service.belongsTo(ServiceCategory, {
    as: "category",
    foreignKey: "category_id",
  });
  // Chiều ngược lại: 1 danh mục có nhiều dịch vụ.
  ServiceCategory.hasMany(Service, {
    as: "services",
    foreignKey: "category_id",
  });
  // 1 dịch vụ có nhiều ảnh.
  Service.hasMany(ServiceImage, { as: "images", foreignKey: "service_id" });
  // Ảnh thuộc 1 dịch vụ.
  ServiceImage.belongsTo(Service, { as: "service", foreignKey: "service_id" });
  // 1 thợ (tài khoản) có nhiều chuyên môn; include "specialties" để lọc thợ làm được 1 danh mục.
  UserAccount.hasMany(TechnicianSpecialty, {
    as: "specialties",
    foreignKey: "technician_id",
  });
  // Chuyên môn trỏ tới 1 danh mục dịch vụ; include "category" để lấy tên danh mục.
  TechnicianSpecialty.belongsTo(ServiceCategory, {
    as: "category",
    foreignKey: "category_id",
  });

  // Quan hệ Customer & Service Request
  // Hồ sơ khách gắn với 1 tài khoản app (include "account").
  Customer.belongsTo(UserAccount, { as: "account", foreignKey: "user_id" });
  // Chiều ngược lại: từ tài khoản tìm ra hồ sơ khách (include "customer").
  UserAccount.hasOne(Customer, { as: "customer", foreignKey: "user_id" });
  // 1 khách có nhiều địa chỉ trong sổ địa chỉ.
  Customer.hasMany(ServiceAddress, {
    as: "addresses",
    foreignKey: "customer_id",
  });
  // Địa chỉ thuộc 1 khách.
  ServiceAddress.belongsTo(Customer, {
    as: "customer",
    foreignKey: "customer_id",
  });

  // Đơn thuộc 1 khách; include "customer" (lọc theo customer.user_id) để chỉ lấy đơn của đúng người đang đăng nhập.
  ServiceRequest.belongsTo(Customer, {
    as: "customer",
    foreignKey: "customer_id",
  });
  // Chiều ngược lại: 1 khách có nhiều đơn.
  Customer.hasMany(ServiceRequest, {
    as: "requests",
    foreignKey: "customer_id",
  });
  // Đơn có 1 người tạo (khách tự đặt hoặc nhân viên đặt hộ).
  ServiceRequest.belongsTo(UserAccount, {
    as: "creator",
    foreignKey: "created_by",
  });

  // 1 đơn có nhiều dòng dịch vụ; include "items" để lấy các dịch vụ của đơn.
  ServiceRequest.hasMany(ServiceRequestService, {
    as: "items",
    foreignKey: "request_id",
  });
  // Dòng dịch vụ thuộc 1 đơn.
  ServiceRequestService.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  // Dòng dịch vụ trỏ tới dịch vụ gốc trong danh mục.
  ServiceRequestService.belongsTo(Service, {
    as: "service",
    foreignKey: "service_id",
  });
  // 1 dịch vụ có nhiều bước quy trình mẫu.
  Service.hasMany(ServiceProcedureStep, { as: "procedure_steps", foreignKey: "service_id" });
  // 1 dòng dịch vụ của đơn có nhiều bước đã chụp; include "procedure_steps" để app hiện danh sách bước.
  ServiceRequestService.hasMany(RequestProcedureStep, { as: "procedure_steps", foreignKey: "request_service_id" });
  // Bước của đơn thuộc 1 dòng dịch vụ.
  RequestProcedureStep.belongsTo(ServiceRequestService, { as: "request_service", foreignKey: "request_service_id" });
  // 1 bước có nhiều ảnh minh chứng (nối qua attachment.procedure_step_id); include "photos" để đếm / hiện ảnh của bước.
  RequestProcedureStep.hasMany(Attachment, { as: "photos", foreignKey: "procedure_step_id" });

  // 1 đơn có nhiều lượt thợ đến; chi tiết đơn include "visits".
  ServiceRequest.hasMany(RepairVisit, {
    as: "visits",
    foreignKey: "request_id",
  });
  // Lượt đến thuộc 1 đơn; include "request" để từ lượt đến lấy mã đơn, trạng thái đơn.
  RepairVisit.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });

  // 1 đơn có nhiều dòng lịch sử trạng thái; chi tiết đơn của khách include "status_history" để hiện lịch sử trạng thái.
  ServiceRequest.hasMany(RequestStatusHistory, {
    as: "status_history",
    foreignKey: "request_id",
  });
  // Dòng lịch sử thuộc 1 đơn.
  RequestStatusHistory.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  // Dòng lịch sử có 1 người đổi (nối qua cột changed_by).
  RequestStatusHistory.belongsTo(UserAccount, {
    as: "author",
    foreignKey: "changed_by",
  });

  // Ca làm & đổi lịch
  // Ca làm thuộc 1 thợ; include "technician" (kèm "profile") để hiện tên thợ của ca.
  TechnicianShift.belongsTo(UserAccount, {
    as: "technician",
    foreignKey: "technician_id",
  });
  // Chiều ngược lại: 1 thợ có nhiều ca làm.
  UserAccount.hasMany(TechnicianShift, {
    as: "shifts",
    foreignKey: "technician_id",
  });
  // 1 lượt đến có nhiều lần đổi lịch.
  RepairVisit.hasMany(ScheduleChangeHistory, {
    as: "schedule_changes",
    foreignKey: "visit_id",
  });
  // Lần đổi lịch thuộc 1 lượt đến.
  ScheduleChangeHistory.belongsTo(RepairVisit, {
    as: "visit",
    foreignKey: "visit_id",
  });
  // Lần đổi lịch có thể gắn với 1 phân công thợ.
  ScheduleChangeHistory.belongsTo(TechnicianAssignment, {
    as: "assignment",
    foreignKey: "assignment_id",
  });
  // Phân công trỏ tới tài khoản thợ; include "technician" (kèm "profile") để hiện tên thợ được giao.
  TechnicianAssignment.belongsTo(UserAccount, {
    as: "technician",
    foreignKey: "technician_id",
  });

  // Duyệt kết quả, nghiệm thu, hóa đơn, tệp đính kèm
  // 1 lượt đến có nhiều lần văn phòng duyệt kết quả.
  RepairVisit.hasMany(RepairResultReview, {
    as: "result_reviews",
    foreignKey: "visit_id",
  });
  // Lần duyệt thuộc 1 lượt đến.
  RepairResultReview.belongsTo(RepairVisit, {
    as: "visit",
    foreignKey: "visit_id",
  });
  // 1 đơn có nhiều biên bản nghiệm thu.
  ServiceRequest.hasMany(AcceptanceRecord, {
    as: "acceptances",
    foreignKey: "request_id",
  });
  // Biên bản nghiệm thu thuộc 1 đơn.
  AcceptanceRecord.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  // 1 đơn có nhiều hóa đơn.
  ServiceRequest.hasMany(InvoiceRecord, {
    as: "invoices",
    foreignKey: "request_id",
  });
  // Hóa đơn thuộc 1 đơn.
  InvoiceRecord.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  // 5 quan hệ dưới: tệp đính kèm có thể thuộc đơn, lượt đến, chẩn đoán, biên bản nghiệm thu hoặc hóa đơn (cùng tên "attachments").
  // Tệp của đơn.
  ServiceRequest.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "request_id",
  });
  // Tệp của lượt đến (ảnh trước / sau khi sửa...).
  RepairVisit.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "visit_id",
  });
  // Tệp của bản chẩn đoán.
  Diagnosis.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "diagnosis_id",
  });
  // Tệp của biên bản nghiệm thu.
  AcceptanceRecord.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "acceptance_id",
  });
  // Tệp của hóa đơn.
  InvoiceRecord.hasMany(Attachment, {
    as: "attachments",
    foreignKey: "invoice_id",
  });

  // Thanh toán, bàn giao tiền, công nợ
  // 1 đơn có nhiều khoản thanh toán (trả nhiều lần).
  ServiceRequest.hasMany(Payment, { as: "payments", foreignKey: "request_id" });
  // Khoản thanh toán thuộc 1 đơn; include "request" để lấy mã đơn của khoản tiền.
  Payment.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });
  // 1 khoản thanh toán có tối đa 1 giao dịch online.
  Payment.hasOne(OnlinePaymentTransaction, {
    as: "online_transaction",
    foreignKey: "payment_id",
  });
  // Giao dịch online trỏ về khoản thanh toán của nó.
  OnlinePaymentTransaction.belongsTo(Payment, {
    as: "payment",
    foreignKey: "payment_id",
  });
  // 1 đơn có thể có nhiều giao dịch online.
  ServiceRequest.hasMany(OnlinePaymentTransaction, {
    as: "online_transactions",
    foreignKey: "request_id",
  });
  // Đợt nộp tiền thuộc 1 thợ; include "technician" để hiện tên thợ nộp tiền.
  CollectionHandover.belongsTo(UserAccount, {
    as: "technician",
    foreignKey: "technician_id",
  });
  // 1 đợt nộp tiền gồm nhiều khoản payment (include "items").
  CollectionHandover.hasMany(CollectionHandoverItem, {
    as: "items",
    foreignKey: "handover_id",
  });
  // Khoản trong đợt nộp thuộc 1 đợt; include "handover" để biết trạng thái đợt (đã nộp / đã nhận).
  CollectionHandoverItem.belongsTo(CollectionHandover, {
    as: "handover",
    foreignKey: "handover_id",
  });
  // Khoản trong đợt nộp trỏ tới 1 payment; include "payment" để lấy số tiền, ngày trả.
  CollectionHandoverItem.belongsTo(Payment, {
    as: "payment",
    foreignKey: "payment_id",
  });
  // 1 đơn có nhiều lần nhắc nợ.
  ServiceRequest.hasMany(ReceivableFollowUp, {
    as: "receivable_follow_ups",
    foreignKey: "request_id",
  });
  // Lần nhắc nợ thuộc 1 đơn.
  ReceivableFollowUp.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });

  // App Khách hàng & Thợ
  // 1 đơn đang mở có thể bị nhiều thợ từ chối.
  ServiceRequest.hasMany(OpenRequestDecline, {
    as: "declines",
    foreignKey: "request_id",
  });
  // 1 lượt đến có nhiều lần cập nhật tiến độ; app thợ include "progress_updates" khi xem chi tiết việc.
  RepairVisit.hasMany(RepairProgressUpdate, {
    as: "progress_updates",
    foreignKey: "visit_id",
  });
  // Lần cập nhật tiến độ thuộc 1 lượt đến.
  RepairProgressUpdate.belongsTo(RepairVisit, {
    as: "visit",
    foreignKey: "visit_id",
  });
  // Thông báo gửi tới 1 tài khoản.
  Notification.belongsTo(UserAccount, {
    as: "recipient",
    foreignKey: "recipient_id",
  });
  // Thông báo có thể gắn với 1 đơn.
  Notification.belongsTo(ServiceRequest, {
    as: "request",
    foreignKey: "request_id",
  });

  // Đơn có thể dùng 1 voucher công khai.
  ServiceRequest.belongsTo(Voucher, { as: "voucher", foreignKey: "voucher_id" });
  // HOẶC dùng 1 mã trong ví của khách (tên "wallet_voucher").
  ServiceRequest.belongsTo(CustomerVoucher, { as: "wallet_voucher", foreignKey: "customer_voucher_id" });
  // 1 khách có nhiều mã trong ví.
  Customer.hasMany(CustomerVoucher, { as: "vouchers", foreignKey: "customer_id" });
  // Mã trong ví thuộc 1 khách.
  CustomerVoucher.belongsTo(Customer, { as: "customer", foreignKey: "customer_id" });
  // Mã trong ví sinh ra từ 1 mẫu voucher; include "voucher" để lấy mức giảm, mô tả của mẫu.
  CustomerVoucher.belongsTo(Voucher, { as: "voucher", foreignKey: "voucher_id" });
  // 1 khách có nhiều dòng lịch sử điểm.
  Customer.hasMany(LoyaltyPointTransaction, { as: "point_transactions", foreignKey: "customer_id" });
  // Dòng lịch sử điểm thuộc 1 khách.
  LoyaltyPointTransaction.belongsTo(Customer, { as: "customer", foreignKey: "customer_id" });
  // Dòng lịch sử điểm có thể gắn với 1 đơn.
  LoyaltyPointTransaction.belongsTo(ServiceRequest, { as: "request", foreignKey: "request_id" });
  // Dòng lịch sử điểm có thể gắn với 1 mã trong ví (vd. mã vừa đổi bằng điểm).
  LoyaltyPointTransaction.belongsTo(CustomerVoucher, { as: "wallet_voucher", foreignKey: "customer_voucher_id" });

  // Gom mọi model vào 1 object, khóa = đúng tên bảng; repository lấy ra bằng models.service_request, models.payment...
  const models = {
    // Phân quyền, menu, tài khoản, hồ sơ, vị trí GPS, chức vụ.
    role: Role,
    permission: Permission,
    role_permission: RolePermission,
    menu: Menu,
    user_account: UserAccount,
    user_information: UserInformation,
    user_location_state: UserLocationState,
    position: Position,
    // Danh mục dịch vụ, dịch vụ, chuyên môn thợ.
    service_category: ServiceCategory,
    service: Service,
    technician_specialty: TechnicianSpecialty,
    // Khách hàng và sổ địa chỉ.
    customer: Customer,
    service_address: ServiceAddress,
    // Đơn, dòng dịch vụ của đơn, lịch sử trạng thái, lượt đến, phân công thợ.
    service_request: ServiceRequest,
    service_request_service: ServiceRequestService,
    request_status_history: RequestStatusHistory,
    repair_visit: RepairVisit,
    technician_assignment: TechnicianAssignment,
    // Chẩn đoán, vật tư, báo giá, đánh giá.
    diagnosis: Diagnosis,
    material: Material,
    material_usage: MaterialUsage,
    quotation: Quotation,
    quotation_item: QuotationItem,
    customer_review: CustomerReview,
    // Ca làm và lịch sử đổi lịch.
    technician_shift: TechnicianShift,
    schedule_change_history: ScheduleChangeHistory,
    // Duyệt kết quả, nghiệm thu, hóa đơn, tệp đính kèm.
    repair_result_review: RepairResultReview,
    acceptance_record: AcceptanceRecord,
    invoice_record: InvoiceRecord,
    attachment: Attachment,
    // Thanh toán, giao dịch online, nộp tiền mặt, nhắc nợ.
    payment: Payment,
    online_payment_transaction: OnlinePaymentTransaction,
    collection_handover: CollectionHandover,
    collection_handover_item: CollectionHandoverItem,
    receivable_follow_up: ReceivableFollowUp,
    // Bảng phục vụ app: thợ từ chối đơn mở, tiến độ, thông báo.
    open_request_decline: OpenRequestDecline,
    repair_progress_update: RepairProgressUpdate,
    notification: Notification,
    // Voucher, ví voucher, sổ điểm.
    voucher: Voucher,
    customer_voucher: CustomerVoucher,
    loyalty_point_transaction: LoyaltyPointTransaction,
    // Ảnh dịch vụ và các bước quy trình (mẫu + bản chụp vào đơn).
    service_image: ServiceImage,
    service_procedure_step: ServiceProcedureStep,
    request_procedure_step: RequestProcedureStep,
  };
  // Lưu bộ model vào bộ nhớ đệm theo kết nối, lần gọi sau trả lại ngay (dòng if ở đầu hàm).
  registry.set(database, models);
  // Trả bộ model cho nơi gọi (orm-context.js, repository, test).
  return models;
}
