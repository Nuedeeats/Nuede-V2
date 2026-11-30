import { formatKobo } from "@nuede/domain/currency";
import { formatNutritionValue, NUTRITION_FIELDS } from "@nuede/domain/nutrition";
import { AlertTriangle } from "lucide-react";
import { Link } from "react-router-dom";

import { mealPlanPath } from "../../../app/routePaths.js";
import { Card } from "../../../components/ui/Surface.jsx";
import { PlanSchedule } from "../../meal-plans/components/PlanSchedule.jsx";
import { allergenLabelList, formatPlanDateRange, goalLabel } from "../../meal-plans/utils/mealPlanModel.js";
import { priceCardModel } from "../../meal-plans/utils/mealPlanQuoteModel.js";
import { CHECKOUT_SOURCE } from "../utils/checkoutModel.js";

/** Renders aggregate checkout macros (order total, or a plan's average per day) and their completeness. */
function NutritionReview({ nutrition, title = "Order nutrition" }) {
  if (!nutrition?.hasAny) return <p className="mt-3 text-sm text-muted">Nutrition information is unavailable for this order.</p>;
  return (
    <div className="mt-4 rounded-control bg-canvas p-4">
      <p className="text-xs font-bold uppercase tracking-[0.14em] text-brand-700">{title}</p>
      <dl className="mt-3 grid grid-cols-2 gap-3">
        {NUTRITION_FIELDS.map(({ key, label }) => (
          <div key={key}><dt className="text-xs text-muted">{label}</dt><dd className="mt-1 text-sm font-semibold text-brand-950">{formatNutritionValue(key, nutrition[key])}{nutrition[`${key}Complete`] ? "" : "*"}</dd></div>
        ))}
      </dl>
      {!nutrition.isComplete ? <p className="mt-3 text-xs leading-5 text-warning">*Some nutrition information is missing, so these totals are estimates.</p> : null}
    </div>
  );
}

