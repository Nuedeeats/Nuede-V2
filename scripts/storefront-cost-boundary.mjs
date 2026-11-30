// Meal Plan v2, Cycle 12: cost and margin data must never reach the storefront.
// Cost prices and margin results stay in the admin app and on the server
// (MEAL-PLAN-V2-CYCLES.md, "Server is authoritative"). This scan fails when any
// of the server-only names appears in storefront source or in the storefront
// build output. It is run by `npm run test:secrets` and at the end of the
// storefront build, so a leak fails both.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** Database names that only the admin app and the server may use. */
export const SERVER_ONLY_COST_TOKENS = Object.freeze(["meal_costs", "cost_kobo", "min_margin_bps", "meal_plan_pricing_flags"]);

const TEXT_FILE = /\.(?:m?js|jsx|cjs|ts|tsx|json|html|css|txt|xml|svg|map|webmanifest)$/i;
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);

/** Lists every text file under `directory`; a missing directory throws. */
async function listTextFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const name = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listTextFiles(name));
    else if (TEXT_FILE.test(entry.name)) files.push(name);
  }
  return files;
}

/** Returns `[{ token, index }]` for every server-only name in `text`. */
export function findCostTokens(text) {
  const hits = [];
  for (const token of SERVER_ONLY_COST_TOKENS) {
    let index = text.indexOf(token);
    while (index !== -1) {
      hits.push({ token, index });
      index = text.indexOf(token, index + token.length);
    }
  }
  return hits;
}

/**
 * Scans the given directories (all must exist: a missing build is a failed
 * scan, never a clean one) and returns `{ files, violations }`, where each
 * violation is `"<file>: <token>"`.
 */
export async function scanForCostTokens(directories) {
  const violations = [];
  let files = 0;
  for (const directory of directories) {
    for (const file of await listTextFiles(directory)) {
      files += 1;
      const text = await readFile(file, "utf8");
      for (const token of new Set(findCostTokens(text).map((hit) => hit.token))) {
        violations.push(`${path.relative(process.cwd(), file)}: ${token}`);
      }
    }
  }
  if (files === 0) violations.push(`no files scanned in ${directories.join(", ")}`);
  return { files, violations };
}

/** Storefront source and build output, relative to the repository root. */
export function storefrontCostBoundaryDirectories(repositoryRoot, { source = true, build = true } = {}) {
  const directories = [];
  if (source) directories.push(path.join(repositoryRoot, "apps", "storefront", "src"));
  if (build) directories.push(path.join(repositoryRoot, "apps", "storefront", "dist"));
  return directories;
}

/** Throws with every violation listed when cost or margin names reach the storefront. */
export async function assertStorefrontCostBoundary(repositoryRoot, options) {
  const { files, violations } = await scanForCostTokens(storefrontCostBoundaryDirectories(repositoryRoot, options));
  if (violations.length) {
    throw new Error(`Cost or margin data reached the storefront (Meal Plan v2 boundary):\n${violations.join("\n")}`);
  }
  return files;
}
