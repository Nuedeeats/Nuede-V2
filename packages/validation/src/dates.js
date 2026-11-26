import { z } from "zod";

/** Validates both the shape and the real calendar meaning of YYYY-MM-DD text. */
function isCalendarDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// A real YYYY-MM-DD calendar date. Business-window rules (for example the
// meal-plan start window) live with the feature that owns them.
export const calendarDateSchema = z.string().refine(isCalendarDate, "Use a valid calendar date.");
