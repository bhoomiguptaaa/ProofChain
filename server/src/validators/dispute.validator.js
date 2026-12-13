'use strict';

const { z } = require('zod');

const DISPUTE_STATUSES = [
  'open',
  'supplier_responded',
  'under_review',
  'resolved',
  'escalated',
];

/**
 * How a dispute was closed. Recorded once, on the RESOLVED chain event, and
 * required whenever a dispute moves to `resolved`.
 */
const RESOLUTION_OUTCOMES = [
  'credit_note',
  'replacement',
  'write_off',
  'claim_rejected',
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
 * Resolving is a closing action, so it must record *how* the dispute ended and
 * *how much* was settled: both `resolutionOutcome` and `resolutionAmount` are
 * required by the superRefine below. `resolvedAmountCents` is accepted as a
 * deprecated alias and converted to `resolutionAmount` by the service.
 */
const updateDisputeStatusSchema = z
  .object({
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
    /** Settled amount in whole currency units (0 = nothing recovered). */
    resolutionAmount: z
      .number({ message: 'resolutionAmount must be a number' })
      .finite('resolutionAmount must be a finite number')
      .min(0, 'resolutionAmount must not be negative')
      .max(Number.MAX_SAFE_INTEGER, 'resolutionAmount is too large')
      .optional(),
    /** @deprecated integer minor units; prefer `resolutionAmount`. */
    resolvedAmountCents: z
      .number({ message: 'resolvedAmountCents must be a number' })
      .int('resolvedAmountCents must be an integer')
      .min(0, 'resolvedAmountCents must not be negative')
      .max(Number.MAX_SAFE_INTEGER, 'resolvedAmountCents is too large')
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.status !== 'resolved') {
      return;
    }

    if (!value.resolutionOutcome) {
      ctx.addIssue({
        code: 'custom',
        path: ['resolutionOutcome'],
        message: 'resolutionOutcome is required when resolving a dispute',
      });
    }

    if (value.resolutionAmount === undefined && value.resolvedAmountCents === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['resolutionAmount'],
        message: 'resolutionAmount is required when resolving a dispute',
      });
    }
  });

module.exports = {
  addCommentSchema,
  updateDisputeStatusSchema,
  DISPUTE_STATUSES,
  RESOLUTION_OUTCOMES,
};
