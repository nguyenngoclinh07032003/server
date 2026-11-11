import { TECH_POLICY } from '../technician-jobs/technician-jobs.policy.js';
import { toGeoPoint, distanceMeters } from '../../shared/utils/geo.js';

// Trọng số chấm điểm khi tự gán thợ (nhóm đã chốt): 40% ít việc, 35% gần nhà khách, 25% số sao.
export const DISPATCH_WEIGHTS = Object.freeze({ load: 0.4, distance: 0.35, rating: 0.25 });
// Khoảng cách >= 20 km tính 0 điểm; thiếu tọa độ / chưa có đánh giá dùng điểm trung bình 0,5.
const MAX_DISTANCE_M = 20000;
const NEUTRAL = 0.5;

// Lý do thợ không đủ điều kiện (mã trả cho web văn phòng).
export const INELIGIBLE = Object.freeze({
  NOT_ACCEPTING_JOBS: 'NOT_ACCEPTING_JOBS',
  SPECIALTY_MISMATCH: 'SPECIALTY_MISMATCH',
  MAX_ACTIVE_JOBS: 'MAX_ACTIVE_JOBS',
  TIME_CONFLICT: 'TIME_CONFLICT',
  DECLINED: 'DECLINED',
});

const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

// Một dòng ứng viên (từ dispatch.repository.candidateRows) -> điều kiện + điểm.
// ignore: lý do được bỏ qua (văn phòng gán tay được bỏ qua DECLINED).
export function evaluateCandidate(row, { ignore = [] } = {}) {
  const reasons = [];
  if (!row.accepting) reasons.push(INELIGIBLE.NOT_ACCEPTING_JOBS);
  if (!row.specialty_ok) reasons.push(INELIGIBLE.SPECIALTY_MISMATCH);
  if (Number(row.active_jobs) >= TECH_POLICY.maxActiveJobs) reasons.push(INELIGIBLE.MAX_ACTIVE_JOBS);
  if (row.time_conflict) reasons.push(INELIGIBLE.TIME_CONFLICT);
  if (row.declined) reasons.push(INELIGIBLE.DECLINED);
  const blocking = reasons.filter((r) => !ignore.includes(r));

  const home = toGeoPoint(row.request_lat, row.request_lng);
  const tech = toGeoPoint(row.tech_lat, row.tech_lng);
  const distanceM = home && tech ? Math.round(distanceMeters(home, tech)) : null;
  const load = Math.max(0, (TECH_POLICY.maxActiveJobs - Number(row.active_jobs)) / TECH_POLICY.maxActiveJobs);
  const distance = distanceM == null ? NEUTRAL : Math.max(0, 1 - distanceM / MAX_DISTANCE_M);
  const ratingAvg = row.rating_avg == null ? null : Number(row.rating_avg);
  const rating = ratingAvg == null ? NEUTRAL : ratingAvg / 5;
  const score = DISPATCH_WEIGHTS.load * load + DISPATCH_WEIGHTS.distance * distance + DISPATCH_WEIGHTS.rating * rating;

  return {
    technician_id: row.user_id,
    full_name: row.full_name ?? null,
    employee_code: row.employee_code ?? null,
    eligible: blocking.length === 0,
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
