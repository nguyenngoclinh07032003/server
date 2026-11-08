import { icons } from 'lucide';

// Tên chuẩn của Lucide là kebab-case ("air-vent", "arrow-down-0-1"); thư viện export theo PascalCase ("AirVent").
const toPascalCase = (name) => name.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');

// Chỉ nhận đúng tên kebab-case có trong bộ icon Lucide đã cài.
export function isLucideIconName(name) {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && Object.hasOwn(icons, toPascalCase(name));
}
