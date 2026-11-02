import { HttpStatus } from './http-status.js';
import { AppError } from '../../utils/app-error.js';

/**
 * Lớp lỗi cơ sở (Base Exception) cho toàn bộ domain exceptions.
 * Kế thừa từ AppError để tương thích hoàn toàn với middleware errorHandler tập trung,
 * mang theo mã trạng thái HTTP chuẩn (status), mã lỗi máy đọc được (code),
 * thông điệp nhân văn (message) và chi tiết lỗi (details).
 */
export class AppException extends AppError {
  /**
   * @param {number} status Mã trạng thái HTTP (vd: 400, 401, 403, 404, 409, 422)
   * @param {string} code Mã lỗi định danh máy (vd: 'RESOURCE_NOT_FOUND')
   * @param {string} message Thông báo chi tiết
   * @param {Array|Record<string, unknown>} [details=[]] Chi tiết lỗi bổ sung
   */
  constructor(status, code, message, details = []) {
    const normalizedDetails = Array.isArray(details)
      ? details
      : details && typeof details === 'object'
        ? [details]
        : [];
    super(status, code, message, normalizedDetails);
    this.name = this.constructor.name;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

/**
 * 404 Not Found - Bản ghi được yêu cầu không tồn tại trong hệ thống.
 * Ví dụ: Danh mục id '999' không tồn tại.
 */
export class ResourceNotFoundException extends AppException {
  constructor(resource, identifier) {
    const msg = identifier === undefined
      ? `${resource} không tồn tại trong hệ thống.`
      : `${resource} '${identifier}' không tồn tại trong hệ thống.`;
    super(HttpStatus.NOT_FOUND, 'RESOURCE_NOT_FOUND', msg, [{ resource, identifier }]);
  }
}

/**
 * 409 Conflict - Vi phạm ràng buộc duy nhất (Unique Constraint).
 * Ví dụ: Tên danh mục dịch vụ đã tồn tại.
 */
export class DuplicateResourceException extends AppException {
  constructor(resource, fields = []) {
    const fieldList = Array.isArray(fields) ? fields : [fields];
    const fieldNames = fieldList.join(', ');
    const msg = `${resource} với ${fieldNames} này đã tồn tại trong hệ thống.`;
    super(HttpStatus.CONFLICT, 'DUPLICATE_RESOURCE', msg, [{ resource, fields: fieldList }]);
  }
}

/**
 * 409 Conflict / 400 Bad Request - Vi phạm ràng buộc khóa ngoại (Foreign Key).
 * Bản ghi tham chiếu không tồn tại, hoặc đang được liên kết ở bảng khác không thể xóa/sửa.
 */
export class ForeignKeyException extends AppException {
  constructor(resource, field) {
    const msg = field === undefined
      ? `${resource} tham chiếu đến bản ghi không tồn tại, hoặc vẫn đang được liên kết ở nơi khác.`
      : `${resource}.${field} tham chiếu đến bản ghi không tồn tại.`;
    super(HttpStatus.CONFLICT, 'FOREIGN_KEY_VIOLATION', msg, [{ resource, field }]);
  }
}

/**
 * 400 Bad Request / 422 Unprocessable Entity - Vi phạm quy tắc nghiệp vụ hệ thống.
 * Ví dụ: Gán chuyên môn cho tài khoản không phải là THỢ, hoặc danh mục đang bị vô hiệu hóa.
 */
export class BusinessRuleException extends AppException {
  constructor(message, code = 'BUSINESS_RULE_VIOLATION', details = []) {
    super(HttpStatus.BAD_REQUEST, code, message, details);
  }
}

/**
 * 400 Bad Request - Dữ liệu yêu cầu từ client không hợp lệ hoặc thiếu thông tin cần thiết.
 */
export class BadRequestException extends AppException {
  constructor(message = 'Dữ liệu yêu cầu không hợp lệ.', code = 'BAD_REQUEST', details = []) {
    super(HttpStatus.BAD_REQUEST, code, message, details);
  }
}

/**
 * 400 Bad Request - Dữ liệu không vượt qua được kiểm tra Schema (Zod / Validator).
 */
export class ValidationException extends AppException {
  constructor(message = 'Dữ liệu đầu vào không hợp lệ.', details = []) {
    super(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', message, details);
  }
}

/**
 * 401 Unauthorized - Chưa đăng nhập hoặc Token phiên làm việc không hợp lệ / hết hạn.
 */
export class UnauthorizedException extends AppException {
  constructor(message = 'Chưa đăng nhập hoặc phiên làm việc không hợp lệ.', code = 'UNAUTHENTICATED', details = []) {
    super(HttpStatus.UNAUTHORIZED, code, message, details);
  }
}

/**
 * 403 Forbidden - Không có quyền hạn truy cập tài nguyên (RBAC kiểm tra thất bại).
 */
export class ForbiddenException extends AppException {
  constructor(message = 'Bạn không có quyền thực hiện thao tác này.', code = 'FORBIDDEN', details = []) {
    super(HttpStatus.FORBIDDEN, code, message, details);
  }
}

/**
 * 409 Conflict - Xung đột trạng thái tài nguyên hoặc điều kiện xử lý đồng thời.
 */
export class ConflictException extends AppException {
  constructor(message = 'Trạng thái dữ liệu bị xung đột.', code = 'CONFLICT', details = []) {
    super(HttpStatus.CONFLICT, code, message, details);
  }
}

