export const PAYMENT_RESULT_STATES = Object.freeze({
  confirming: "confirming",
  successful: "successful",
  pending: "pending",
  failed: "failed",
  refunded: "refunded",
});

/** Validates the restricted reference alphabet accepted by the payment endpoint. */
export function isValidPaystackReference(value) {
  return typeof value === "string" && /^[A-Za-z0-9.=-]{6,100}$/.test(value);
}

/** Maps query and backend reconciliation state to one payment-result screen state. */
export function paymentResultState({ reference, isPending, isError, errorCode, payment }) {
  // Redirect presence or query parameters are never proof of payment; only the
  // backend's reconciled status can produce the successful UI state.
  if (!isValidPaystackReference(reference)) return PAYMENT_RESULT_STATES.failed;
  // Being asked to slow down says nothing about the payment itself.
  if (isError && errorCode === "RATE_LIMITED") return PAYMENT_RESULT_STATES.pending;
  if (isError) return PAYMENT_RESULT_STATES.failed;
  if (isPending || !payment || payment.status === "confirming") return PAYMENT_RESULT_STATES.confirming;
  if (payment.status === "paid") return PAYMENT_RESULT_STATES.successful;
  if (payment.status === "pending") return PAYMENT_RESULT_STATES.pending;
  if (payment.status === "refunded") return PAYMENT_RESULT_STATES.refunded;
  return PAYMENT_RESULT_STATES.failed;
}
