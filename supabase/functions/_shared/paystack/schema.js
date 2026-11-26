import { z } from "zod";

export const paystackReferenceSchema = z.string().trim().min(6).max(100).regex(/^[A-Za-z0-9.=-]+$/);

const transactionIdSchema = z.union([
  z.number().int().nonnegative().transform((value) => Number.isSafeInteger(value) ? String(value) : undefined),
  z.string().regex(/^\d{1,20}$/),
]);

export const paystackTransactionSchema = z.object({
  id: transactionIdSchema.optional(),
  status: z.string().trim().min(1).max(40),
  reference: paystackReferenceSchema,
  amount: z.number().int().nonnegative().safe(),
  currency: z.string().trim().min(3).max(3),
  paid_at: z.string().datetime({ offset: true }).nullable().optional(),
}).passthrough();

export const paystackInitializeResponseSchema = z.object({
  status: z.literal(true),
  data: z.object({
    authorization_url: z.url(),
    access_code: z.string().trim().min(1).max(200),
    reference: paystackReferenceSchema,
  }),
}).passthrough();

export const paystackVerifyResponseSchema = z.object({
  status: z.literal(true),
  data: paystackTransactionSchema,
}).passthrough();

export const paystackWebhookEnvelopeSchema = z.object({
  event: z.string().trim().min(1).max(100),
  data: z.unknown(),
}).passthrough();

export const paystackWebhookSchema = z.object({
  event: z.string().trim().min(1).max(100),
  data: paystackTransactionSchema,
}).passthrough();

// Paystack's documented refund webhook (docs, Nov 2026) sends amount as a
// string of kobo and identifies the refund by refund_reference, which may be
// null; both string and number amounts are accepted.
export const paystackRefundSchema = z.object({
  status: z.string().trim().min(1).max(40),
  transaction_reference: paystackReferenceSchema,
  refund_reference: z.union([z.string().trim().min(1).max(100), z.number().int().nonnegative()]).nullable().optional(),
  amount: z.union([
    z.number().int().positive().safe(),
    z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number),
  ]).refine((value) => Number.isSafeInteger(value) && value > 0),
  currency: z.string().trim().min(3).max(3),
  id: z.union([z.string().trim().min(1).max(100), z.number().int().nonnegative()]).optional(),
}).passthrough();

export const paystackRefundWebhookSchema = z.object({
  event: z.literal("refund.processed"),
  data: paystackRefundSchema,
}).passthrough();

export const paymentVerificationRequestSchema = z.object({
  reference: paystackReferenceSchema,
}).strict();
