import { z } from 'zod';
import { AWAITING_PAYMENT_STATUSES } from '../billing/billing.service.js';

const day = z.string().date('Date must be in YYYY-MM-DD format.');
const text = (max) => z.string().trim().max(max, `Must be at most ${max} characters.`);

export const receivableIdSchema = z.object({ id: z.coerce.number().int().positive() });

// GET /office/receivables
export const listReceivablesSchema = z.object({
  search: text(100).optional(),
  status: z.enum(AWAITING_PAYMENT_STATUSES).optional(),
  overdue: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();

// POST /office/receivables/:id/follow-ups — payment_due_date: sửa hạn trả cùng lúc ghi nhắc nợ.
export const followUpSchema = z.object({
  collection_outcome: text(500).min(1, 'collection_outcome is required.'),
  payment_commitment: text(1000).optional().nullable(),
  promised_payment_date: day.optional().nullable(),
  notes: text(1000).optional().nullable(),
  payment_due_date: day.optional(),
}).strict();
