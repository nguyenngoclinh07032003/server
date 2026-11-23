// icons: bộ biểu tượng của thư viện Lucide (object tên biểu tượng -> dữ liệu hình).
import { icons } from 'lucide';

// Tên chuẩn của Lucide là kebab-case ("air-vent", "arrow-down-0-1"); thư viện export theo PascalCase ("AirVent").
// toPascalCase: tách theo "-", viết hoa chữ cái đầu mỗi phần rồi nối lại ("air-vent" -> "AirVent").
const toPascalCase = (name) => name.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');

// Chỉ nhận đúng tên kebab-case có trong bộ icon Lucide đã cài.
// Dùng khi admin chọn biểu tượng cho menu / danh mục dịch vụ, để app/web hiển thị được icon.
export function isLucideIconName(name) {
  // Regex (mẫu kiểm tra chuỗi): chỉ chữ thường/số nối bằng "-"; VÀ tên đó phải có trong bộ icons.
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && Object.hasOwn(icons, toPascalCase(name));
}
