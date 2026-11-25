import { TECH_POLICY } from '../technician-jobs/technician-jobs.policy.js';
import { toGeoPoint, distanceMeters } from '../../shared/utils/geo.js';

// Trọng số chấm điểm khi tự gán thợ (nhóm đã chốt): 40% ít việc, 35% gần nhà khách, 25% số sao.
export const DISPATCH_WEIGHTS = Object.freeze({ load: 0.4, distance: 0.35, rating: 0.25 });
// Bán kính phục vụ: thợ xa nhà khách hơn 20 km không được bắn / nhận đơn (TOO_FAR); trong bán kính thì càng gần càng
// nhiều điểm. Thiếu tọa độ nhà khách / chưa có đánh giá dùng điểm trung bình 0,5.
export const MAX_DISTANCE_M = 20000;
const NEUTRAL = 0.5;
// Vị trí thợ chỉ đáng tin trong 30 phút kể từ lần gửi gần nhất: càng cũ, điểm khoảng cách càng bị kéo
// về mức trung bình 0,5 (thợ có thể đã đi chỗ khác); quá 30 phút coi như không biết vị trí.
export const LOCATION_FRESH_MS = 30 * 60 * 1000;

// Lý do thợ không đủ điều kiện (mã trả cho web văn phòng).
export const INELIGIBLE = Object.freeze({
  NOT_ACCEPTING_JOBS: 'NOT_ACCEPTING_JOBS',
  SPECIALTY_MISMATCH: 'SPECIALTY_MISMATCH',
  MAX_ACTIVE_JOBS: 'MAX_ACTIVE_JOBS',
  TIME_CONFLICT: 'TIME_CONFLICT',
  DECLINED: 'DECLINED',
  NO_SHIFT: 'NO_SHIFT',
  NO_LOCATION: 'NO_LOCATION',
  TOO_FAR: 'TOO_FAR',
});

// Làm tròn đến d chữ số thập phân.
const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

// Một dòng ứng viên (từ dispatch.repository.candidateRows) -> điều kiện + điểm.
// ignore: lý do được bỏ qua (văn phòng gán tay được bỏ qua DECLINED).
// Lưu ý: reasons vẫn liệt kê đủ mọi lý do; ignore chỉ ảnh hưởng cờ eligible.
export function evaluateCandidate(row, { ignore = [] } = {}) {
  const reasons = [];
  if (!row.accepting) reasons.push(INELIGIBLE.NOT_ACCEPTING_JOBS);
  if (!row.specialty_ok) reasons.push(INELIGIBLE.SPECIALTY_MISMATCH);
  if (Number(row.active_jobs) >= TECH_POLICY.maxActiveJobs) reasons.push(INELIGIBLE.MAX_ACTIVE_JOBS);
  if (row.time_conflict) reasons.push(INELIGIBLE.TIME_CONFLICT);
  if (row.declined) reasons.push(INELIGIBLE.DECLINED);
  // Không có ca AVAILABLE chứa giờ bắt đầu hẹn. Dòng không có cột này (dữ liệu test cũ) coi như có ca.
  if (row.on_shift === false) reasons.push(INELIGIBLE.NO_SHIFT);
  // Danh mục của đơn mà thợ phủ được. Dòng không có cột này (dữ liệu cũ / test): phủ đủ = mọi danh mục, không thì rỗng.
  const covered = row.covered_category_ids
    ? row.covered_category_ids.map(String)
    : (row.specialty_ok ? (row.request_category_ids ?? []).map(String) : []);

  // Độ mới của vị trí: 1 khi vừa gửi, giảm đều về 0 sau LOCATION_FRESH_MS.
  // Dòng không có cột tuổi (dữ liệu test cũ) coi như vừa gửi.
  const ageMs = Number(row.tech_location_age_s ?? 0) * 1000;
  const freshness = Math.max(0, 1 - ageMs / LOCATION_FRESH_MS);
  const home = toGeoPoint(row.request_lat, row.request_lng);
  const tech = freshness > 0 ? toGeoPoint(row.tech_lat, row.tech_lng) : null;
  const distanceM = home && tech ? Math.round(distanceMeters(home, tech)) : null;
  // Luật bán kính 20 km (25/11/2026), chỉ xét khi đơn có tọa độ nhà khách: thợ không có vị trí / vị trí cũ từ 30 phút
  // trở lên -> NO_LOCATION; xa hơn 20 km -> TOO_FAR. Văn phòng gán tay cũng không được bỏ qua.
  if (home && !tech) reasons.push(INELIGIBLE.NO_LOCATION);
  else if (distanceM != null && distanceM > MAX_DISTANCE_M) reasons.push(INELIGIBLE.TOO_FAR);
  const blocking = reasons.filter((r) => !ignore.includes(r));
  const load = Math.max(0, (TECH_POLICY.maxActiveJobs - Number(row.active_jobs)) / TECH_POLICY.maxActiveJobs);
  const distance = distanceM == null
    ? NEUTRAL
    : NEUTRAL + (Math.max(0, 1 - distanceM / MAX_DISTANCE_M) - NEUTRAL) * freshness;
  const ratingAvg = row.rating_avg == null ? null : Number(row.rating_avg);
  const rating = ratingAvg == null ? NEUTRAL : ratingAvg / 5;
  const score = DISPATCH_WEIGHTS.load * load + DISPATCH_WEIGHTS.distance * distance + DISPATCH_WEIGHTS.rating * rating;

  return {
    technician_id: row.user_id,
    full_name: row.full_name ?? null,
    employee_code: row.employee_code ?? null,
    eligible: blocking.length === 0,
    // Vào được đội (làm thợ chính 1 phần hoặc thợ phụ): đủ điều kiện, chỉ trừ việc không phủ hết danh mục của đơn.
    team_eligible: blocking.every((r) => r === INELIGIBLE.SPECIALTY_MISMATCH) && covered.length > 0,
    covered_category_ids: covered,
    reasons,
    preferred: Boolean(row.preferred),
    active_jobs: Number(row.active_jobs),
    distance_m: distanceM,
    rating_average: ratingAvg == null ? null : Math.round(ratingAvg * 10) / 10,
    score: round(score),
    last_assigned_at: row.last_assigned_at ?? null,
  };
}

