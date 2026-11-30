import { formatKobo } from "@nuede/domain/currency";

import { EmptyState } from "../../../components/ui/FeedbackStates.jsx";
import { MetricCard, Panel } from "../../../components/ui/AdminPrimitives.jsx";
import { mealPlanDiscountSummary } from "../utils/analyticsUtils.js";

/**
 * Meal Plan v2: the "Meal plan discounts given" figure beside the meal-plan
 * sales table, with the meals-total value it was taken from and how many
 * paid plan orders had allergy swaps. Hidden until the database returns the
 * new aggregates.
 */
export function MealPlanDiscountSummary({ rows }) {
  const summary = mealPlanDiscountSummary(rows);
  if (!rows?.length || !summary.available) return null;
  return <div className="grid gap-4 sm:grid-cols-3" aria-label="Meal plan discounts">
    <MetricCard label="Meal plan discounts given" value={formatKobo(summary.discountKobo)} detail={`From ${formatKobo(summary.mealsTotalKobo)} of meals at full price`} />
    <MetricCard label="Paid meal plan orders" value={summary.paidOrders.toLocaleString("en-NG")} detail="Verified in this period" />
    <MetricCard label="Orders with allergy swaps" value={summary.ordersWithSwaps.toLocaleString("en-NG")} detail="Paid plan orders with at least one swap" />
  </div>;
}

/**
 * Renders verified sales per fixed meal plan: paid orders and revenue (the
 * order totals, so plan rows reconcile with the meal-plan order-type figure),
 * plus the Meal Plan v2 discount given and orders with allergy swaps.
 */
export function MealPlanSalesTable({ rows }) {
  if (!rows?.length) return <EmptyState title="No meal plan sales in this period" message="Plan sales appear after an eligible paid meal-plan order." />;
  const v2 = rows.some((row) => "discount_kobo" in row);
  return <Panel className="min-w-0 overflow-hidden">
    <div className="p-5 pb-3 sm:p-6 sm:pb-3"><h2 className="text-lg font-semibold text-brand-950">Meal plan sales</h2><p className="mt-1 text-sm text-muted">Verified paid meal-plan orders per plan. Revenue is each order's total, including delivery; plan meals are not counted in product sales.{v2 ? " Orders placed before calculated plan prices have no discount recorded." : ""}</p></div>
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Meal plan sales table"><table className="w-full min-w-[34rem] border-collapse text-left"><caption className="sr-only">Meal plan sales</caption><thead><tr className="border-y border-line bg-canvas text-xs uppercase tracking-wide text-muted"><th className="px-5 py-3">Plan</th><th className="px-5 py-3 text-right">Paid orders</th><th className="px-5 py-3 text-right">Revenue</th>{v2 ? <><th className="px-5 py-3 text-right">Discount given</th><th className="px-5 py-3 text-right">Orders with swaps</th></> : null}</tr></thead><tbody>{rows.map((row, index) => <tr key={`${row.meal_plan_id || "unnamed"}-${row.meal_plan_name}-${index}`} className="border-b border-line last:border-0"><td className="px-5 py-4 text-sm font-semibold text-brand-950">{row.meal_plan_name}</td><td className="px-5 py-4 text-right text-sm">{Number(row.paid_orders || 0).toLocaleString("en-NG")}</td><td className="px-5 py-4 text-right text-sm font-semibold">{formatKobo(row.revenue_kobo || "0")}</td>{v2 ? <><td className="px-5 py-4 text-right text-sm">{formatKobo(row.discount_kobo || "0")}</td><td className="px-5 py-4 text-right text-sm">{Number(row.orders_with_swaps || 0).toLocaleString("en-NG")}</td></> : null}</tr>)}</tbody></table></div>
  </Panel>;
}

/** Renders a reusable product or zone sales ranking table. */
export function SalesRankingTable({ title, description, rows, nameKey, secondaryNameKey, rank = false }) {
  if (!rows?.length) return <EmptyState title={`No ${title.toLowerCase()} in this period`} message="This breakdown will appear after an eligible paid order contains matching purchase snapshots." />;
  return <Panel className="min-w-0 overflow-hidden">
    <div className="p-5 pb-3 sm:p-6 sm:pb-3"><h2 className="text-lg font-semibold text-brand-950">{title}</h2><p className="mt-1 text-sm text-muted">{description}</p></div>
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`${title} table`}><table className="w-full min-w-[34rem] border-collapse text-left"><caption className="sr-only">{title}</caption><thead><tr className="border-y border-line bg-canvas text-xs uppercase tracking-wide text-muted">{rank ? <th className="px-5 py-3">Rank</th> : null}<th className="px-5 py-3">Name</th><th className="px-5 py-3 text-right">Quantity</th><th className="px-5 py-3 text-right">Base revenue</th></tr></thead><tbody>{rows.map((row, index) => <tr key={`${row[nameKey]}-${row[secondaryNameKey] || ""}-${index}`} className="border-b border-line last:border-0">{rank ? <td className="px-5 py-4 text-sm font-semibold text-brand-700">#{row.revenue_rank || index + 1}</td> : null}<td className="px-5 py-4 text-sm"><p className="font-semibold text-brand-950">{row[nameKey]}</p>{secondaryNameKey && row[secondaryNameKey] ? <p className="mt-1 text-xs text-muted">{row[secondaryNameKey]}</p> : null}</td><td className="px-5 py-4 text-right text-sm">{Number(row.quantity_sold || 0).toLocaleString("en-NG")}</td><td className="px-5 py-4 text-right text-sm font-semibold">{formatKobo(row.revenue_kobo || "0")}</td></tr>)}</tbody></table></div>
  </Panel>;
}
