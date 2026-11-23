// Bọc hàm async: nếu service ném lỗi thì chuyển lỗi về error-handler chung (không làm sập server).
import { asyncHandler } from '../../shared/utils/async-handler.js';
// Hàm trả kết quả thành công theo mẫu chung { success: true, code, message, data }.
import { success } from '../../shared/utils/response.js';

// Tạo controller ("lễ tân") cho đơn sửa chữa của khách: nhận req từ routes, gọi service, trả res cho app.
// service: "bộ não" xử lý nghiệp vụ đơn (tạo từ createCustomerRequestsService).
export function createCustomerRequestsController(service) {
  // Trả về một object gồm các hàm xử lý; routes.js gắn từng hàm vào đúng đường dẫn API.
  return {
    // create: khách đặt đơn mới (POST /customer/requests, app bấm "Đặt lịch").
    create: asyncHandler(async (req, res) => {
      // result = đơn vừa tạo; user_id lấy từ token đăng nhập (không tin id app gửi), req.body = dữ liệu form đặt lịch.
      const result = await service.createRequest(req.auth.account.user_id, req.body);
      // Trả kết quả thành công cho app.
      return success(res, {
        // 201 = "đã tạo mới" (chuẩn HTTP khi tạo bản ghi).
        status: 201,
        // code/message: mã và câu thông báo để app biết thao tác nào vừa thành công.
        code: 'REQUEST_CREATED',
        message: 'Repair request created.',
        // data: chi tiết đơn vừa tạo để app hiện màn "Đặt lịch thành công".
        data: result,
      });
    }),

    // list: danh sách đơn của khách (GET /customer/requests, màn "Đơn của tôi").
    list: asyncHandler(async (req, res) => {
      // req.query = bộ lọc trên URL (trạng thái, tìm mã đơn, khoảng ngày, trang); result = danh sách + phân trang.
      const result = await service.listRequests(req.auth.account.user_id, req.query);
      // Trả danh sách đơn cho app.
      return success(res, {
        // Mã + câu báo "đã lấy danh sách đơn".
        code: 'REQUESTS_RETRIEVED',
        message: 'Requests retrieved.',
        // data: { items, pagination } để app vẽ danh sách và nút sang trang.
        data: result,
      });
    }),

    // detail: chi tiết một đơn (GET /customer/requests/:id).
    detail: asyncHandler(async (req, res) => {
      // req.params.id = mã đơn trên URL; service kiểm tra đơn có đúng của khách đang đăng nhập không.
      const result = await service.getRequestDetail(req.auth.account.user_id, req.params.id);
      // Trả chi tiết đơn cho app.
      return success(res, {
        // Mã + câu báo "đã lấy chi tiết đơn".
        code: 'REQUEST_DETAIL_RETRIEVED',
        message: 'Request details retrieved.',
        // data: toàn bộ thông tin đơn (dịch vụ, thợ, báo giá, thanh toán, bảo hành...).
        data: result,
      });
    }),

    // cancel: khách hủy đơn (PATCH /customer/requests/:id/cancel).
    cancel: asyncHandler(async (req, res) => {
      // req.body chứa reason = lý do hủy; service kiểm tra đơn còn được hủy không rồi đổi trạng thái.
      const result = await service.cancelRequest(req.auth.account.user_id, req.params.id, req.body);
      // Trả kết quả hủy cho app.
      return success(res, {
        // Mã + câu báo "đơn đã hủy".
        code: 'REQUEST_CANCELLED',
        message: 'Repair request cancelled.',
        // data: mã đơn + trạng thái mới để app cập nhật giao diện.
        data: result,
      });
    }),

    // decideQuotation: khách trả lời báo giá của thợ (POST /customer/requests/:id/quotation-decision).
    decideQuotation: asyncHandler(async (req, res) => {
      // req.body chứa decision (APPROVED / REJECTED / REVISE) và lý do nếu từ chối.
      const result = await service.decideQuotation(req.auth.account.user_id, req.params.id, req.body);
      // Trả kết quả cho app.
      return success(res, {
        // Mã + câu báo "đã ghi nhận câu trả lời báo giá".
        code: 'QUOTATION_DECIDED',
        message: 'Quotation response recorded.',
        // data: trạng thái báo giá và trạng thái đơn sau khi khách quyết định.
        data: result,
      });
    }),

    // submitReview: khách đánh giá thợ sau khi đơn hoàn thành (POST /customer/requests/:id/review).
    submitReview: asyncHandler(async (req, res) => {
      // req.body chứa số sao (rating) + nhận xét; service kiểm tra đơn đã xong và chưa đánh giá.
      const result = await service.submitReview(req.auth.account.user_id, req.params.id, req.body);
      // Trả kết quả cho app.
      return success(res, {
        // 201 vì vừa tạo mới một bản ghi đánh giá.
        status: 201,
        // Mã + câu báo "đã gửi đánh giá".
        code: 'REVIEW_SUBMITTED',
        message: 'Service review submitted.',
        // data: đánh giá vừa lưu (kèm điểm thưởng nếu có).
        data: result,
      });
    }),
  };
}
