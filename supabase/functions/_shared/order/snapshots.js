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
  const { plan, preferences, pricing } = mealPlan;
  return {
    meal_plan_start_date: plan.startDate,
    meal_plan_end_date: plan.endDate,
    meal_plan_id: plan.id,
    meal_plan_name: plan.name,
    customer_goal: preferences.goal,
    customer_allergies: [...preferences.allergies],
    customer_allergies_other: preferences.otherAllergies,
    allergy_acknowledged: preferences.allergyAcknowledged,
    // Meal Plan v2 pricing snapshot. Cost total and flags are admin-only:
    // they are persisted for the admin app and never put in a response.
    meal_plan_meals_total_kobo: pricing.mealsTotalKobo,
    meal_plan_discount_kobo: pricing.discountKobo,
    meal_plan_discount_bps_applied: pricing.appliedDiscountBps,
    meal_plan_cost_total_kobo: pricing.costTotalKobo,
    meal_plan_pricing_flags: [...pricing.flags],
    meal_plan_substitution_count: pricing.substitutionCount,
  };
}

/** Returns the swap columns for a meal-plan line (empty when the meal was not swapped). */
function substitutionColumns(substitution) {
  return {
    replaced_product_id: substitution?.productId ?? null,
    replaced_variant_id: substitution?.variantId ?? null,
    replaced_product_name: substitution?.productName ?? null,
    replaced_variant_name: substitution?.variantName ?? null,
    substitution_allergens: substitution ? [...substitution.allergens] : [],
  };
}

/** Returns the non-persisted plan summary the response and WhatsApp message use. Never costs or flags. */
function mealPlanSummary(mealPlan, items) {
  if (!mealPlan) return null;
  const { plan, preferences, allergy, pricing } = mealPlan;
  return {
    id: plan.id,
    name: plan.name,
    durationDays: plan.durationDays,
    includedSlots: [...plan.includedSlots],
    startDate: plan.startDate,
    endDate: plan.endDate,
    goal: preferences.goal,
    mealsTotalKobo: pricing.mealsTotalKobo,
    discountKobo: pricing.discountKobo,
    subtotalKobo: pricing.subtotalKobo,
    appliedDiscountBps: pricing.appliedDiscountBps,
    substitutions: items.filter((item) => item.replaced_product_name !== null && item.replaced_product_name !== undefined).map((item) => ({
      scheduledFor: item.scheduled_for,
      mealSlot: item.meal_slot,
      productId: item.product_id,
      variantId: item.variant_id,
      productName: item.product_name,
      variantName: item.variant_name,
      replaced: {
        productId: item.replaced_product_id,
        variantId: item.replaced_variant_id,
        productName: item.replaced_product_name,
        variantName: item.replaced_variant_name,
      },
      allergens: [...item.substitution_allergens],
    })),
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
 * the server-computed plan price (Meal Plan v2: the sum of the possibly
 * swapped meals minus the meal-plan discount, after margin rules), every line
 * keeps its own meal price, and delivery is the zone fee multiplied by the
 * plan's number of days.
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
      // Cart lines carry no swap keys at all, so their payload is unchanged.
      ...(mealPlan ? substitutionColumns(item.substitution) : {}),
      calculatedNutrition: nutrition,
    };
  });

  if (mealPlan) {
    // The quote was priced from one read of the catalog and the lines from a
    // second; a price edited between the two reads must not be charged
    // inconsistently. Rare, and a retry reads consistent data.
    const linesTotal = addKobo(items.map((item) => item.unit_base_price_kobo));
    if (linesTotal !== mealPlan.pricing.mealsTotalKobo) {
      throw new OrderError("ORDER_CREATION_FAILED", "The meal plan's prices changed while your order was being checked. Please try again.", {
        status: 500,
        stage: "pricing",
      });
    }
  }

  // Plan meal lines keep each meal's own price for history; the customer pays
  // the server-computed plan price. A basket is delivered once, so it pays one
  // zone fee; a meal plan is delivered every day, so it pays the zone fee for
  // each day of the plan (assumption A12).
  const subtotalKobo = mealPlan
    ? addKobo([mealPlan.pricing.subtotalKobo])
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
    mealPlan: mealPlanSummary(mealPlan, items),
  };
}
