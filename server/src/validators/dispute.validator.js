'use strict';

const { z } = require('zod');

const DISPUTE_STATUSES = [
  'open',
  'supplier_responded',
  'under_review',
  'resolved',
  'escalated',
];

const RESOLUTION_OUTCOMES = [
  'credit_note',
  'replacement_shipped',
  'partial_refund',
  'write_off',
  'claim_rejected',
  'settled',
];

/** A comment is a short, human reply; unknown keys are stripped. */
const addCommentSchema = z.object({
  message: z
    .string({ message: 'message is required' })
    .trim()
    .min(2, 'message must be at least 2 characters')
    .max(2000, 'message must be at most 2000 characters'),
});

/**
 * Admin/procurement status change with an optional audit note.
 *
 * Resolution detail is optional so a plain `{ status: 'resolved' }` still works
 * (the service records `settled`); when supplied, it is validated strictly.
 */
const updateDisputeStatusSchema = z.object({
  status: z.enum(DISPUTE_STATUSES, {
    message: `status must be one of ${DISPUTE_STATUSES.join(', ')}`,
  }),
  note: z
    .string()
    .trim()
    .max(1000, 'note must be at most 1000 characters')
    .optional(),
  resolutionOutcome: z
    .enum(RESOLUTION_OUTCOMES, {
      message: `resolutionOutcome must be one of ${RESOLUTION_OUTCOMES.join(', ')}`,
    })
    .optional(),
  resolvedAmountCents: z
    .number({ message: 'resolvedAmountCents must be a number' })
    .int('resolvedAmountCents must be an integer')
    .min(0, 'resolvedAmountCents must not be negative')
    .max(Number.MAX_SAFE_INTEGER, 'resolvedAmountCents is too large')
    .optional(),
});

module.exports = {
  addCommentSchema,
  updateDisputeStatusSchema,
  DISPUTE_STATUSES,
  RESOLUTION_OUTCOMES,
};
