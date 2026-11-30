import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { allergiesKey, diffMealPlanQuotes, parsePublicQuote, QUOTE_STATUS } from "../utils/mealPlanQuoteModel.js";
import { mealPlanQuoteKeys, useMealPlanQuotes } from "./useMealPlanQuotes.js";

export const CHECKOUT_QUOTE_STATUS = Object.freeze({ ...QUOTE_STATUS, changed: "changed" });

/**
 * Keeps meal-plan checkout on a confirmed server quote (Meal Plan v2).
 *
 * - Fetches a fresh quote for the selected plan and allergies on load (and on
 *   window focus).
 * - A selection with no stored signature (for example a migrated version 1
 *   selection) adopts the fresh quote: checkout shows its full breakdown
 *   before anything is ordered.
 * - When the fresh quote's signature differs from the stored one, the status
 *   is `changed`: the page shows the new breakdown and the changed meals, and
 *   the customer must `confirm()` before ordering again.
 * - `receiveServerQuote(quote)` applies the fresh quote returned with a 409
 *   MEAL_PLAN_QUOTE_CHANGED, which also makes the status `changed`.
 *
 * Returns `{ status, quote, change, confirm, receiveServerQuote, retry, isFetching }`
 * where `quote` is the quote to display (null while loading or on error) and
 * `change` is `diffMealPlanQuotes(previous, quote)` when changed.
 */
export function useMealPlanCheckoutQuote({ planId, selection, update, enabled = true }) {
  const queryClient = useQueryClient();
  const quotes = useMealPlanQuotes(planId ? [planId] : [], selection.allergies, { enabled: enabled && Boolean(planId) });
  const entry = planId ? quotes.entry(planId) : { status: QUOTE_STATUS.loading };
  const [accepted, setAccepted] = useState(null);
  const latest = entry.status === QUOTE_STATUS.ok && quotes.isCurrent ? entry.quote : null;
  const confirmedSignature = selection.quoteSignature ?? null;

  let status = QUOTE_STATUS.loading;
  if (entry.status === QUOTE_STATUS.error) status = QUOTE_STATUS.error;
  else if (latest && (confirmedSignature === null || confirmedSignature === latest.quoteSignature)) status = QUOTE_STATUS.ok;
  else if (latest) status = CHECKOUT_QUOTE_STATUS.changed;

  // Remember the last quote the customer was shown and agreed to, so a later
  // change can list the meals that changed (adjusting state during render).
  if (status === QUOTE_STATUS.ok && accepted?.quoteSignature !== latest.quoteSignature) setAccepted(latest);

  const adoptSignature = status === QUOTE_STATUS.ok && confirmedSignature === null ? latest.quoteSignature : null;
  useEffect(() => {
    if (adoptSignature) update({ quoteSignature: adoptSignature });
  }, [adoptSignature, update]);

  const previous = accepted && accepted.id === planId && accepted.quoteSignature === confirmedSignature ? accepted : null;
  const change = status === CHECKOUT_QUOTE_STATUS.changed ? diffMealPlanQuotes(previous, latest) : null;

  const confirm = useCallback(() => {
    if (!latest) return;
    setAccepted(latest);
    update({ quoteSignature: latest.quoteSignature });
  }, [latest, update]);

  const receiveServerQuote = useCallback((raw) => {
    const quote = parsePublicQuote(raw);
    if (!quote || quote.id !== planId) return false;
    const key = mealPlanQuoteKeys.list([planId], allergiesKey(selection.allergies));
    queryClient.setQueryData(key, (current) => {
      const next = new Map(current?.quotes ?? []);
      next.set(planId, Object.freeze({ status: QUOTE_STATUS.ok, quote }));
      return { allergiesKey: allergiesKey(selection.allergies), quotes: next };
    });
    return true;
  }, [planId, queryClient, selection.allergies]);

  return {
    status,
    quote: latest,
    errorCode: entry.status === QUOTE_STATUS.error ? entry.code : null,
    change,
    confirm,
    receiveServerQuote,
    retry: quotes.refetch,
    isFetching: quotes.isFetching,
  };
}
