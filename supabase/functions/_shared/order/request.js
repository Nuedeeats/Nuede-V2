/**
 * Converts a cart checkout contract into configured order lines.
 * Meal-plan orders do not come through here: their meals are loaded from the
 * fixed plan by `loadFixedMealPlan`, never taken from the browser.
 */
export function flattenOrderItems(request) {
  if (request.orderType !== "cart") {
    throw new TypeError("flattenOrderItems only handles cart orders.");
  }
  return request.items.map((configuration) => ({
    configuration,
    scheduledFor: null,
    mealSlot: null,
  }));
}

/** Collects unique catalog IDs so order context can be loaded in bounded batches. */
export function collectSelectionIds(items) {
  const productIds = new Set();
  const variantIds = new Set();
  const addonIds = new Set();

  for (const { configuration } of items) {
    productIds.add(configuration.productId);
    if (configuration.variantId) variantIds.add(configuration.variantId);
    configuration.addonIds.forEach((id) => addonIds.add(id));
  }

  // Deduplication reduces database work only; repeated configured lines remain
  // separate source items and are still priced/snapshotted independently.
  return {
    productIds: [...productIds],
    variantIds: [...variantIds],
    addonIds: [...addonIds],
  };
}
