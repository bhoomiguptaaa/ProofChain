'use strict';

const { z } = require('zod');

const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;

const nonNegativeInt = (field) =>
  z
    .number({ message: `${field} must be a number` })
    .int(`${field} must be an integer`)
    .min(0, `${field} must not be negative`)
    .max(Number.MAX_SAFE_INTEGER, `${field} is too large`);

const positiveInt = (field) =>
  z
    .number({ message: `${field} must be a number` })
    .int(`${field} must be an integer`)
    .min(1, `${field} must be at least 1`)
    .max(Number.MAX_SAFE_INTEGER, `${field} is too large`);

const sku = z
  .string({ message: 'sku is required' })
  .trim()
  .min(1, 'sku is required')
  .max(64, 'sku must be at most 64 characters');

const shipmentItem = z.object({
  sku,
  name: z
    .string({ message: 'name is required' })
    .trim()
    .min(1, 'name is required')
    .max(200, 'name must be at most 200 characters'),
  unitPriceCents: nonNegativeInt('unitPriceCents'),
  orderedQty: positiveInt('orderedQty'),
  /** Optional supplier declaration carried over from a prior arrangement. */
  supplierDeclaredQty: nonNegativeInt('supplierDeclaredQty').optional(),
});

/**
 * A supplier's own declaration, one line per SKU. Unknown keys are stripped by
 * Zod, so an `eventTimestamp` can never arrive from a request body.
 */
const supplierClaimSchema = z.object({
  items: z
    .array(
      z.object({
        sku,
        supplierDeclaredQty: nonNegativeInt('supplierDeclaredQty'),
      }),
      { message: 'items must be an array' }
    )
    .min(1, 'At least one item is required')
    .max(50, 'At most 50 items per claim'),
});

/**
 * Creating a PO. `supplierId` rather than a nested object keeps the payload
 * flat; the service confirms the referenced user exists and is a supplier.
 */
const createShipmentSchema = z.object({
  poNumber: z
    .string({ message: 'poNumber is required' })
    .trim()
    .min(1, 'poNumber is required')
    .max(64, 'poNumber must be at most 64 characters'),
  supplierId: z
    .string({ message: 'supplierId is required' })
    .trim()
    .regex(OBJECT_ID_PATTERN, 'supplierId must be a 24-character hex ObjectId'),
  items: z
    .array(shipmentItem, { message: 'items must be an array' })
    .min(1, 'At least one item is required')
    .max(50, 'At most 50 items per shipment'),
});

const receivedItem = z
  .object({
    sku,
    receivedQty: nonNegativeInt('receivedQty'),
    damagedQty: nonNegativeInt('damagedQty').optional().default(0),
  })
  .superRefine((item, ctx) => {
    if (item.damagedQty > item.receivedQty) {
      ctx.addIssue({
        code: 'custom',
        path: ['damagedQty'],
        message: 'damagedQty cannot exceed receivedQty',
      });
    }
  });

/**
 * Warehouse receipt. Every line is optional per SKU: a SKU the warehouse omits
 * is treated as zero received, which surfaces as a shortage.
 */
const receiveShipmentSchema = z.object({
  items: z
    .array(receivedItem, { message: 'items must be an array' })
    .min(1, 'At least one received item is required')
    .max(50, 'At most 50 items per receipt'),
  note: z
    .string()
    .trim()
    .max(1000, 'note must be at most 1000 characters')
    .optional(),
});

module.exports = {
  createShipmentSchema,
  receiveShipmentSchema,
  supplierClaimSchema,
};