// Xếp hạng: thợ được khách chỉ định (đủ điều kiện) trước, rồi điểm cao, ít việc, lâu chưa được giao việc.
export function rankCandidates(rows, options) {
  const time = (v) => (v ? new Date(v).getTime() : 0);
  return rows.map((r) => evaluateCandidate(r, options)).sort((a, b) =>
    (b.eligible - a.eligible)
    || ((b.eligible && b.preferred) - (a.eligible && a.preferred))
    || (b.score - a.score)
    || (a.active_jobs - b.active_jobs)
    || (time(a.last_assigned_at) - time(b.last_assigned_at)));
}

// Chọn đội thợ cho các danh mục categoryIds từ danh sách đã xếp hạng (rankCandidates).
// Ưu tiên: 1 thợ phủ đủ (theo thứ tự xếp hạng, thợ khách chỉ định trước) -> đội phủ được nhiều danh mục nhất
// -> ít thợ nhất -> có thợ khách chỉ định -> tổng điểm cao nhất. Thợ phủ nhiều danh mục nhất làm thợ chính.
// Trả { members: [{ candidate, category_ids }] (phần tử đầu = thợ chính), missing_category_ids } hoặc null nếu không ai phủ được.
// Lưu ý: categoryIds rỗng (không biết danh mục của đơn) -> chỉ chọn 1 thợ eligible như cách cũ.
export function planTeam(ranked, categoryIds) {
  const all = [...new Set((categoryIds ?? []).map(String))];
  if (!all.length) {
    const solo = ranked.find((c) => c.eligible);
    return solo ? { members: [{ candidate: solo, category_ids: [] }], missing_category_ids: [] } : null;
  }
  // Mỗi tổ hợp danh mục chỉ giữ thợ xếp hạng cao nhất: 2 thợ phủ y hệt nhau không bao giờ cùng cần trong 1 đội.
  const pool = [];
  const seen = new Set();
  for (const c of ranked) {
    if (!c.team_eligible) continue;
    const cov = c.covered_category_ids.filter((id) => all.includes(id));
    const key = [...cov].sort().join(',');
    if (!cov.length || seen.has(key)) continue;
    seen.add(key);
    pool.push({ c, cov });
  }
  const solo = pool.find((x) => x.cov.length === all.length);
  if (solo) return { members: [{ candidate: solo.c, category_ids: all }], missing_category_ids: [] };
  if (!pool.length) return null;

  // Danh mục không ai phủ được thì bỏ qua; với phần còn lại tìm đội ít người nhất (nhánh cận theo số người).
  const coverable = all.filter((id) => pool.some((x) => x.cov.includes(id)));
  const sum = (team) => team.reduce((s, x) => s + x.c.score, 0);
  const hasPreferred = (team) => team.some((x) => x.c.preferred);
  const better = (a, b) => !b || a.length < b.length
    || (a.length === b.length && (hasPreferred(a) - hasPreferred(b) || sum(a) - sum(b)) > 0);
  let best = null;
  const search = (team, covered) => {
    if (best && team.length >= best.length) return;
    const next = coverable.find((id) => !covered.has(id));
    if (!next) { if (better(team, best)) best = [...team]; return; }
    for (const x of pool) {
      if (!x.cov.includes(next) || team.includes(x)) continue;
      search([...team, x], new Set([...covered, ...x.cov]));
    }
  };
  search([], new Set());

  // Thợ chính = phủ nhiều nhất (bằng nhau thì theo thứ tự xếp hạng); mỗi danh mục chỉ giao cho 1 người.
  const ordered = [...best].sort((a, b) => b.cov.length - a.cov.length || ranked.indexOf(a.c) - ranked.indexOf(b.c));
  const left = new Set(coverable);
  const members = [];
  for (const x of ordered) {
    const mine = x.cov.filter((id) => left.has(id));
    if (!mine.length) continue;
    mine.forEach((id) => left.delete(id));
    members.push({ candidate: x.c, category_ids: mine });
  }
  return { members, missing_category_ids: all.filter((id) => !coverable.includes(id)) };
}
