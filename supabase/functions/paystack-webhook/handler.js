import { readRequestText } from "../_shared/requestBody.js";
import { OrderError, publicErrorBody } from "../_shared/order/errors.js";
import { reconcilePaystackPayment, recordPaystackRefund } from "../_shared/paystack/persistence.js";
import { paystackRefundWebhookSchema, paystackWebhookEnvelopeSchema, paystackWebhookSchema } from "../_shared/paystack/schema.js";
import { verifyPaystackSignature } from "../_shared/paystack/signature.js";

/** Serializes the minimal JSON response used by the provider webhook. */
function json(body, status) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/**
 * Builds the key that makes a refund idempotent. Paystack documents
 * refund_reference (sometimes null); the refund id is used if sent; otherwise
 * the transaction and amount identify it. In that last case two separate
 * partial refunds of the same amount on one payment, both without references,
 * would count once; a repeated webhook can never count twice.
 */
export function refundKey(refund) {
  if (refund.refund_reference !== null && refund.refund_reference !== undefined) return `ref:${refund.refund_reference}`;
  if (refund.id !== undefined) return `id:${refund.id}`;
  return `txn:${refund.transaction_reference}:${refund.amount}`;
}

/** Verifies, validates, and idempotently reconciles one raw Paystack webhook. */
export async function processPaystackWebhook(rawPayload, signature, client, {
  secretKey,
  verifySignature = verifyPaystackSignature,
  reconcile = reconcilePaystackPayment,
  recordRefund = recordPaystackRefund,
} = {}) {
  // Verify the exact raw bytes before JSON parsing or any database access;
  // re-serialization would change the signed content and unauthenticated events
  // must never reach reconciliation.
  if (!await verifySignature(rawPayload, signature, secretKey)) {
    throw new OrderError("INVALID_WEBHOOK_SIGNATURE", "The webhook signature is invalid.", { status: 401, stage: "webhook_signature" });
  }

  let candidate;
  try {
    candidate = JSON.parse(rawPayload);
  } catch (error) {
    throw new OrderError("INVALID_WEBHOOK", "The webhook payload is invalid.", { status: 400, stage: "webhook_payload", cause: error });
  }
  const envelope = paystackWebhookEnvelopeSchema.safeParse(candidate);
  if (!envelope.success) throw new OrderError("INVALID_WEBHOOK", "The webhook payload is invalid.", { status: 400, stage: "webhook_payload" });
  // Only a processed refund moves money back. Pending, processing, failed and
  // needs-attention refunds change nothing locally and are acknowledged.
  if (envelope.data.event === "refund.processed") {
    const refund = paystackRefundWebhookSchema.safeParse(candidate);
    if (!refund.success) throw new OrderError("INVALID_WEBHOOK", "The webhook payload is invalid.", { status: 400, stage: "webhook_payload" });
    if (refund.data.data.status.toLowerCase() !== "processed") {
      throw new OrderError("INVALID_WEBHOOK", "The webhook event and refund status do not match.", { status: 400, stage: "webhook_payload" });
    }
    const data = refund.data.data;
    const result = await recordRefund(client, {
      transactionReference: data.transaction_reference,
      refundKey: refundKey(data),
      amountKobo: data.amount,
      currency: data.currency,
    });
    return { received: true, matched: Boolean(result), refund: true, applied: result?.applied === true };
  }
  // Acknowledge unrelated signed events so Paystack does not retry them, while
  // keeping the mutation surface limited to charge terminal states and refunds.
  if (!["charge.success", "charge.failed"].includes(envelope.data.event)) return { received: true, matched: false, ignored: true };
  const parsed = paystackWebhookSchema.safeParse(candidate);
  if (!parsed.success) throw new OrderError("INVALID_WEBHOOK", "The webhook payload is invalid.", { status: 400, stage: "webhook_payload" });

  const expectedStatus = parsed.data.event === "charge.success" ? "success" : "failed";
  if (parsed.data.data.status.toLowerCase() !== expectedStatus) {
    throw new OrderError("INVALID_WEBHOOK", "The webhook event and transaction status do not match.", { status: 400, stage: "webhook_payload" });
  }
  const result = await reconcile(client, parsed.data.data);
  return { received: true, matched: Boolean(result), idempotent: result?.idempotent === true };
}

/** Handles the provider webhook without enabling browser CORS semantics. */
export async function handlePaystackWebhookRequest(request, {
  client,
  secretKey,
  logger = console,
  processWebhook = processPaystackWebhook,
} = {}) {
  if (request.method !== "POST") return json({ error: { code: "METHOD_NOT_ALLOWED", message: "Use POST for Paystack webhooks." } }, 405);
  const signature = request.headers.get("x-paystack-signature") || "";
  try {
    const rawPayload = await readRequestText(request, 1024 * 1024);
    return json(await processWebhook(rawPayload, signature, client, { secretKey }), 200);
  } catch (error) {
    const safeError = error instanceof OrderError ? error : null;
    logger.error("Paystack webhook rejected", { code: safeError?.code || "WEBHOOK_FAILED", stage: safeError?.stage || "unknown" });
    return json(publicErrorBody(error), safeError?.status || 500);
  }
}