/** Renders the configured basket lines included in checkout. */
function CartReview({ items }) {
  return (
    <ul className="mt-5 divide-y divide-line">
      {items.map((item, index) => (
        <li key={item.key || index} className="grid gap-2 py-4 first:pt-0">
          <div className="flex items-start justify-between gap-4">
            <div><p className="font-semibold text-brand-950">{item.product?.name || "Unavailable meal"} × {item.configuration.quantity}</p>{item.variant ? <p className="mt-1 text-xs text-brand-700">{item.variant.name}</p> : null}</div>
            <p className="text-sm font-semibold text-brand-950">{item.price.complete ? formatKobo(item.price.linePriceKobo) : "Unavailable"}</p>
          </div>
          {item.addons.length ? <p className="text-xs leading-5 text-muted">Add-ons: {item.addons.map((addon) => addon.name).join(", ")}</p> : null}
          {!item.orderable ? <p className="flex gap-2 text-xs leading-5 text-danger"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{item.message}</p> : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * Renders the chosen fixed plan: name, date range, the customer's goal
 * and declared allergies (with a link to change them on the plan page), and a
 * collapsible day-by-day list of the plan's meals. Meal Plan v2: `plan` is
 * personalised for the customer's allergies, so swapped meals are marked;
 * the price breakdown is in the totals below.
 */
function MealPlanReview({ plan, selection }) {
  if (!plan) return <p className="mt-5 text-sm text-muted">Choose a meal plan to continue.</p>;
  const declared = [...allergenLabelList(selection.allergies), ...(selection.otherAllergies ? [`Other: ${selection.otherAllergies}`] : [])];
  const dates = formatPlanDateRange(selection.startDate, plan.durationDays);
  return (
    <div className="mt-5 grid gap-4">
      <div>
        <p className="font-semibold text-brand-950">{plan.name}</p>
        <p className="mt-1 text-sm text-muted">{plan.shapeLabel}{dates ? ` · ${dates}` : ""}</p>
        {selection.goal ? <p className="mt-1 text-sm text-muted">Goal: {goalLabel(selection.goal)}</p> : null}
      </div>
      <div className="rounded-control border border-line p-3 text-sm">
        <div className="flex items-start justify-between gap-3">
          <p><span className="font-semibold text-brand-950">Declared allergies:</span> <span className="text-muted">{declared.length ? declared.join(", ") : "None declared"}</span></p>
          <Link className="inline-flex min-h-11 shrink-0 items-center font-semibold text-brand-700 underline underline-offset-4" to={mealPlanPath(plan.slug)}>Change<span className="sr-only"> allergies on the {plan.name} page</span></Link>
        </div>
        {declared.length ? <p className="text-xs text-muted">Our kitchen will see these on your order.</p> : null}
      </div>
      <details className="rounded-control border border-line">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 font-semibold text-brand-950">Day-by-day meals</summary>
        <div className="border-t border-line p-3"><PlanSchedule plan={plan} startDate={selection.startDate} idPrefix="checkout-plan-day" /></div>
      </details>
    </div>
  );
}

/**
 * Renders source items, delivery fee, nutrition, and estimated checkout total.
 * For a meal plan (`deliveryDays` set) delivery is the zone fee for each plan
 * day, and the per-day breakdown is shown under the delivery line.
 *
 * Meal Plan v2: for a meal plan, `mealPlanQuote` is the confirmed server
 * quote; the totals show Meals total, Meal plan discount (−₦X, Y%; hidden
 * at 0) and Plan price before delivery. Nothing here is authoritative.
 */
export function CheckoutReview({ source, cartItems, mealPlan = null, mealPlanSelection = null, mealPlanQuote = null, nutrition, subtotalKobo, selectedZone, deliveryDays = null, deliveryFeeKobo = null, totalKobo }) {
  const perDay = Number.isInteger(deliveryDays) && deliveryDays >= 1;
  const planPrice = source !== CHECKOUT_SOURCE.cart && mealPlanQuote ? priceCardModel(mealPlanQuote) : null;
  let deliveryValue = "Choose an area";
  if (selectedZone) deliveryValue = deliveryFeeKobo === null ? "Unavailable" : formatKobo(deliveryFeeKobo);
  return (
    <Card as="section" className="p-5 sm:p-6" aria-labelledby="checkout-review-title">
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">Order review</p>
      <h2 id="checkout-review-title" className="mt-2 font-display text-2xl text-brand-950">{source === CHECKOUT_SOURCE.cart ? "Your basket" : "Your meal plan"}</h2>
      {source === CHECKOUT_SOURCE.cart ? <CartReview items={cartItems} /> : <MealPlanReview plan={mealPlan} selection={mealPlanSelection} />}
      <NutritionReview nutrition={nutrition} title={source === CHECKOUT_SOURCE.cart ? "Order nutrition" : "Average nutrition per day"} />
      <dl className="mt-5 border-t border-line pt-4 text-sm">
        {planPrice ? <div className="mb-3 flex justify-between gap-4"><dt className="text-muted">Meals total</dt><dd className="font-semibold text-brand-950">{planPrice.mealsTotal}</dd></div> : null}
        {planPrice?.showDiscount ? <div className="mb-3 flex justify-between gap-4"><dt className="text-muted">Meal plan discount ({planPrice.discountPercent})</dt><dd className="font-semibold text-success">{planPrice.discount}</dd></div> : null}
        <div className="flex justify-between gap-4"><dt className={planPrice ? "font-semibold text-brand-950" : "text-muted"}>{source === CHECKOUT_SOURCE.cart ? "Estimated food subtotal" : "Plan price"}</dt><dd className="font-semibold text-brand-950">{subtotalKobo === null ? "Unavailable" : formatKobo(subtotalKobo)}</dd></div>
        {/* The per-day note is a second <dd> of "Delivery": a <p> directly in a <dl> is invalid (axe definition-list). */}
        <div className="mt-3 flex flex-wrap justify-between gap-x-4"><dt className="text-muted">Delivery{selectedZone ? ` · ${selectedZone.name}` : ""}</dt><dd className="font-semibold text-brand-950">{deliveryValue}</dd>{perDay ? <dd className="mt-1 w-full text-xs leading-5 text-muted">{selectedZone ? `${formatKobo(selectedZone.feeKobo)} × ${deliveryDays} ${deliveryDays === 1 ? "day" : "days"} · ` : ""}Your plan is delivered each day, so delivery is charged for every day.</dd> : null}</div>
        <div className="mt-4 flex justify-between gap-4 border-t border-line pt-4 text-base"><dt className="font-semibold text-brand-950">Estimated total</dt><dd className="font-display text-2xl text-brand-950">{totalKobo === null ? "—" : formatKobo(totalKobo)}</dd></div>
      </dl>
      <p className="mt-4 text-xs leading-5 text-muted">We'll confirm availability, the delivery fee, and your final total before your order is placed.</p>
    </Card>
  );
}
