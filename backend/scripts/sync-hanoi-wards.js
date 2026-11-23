// Cập nhật danh sách phường/xã Hà Nội (sau sáp nhập, hiệu lực 01/07/2025 - Nghị quyết 1656/NQ-UBTVQH15)
// từ API công khai provinces.open-api.vn (v2 = đơn vị hành chính 2 cấp mới).
//
//   npm run sync:hanoi-wards            -> ghi đè src/modules/locations/hanoi-wards.json
//   npm run sync:hanoi-wards -- <file>  -> đọc từ file JSON đã tải sẵn (máy không ra được Internet)
//
// Server KHÔNG gọi API này lúc chạy: dữ liệu nằm sẵn trong repo, đổi thì chạy lại script rồi commit.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HANOI_PROVINCE_CODE = 1;
const SOURCE_URL = `https://provinces.open-api.vn/api/v2/p/${HANOI_PROVINCE_CODE}?depth=2`;
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'modules', 'locations', 'hanoi-wards.json');

// Lấy dữ liệu từ file truyền vào (nếu có), không thì gọi API (timeout 20 giây).
async function load() {
  const file = process.argv[2];
  if (file) return JSON.parse(readFileSync(file, 'utf8'));
  const res = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${SOURCE_URL}`);
  return res.json();
}

const raw = await load();
if (Number(raw.code) !== HANOI_PROVINCE_CODE || !Array.isArray(raw.wards)) {
  throw new Error('Unexpected payload: not the Hà Nội province with a wards list.');
}
const wards = raw.wards
  .filter((w) => Number(w.province_code) === HANOI_PROVINCE_CODE)
  .map((w) => ({ code: Number(w.code), name: String(w.name).trim(), division_type: String(w.division_type).trim() }))
  .sort((a, b) => a.code - b.code);
if (wards.length < 100) throw new Error(`Only ${wards.length} wards received, refusing to overwrite.`);

const out = {
  source: SOURCE_URL,
  legal_basis: 'Nghị quyết 1656/NQ-UBTVQH15 (sắp xếp ĐVHC cấp xã của TP Hà Nội)',
  effective_from: '2025-07-01',
  fetched_at: new Date().toISOString().slice(0, 10),
  province: { code: HANOI_PROVINCE_CODE, name: String(raw.name).trim() },
  wards,
};
writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log(`Wrote ${wards.length} wards to ${OUT}`);
