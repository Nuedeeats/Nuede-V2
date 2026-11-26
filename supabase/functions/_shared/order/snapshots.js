import { calculateAuthoritativeItemNutrition, calculateAuthoritativeOrderNutrition, nutritionColumns, nutritionFromRow } from "./nutrition.js";
import { MAX_ORDER_TOTAL_KOBO } from "../../../../packages/validation/src/orderLimits.js";

import { OrderError } from "./errors.js";
import { addKobo, calculateItemPrice, multiplyKobo } from "./pricing.js";

/** Captures the purchased add-on's immutable identity, price, and nutrition. */
function addonSnapshot(addon) {
  return {
    addon_id: addon.id,
    addon_name: addon.name,
    unit_price_kobo: Number(addon.price_kobo),
    ...nutritionColumns(nutritionFromRow(addon)),
  };
}

/**
 * Returns the order columns for the fixed plan and the customer's answers.
 * Cart orders carry explicit empty values so both order types persist alike.
 */
function mealPlanColumns(mealPlan) {
  if (!mealPlan) {
    return {
      meal_plan_start_date: null,
      meal_plan_end_date: null,
      meal_plan_id: null,
      meal_plan_name: null,
      customer_goal: null,
      customer_allergies: [],
      customer_allergies_other: null,
      allergy_acknowledged: false,
    };
  }
  const { plan, preferences } = mealPlan;
  return {
    meal_plan_start_date: plan.startDate,
    meal_plan_end_date: plan.endDate,
    meal_plan_id: plan.id,
    meal_plan_name: plan.name,
    customer_goal: preferences.goal,
    customer_allergies: [...preferences.allergies],
    customer_allergies_other: preferences.otherAllergies,
    allergy_acknowledged: preferences.allergyAcknowledged,
  };
}

/** Returns the non-persisted plan summary the response and WhatsApp message use. */
function mealPlanSummary(mealPlan) {
  if (!mealPlan) return null;
  const { plan, preferences, allergy } = mealPlan;
  return {
    id: plan.id,
    name: plan.name,
    durationDays: plan.durationDays,
    includedSlots: [...plan.includedSlots],
    startDate: plan.startDate,
    endDate: plan.endDate,
    goal: preferences.goal,
    allergies: {
      declared: [...preferences.allergies],
      other: preferences.otherAllergies,
      guidanceRequired: allergy.guidanceRequired,
      acknowledged: preferences.allergyAcknowledged,
    },
  };
}

/**
 * Builds the immutable order header and item snapshots from validated live rows.
 * For a fixed meal plan (`mealPlan` from `loadFixedMealPlan`) the subtotal is
 * the plan's own price, not the sum of its meals, so bundle discounts hold,
 * and delivery is the zone fee multiplied by the plan's number of days.
 */
export function buildOrderSnapshot(request, validated, mealPlan = null) {
  // Names, prices, nutrition, and delivery details are copied at purchase time.
  // Historical orders must not change when the live catalog or zones are edited.
  const items = validated.items.map((item) => {
    const pricing = calculateItemPrice(item);
    const nutrition = calculateAuthoritativeItemNutrition(item);
    return {
      product_id: item.product.id,
      variant_id: item.variant?.id || null,
      product_name: item.product.name,
      variant_name: item.variant?.name || null,
      unit_base_price_kobo: item.basePriceKobo,
      configured_unit_price_kobo: pricing.unitPriceKobo,
      quantity: item.configuration.quantity,
      line_total_kobo: pricing.lineTotalKobo,
      ...nutritionColumns(nutrition),
      nutrition_completeness: nutrition.status,
      scheduled_for: item.scheduledFor,
      meal_slot: item.mealSlot,
      addons: item.addons.map(addonSnapshot),
      calculatedNutrition: nutrition,
    };
  });

  // Plan meal lines keep each meal's own price for history, but the customer
  // pays the plan's fixed price. A basket is delivered once, so it pays one
  // zone fee; a meal plan is delivered every day, so it pays the zone fee for
  // each day of the plan (assumption A12).
  const subtotalKobo = mealPlan
    ? addKobo([mealPlan.plan.priceKobo])
    : addKobo(items.map((item) => item.line_total_kobo));
  const deliveryFeeKobo = mealPlan
    ? multiplyKobo(validated.deliveryZone.feeKobo, mealPlan.plan.durationDays)
    : validated.deliveryZone.feeKobo;
  const totalKobo = addKobo([subtotalKobo, deliveryFeeKobo]);
  if (totalKobo > MAX_ORDER_TOTAL_KOBO) {
    throw new OrderError("ORDER_TOTAL_TOO_LARGE", "This order is larger than we can accept online. Please contact Nuede to arrange it.", {
      status: 422,
      stage: "pricing",
    });
  }
  const nutrition = calculateAuthoritativeOrderNutrition(items.map((item) => item.calculatedNutrition));
  const nutritionSnapshot = nutritionColumns(nutrition);

  return {
    order: {
      order_type: request.orderType,
      customer_name: request.customer.fullName,
      customer_phone: request.customer.phone,
      customer_email: request.customer.email || null,
      delivery_address: request.customer.address,
      delivery_landmark: request.customer.landmark || null,
      delivery_zone_id: validated.deliveryZone.id,
      delivery_zone_name: validated.deliveryZone.name,
      payment_method: request.paymentMethod,
      subtotal_kobo: subtotalKobo,
      delivery_fee_kobo: deliveryFeeKobo,
      total_kobo: totalKobo,
      total_calories: nutritionSnapshot.calories,
      total_protein_g: nutritionSnapshot.protein_g,
      total_carbohydrates_g: nutritionSnapshot.carbohydrates_g,
      total_fat_g: nutritionSnapshot.fat_g,
      nutrition_completeness: nutrition.status,
      ...mealPlanColumns(mealPlan),
    },
    items,
    nutrition,
    mealPlan: mealPlanSummary(mealPlan),
  };
}
