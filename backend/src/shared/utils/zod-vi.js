import { z } from 'zod';

// Câu lỗi mặc định của Zod bằng tiếng Việt (FE hiển thị thẳng errors[].message cho người dùng).
// Chỉ áp dụng khi schema KHÔNG tự ghi message riêng. Nạp một lần qua shared/utils/validation.js.
const TYPE_LABEL = {
  string: 'chuỗi', number: 'số', bigint: 'số', boolean: 'đúng/sai', date: 'ngày', array: 'danh sách', object: 'đối tượng',
};

function viErrorMap(issue, ctx) {
  switch (issue.code) {
    case z.ZodIssueCode.invalid_type:
      if (issue.received === 'undefined' || issue.received === 'null') return { message: 'Trường này là bắt buộc.' };
      return { message: `Giá trị phải là ${TYPE_LABEL[issue.expected] ?? issue.expected}.` };
    case z.ZodIssueCode.too_small:
      if (issue.type === 'string') {
        return { message: Number(issue.minimum) <= 1 ? 'Trường này không được để trống.' : `Tối thiểu ${issue.minimum} ký tự.` };
      }
      if (issue.type === 'array') return { message: `Cần ít nhất ${issue.minimum} mục.` };
      if (issue.type === 'number' || issue.type === 'bigint') {
        return { message: issue.inclusive ? `Giá trị phải từ ${issue.minimum} trở lên.` : `Giá trị phải lớn hơn ${issue.minimum}.` };
      }
      return { message: 'Giá trị quá nhỏ.' };
    case z.ZodIssueCode.too_big:
      if (issue.type === 'string') return { message: `Tối đa ${issue.maximum} ký tự.` };
      if (issue.type === 'array') return { message: `Tối đa ${issue.maximum} mục.` };
      if (issue.type === 'number' || issue.type === 'bigint') {
        return { message: issue.inclusive ? `Giá trị tối đa là ${issue.maximum}.` : `Giá trị phải nhỏ hơn ${issue.maximum}.` };
      }
      return { message: 'Giá trị quá lớn.' };
    case z.ZodIssueCode.invalid_string:
      if (issue.validation === 'email') return { message: 'Email không hợp lệ.' };
      if (issue.validation === 'url') return { message: 'Đường dẫn không hợp lệ.' };
      if (issue.validation === 'datetime') return { message: 'Thời gian không hợp lệ (định dạng ISO 8601).' };
      if (issue.validation === 'date') return { message: 'Ngày không hợp lệ (định dạng YYYY-MM-DD).' };
      if (issue.validation === 'time') return { message: 'Giờ không hợp lệ (định dạng HH:mm).' };
      return { message: 'Định dạng không hợp lệ.' };
    case z.ZodIssueCode.invalid_enum_value:
      return { message: `Giá trị không hợp lệ. Chỉ nhận: ${issue.options.join(', ')}.` };
    case z.ZodIssueCode.invalid_literal:
      return { message: 'Giá trị không hợp lệ.' };
    case z.ZodIssueCode.unrecognized_keys:
      return { message: `Trường không được hỗ trợ: ${issue.keys.join(', ')}.` };
    case z.ZodIssueCode.invalid_date:
      return { message: 'Ngày không hợp lệ.' };
    case z.ZodIssueCode.not_multiple_of:
      return { message: `Giá trị phải là bội số của ${issue.multipleOf}.` };
    case z.ZodIssueCode.invalid_union:
    case z.ZodIssueCode.invalid_union_discriminator:
    case z.ZodIssueCode.invalid_arguments:
    case z.ZodIssueCode.invalid_return_type:
    case z.ZodIssueCode.invalid_intersection_types:
    case z.ZodIssueCode.not_finite:
    case z.ZodIssueCode.custom:
      return { message: 'Giá trị không hợp lệ.' };
    default:
      return { message: ctx.defaultError };
  }
}

z.setErrorMap(viErrorMap);
