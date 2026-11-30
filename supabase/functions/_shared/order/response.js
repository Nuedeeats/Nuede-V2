import { planEndDate } from "../../../../packages/domain/src/mealPlans.js";

/** Maps domain nutrition to the stable public API response shape. */
function responseNutrition(nutrition) {
  return {
    status: nutrition.status,
    calories: nutrition.calories,
    proteinG: nutrition.proteinG,
    carbohydratesG: nutrition.carbohydratesG,
    fatG: nutrition.fatG,
  };
}

/** Maps one immutable item snapshot and its add-ons to the public API shape. */
function responseItem(item) {
  return {
    productId: item.product_id,
    variantId: item.variant_id,
    productName: item.product_name,
    variantName: item.variant_name,
    unitBasePriceKobo: item.unit_base_price_kobo,
    unitPriceKobo: item.configured_unit_price_kobo,
    quantity: item.quantity,
    lineTotalKobo: item.line_total_kobo,
    nutrition: responseNutrition(item.calculatedNutrition),
    scheduledFor: item.scheduled_for,
    mealSlot: item.meal_slot,
    addons: item.addons.map((addon) => ({
      addonId: addon.addon_id,
      addonName: addon.addon_name,
      unitPriceKobo: addon.unit_price_kobo,
      nutrition: {
        calories: addon.calories,
        proteinG: addon.protein_g,
        carbohydratesG: addon.carbohydrates_g,
        fatG: addon.fat_g,
      },
    })),
  };
}

/** Returns the calendar date `offset` days after a YYYY-MM-DD start date. */
function dayAfter(startDate, offset) {
  // planEndDate(start, n) is start + n - 1, so n = offset + 1.
  return planEndDate(startDate, offset + 1);
}

/** Rebuilds the fixed plan's day-by-day schedule from its item snapshots. */
function scheduleFor(snapshot) {
  const plan = snapshot.mealPlan;
  if (!plan) return null;
  // Every day and included slot is listed in order, so the kitchen message and
  // the storefront show the plan exactly as it was purchased.
  const itemBySlot = new Map(snapshot.items.map((item) => [`${item.scheduled_for}:${item.meal_slot}`, item]));
  return {
    durationDays: plan.durationDays,
    startDate: plan.startDate,
    endDate: plan.endDate,
    days: Array.from({ length: plan.durationDays }, (_, index) => {
      const date = dayAfter(plan.startDate, index);
      return {
        date,
        slots: Object.fromEntries(plan.includedSlots.map((mealSlot) => {
          const item = itemBySlot.get(`${date}:${mealSlot}`);
          return [mealSlot, item ? responseItem(item) : null];
        })),
      };
    }),
  };
}

/** Builds the complete customer-safe response for a newly persisted order, including any fixed plan and allergy answers. */
export function buildSuccessResponse(request, snapshot, persisted) {
  const items = snapshot.items.map(responseItem);
  return {
    orderId: persisted.order_id,
    orderReference: persisted.order_reference,
    createdAt: persisted.created_at,
    orderType: request.orderType,
    paymentMethod: request.paymentMethod,
    paymentStatus: persisted.payment_status,
    fulfilmentStatus: persisted.fulfilment_status,
    subtotalKobo: snapshot.order.subtotal_kobo,
    deliveryFeeKobo: snapshot.order.delivery_fee_kobo,
    totalKobo: snapshot.order.total_kobo,
    deliveryZone: {
      id: snapshot.order.delivery_zone_id,
      name: snapshot.order.delivery_zone_name,
    },
    customer: {
      fullName: snapshot.order.customer_name,
      phone: snapshot.order.customer_phone,
      email: snapshot.order.customer_email,
    },
    delivery: {
      address: snapshot.order.delivery_address,
      landmark: snapshot.order.delivery_landmark,
      zone: {
        id: snapshot.order.delivery_zone_id,
        name: snapshot.order.delivery_zone_name,
      },
    },
    nutrition: responseNutrition(snapshot.nutrition),
    items,
    schedule: scheduleFor(snapshot),
    mealPlan: snapshot.mealPlan ? {
      id: snapshot.mealPlan.id,
      name: snapshot.mealPlan.name,
      durationDays: snapshot.mealPlan.durationDays,
      startDate: snapshot.mealPlan.startDate,
      endDate: snapshot.mealPlan.endDate,
      goal: snapshot.mealPlan.goal,
      // Meal Plan v2: the public price breakdown and the swaps made for the
      // customer's allergies. Never cost totals, margins or pricing flags.
      mealsTotalKobo: snapshot.mealPlan.mealsTotalKobo,
      discountKobo: snapshot.mealPlan.discountKobo,
      subtotalKobo: snapshot.mealPlan.subtotalKobo,
      appliedDiscountBps: snapshot.mealPlan.appliedDiscountBps,
      substitutions: snapshot.mealPlan.substitutions.map((swap) => ({
        ...swap,
        replaced: { ...swap.replaced },
        allergens: [...swap.allergens],
      })),
    } : null,
    // The customer's own answers, echoed so the confirmation and WhatsApp
    // message can show them. Null for basket orders, which ask no questions.
    allergies: snapshot.mealPlan
      ? { ...snapshot.mealPlan.allergies, declared: [...snapshot.mealPlan.allergies.declared] }
      : null,
  };
}
