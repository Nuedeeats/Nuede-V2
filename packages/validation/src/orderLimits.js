// Business-sized order limits shared by the storefront cart and the server.
// They stop absurd or automated orders (gap 6 of the payment review) without
// affecting real customers. Raise them here if genuine orders ever need more.

/** Most portions of one configured meal a single basket line may carry. */
export const MAX_LINE_QUANTITY = 50;

/** Most distinct configured lines a single basket may carry. */
export const MAX_CART_LINES = 30;

/** Largest order total (meals plus delivery) accepted at checkout: ₦5,000,000. */
export const MAX_ORDER_TOTAL_KOBO = 500_000_000;
