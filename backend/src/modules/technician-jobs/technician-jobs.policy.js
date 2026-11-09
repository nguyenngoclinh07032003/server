// Chính sách kỷ luật / uy tín thợ — cùng ngưỡng với appmobile/src/techPolicy.js.
// Chỉ gồm điểm uy tín và thời gian khóa nhận việc. % bồi thường tiền và voucher xin lỗi
// KHÔNG nằm ở đây: công thức tiền thuộc AIAS Mức 1 (AGENTS.md), thành viên nhóm tự viết.
export const TECH_POLICY = Object.freeze({
  lockBelow: 60, // điểm < 60 -> bị hạn chế nhận việc
  maxActiveJobs: 3,
  freeCancelMs: 15 * 60 * 1000, // trả việc trong 15 phút đầu sau khi nhận: miễn phạt
  nearSlotMs: 2 * 60 * 60 * 1000, // còn < 2 giờ tới giờ hẹn: phạt nặng hơn
  lateGraceMin: 10,
  lateMidMin: 20,
  lateSevereMin: 45,
  qrBonus: 1,
});

const HOUR = 60 * 60 * 1000;

// Trễ so với đầu khung giờ hẹn. tier khớp service_request.late_tier, severity khớp technician_reputation_event.
export function assessLateness(scheduledStart, now = new Date()) {
  if (!scheduledStart) return { minutesLate: 0, tier: 'ok', points: 0, lockMs: 0 };
  const minutesLate = Math.max(0, Math.floor((now - new Date(scheduledStart)) / 60000));
  if (minutesLate <= TECH_POLICY.lateGraceMin) return { minutesLate, tier: 'ok', points: 0, lockMs: 0 };
  if (minutesLate <= TECH_POLICY.lateMidMin) return { minutesLate, tier: 'soft', severity: 'SOFT', points: 5, lockMs: 0 };
  if (minutesLate <= TECH_POLICY.lateSevereMin) return { minutesLate, tier: 'mid', severity: 'MID', points: 10, lockMs: 0 };
  return { minutesLate, tier: 'severe', severity: 'SEVERE', points: 20, lockMs: 4 * HOUR };
}

// Trả việc sau khi đã nhận (assessCancelAfterAccept của app).
export function assessRelease({ assignedAt, scheduledStart, onTheWay }, now = new Date()) {
  if (onTheWay) return { severity: 'ONWAY', points: 25, lockMs: 24 * HOUR, label: 'Trả việc khi đã di chuyển / đang xử lý' };
  const sinceAccept = now - new Date(assignedAt || now);
  const nearSlot = scheduledStart != null && new Date(scheduledStart) - now <= TECH_POLICY.nearSlotMs;
  if (nearSlot) return { severity: 'NEAR', points: 15, lockMs: 4 * HOUR, label: 'Trả việc sát giờ hẹn' };
  if (sinceAccept > TECH_POLICY.freeCancelMs) return { severity: 'EARLY', points: 5, lockMs: 2 * HOUR, label: 'Trả việc sau khi nhận (hết 15 phút miễn phạt)' };
  return { severity: 'FREE', points: 0, lockMs: 0, label: 'Trả việc trong 15 phút đầu (miễn phạt)' };
}

export function lockStatus(reputation, now = new Date()) {
  const score = reputation?.reputation_score ?? 100;
  const lockedUntil = reputation?.locked_until ? new Date(reputation.locked_until) : null;
  if (lockedUntil && lockedUntil > now) return { locked: true, reason: 'Job acceptance is temporarily locked due to recent violations.', locked_until: lockedUntil };
  if (score < TECH_POLICY.lockBelow) return { locked: true, reason: `Reputation score ${score}/100 is below the threshold of ${TECH_POLICY.lockBelow}. Contact dispatch to unlock.`, locked_until: null };
  return { locked: false, reason: null, locked_until: null };
}

// QR khách: "HRMSS:<sđt>" hoặc đúng số điện thoại liên hệ của đơn (so khớp chữ số).
export function qrMatches(qrCode, contactPhone) {
  const phone = String(contactPhone || '').replace(/\D/g, '');
  if (phone.length < 9) return false;
  const raw = String(qrCode || '').trim();
  const prefixed = /^HRMSS:/i.test(raw) ? raw.slice(6) : raw;
  return prefixed.replace(/\D/g, '') === phone;
}
