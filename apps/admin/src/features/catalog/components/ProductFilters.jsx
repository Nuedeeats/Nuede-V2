import { FilterBar } from "../../../components/ui/AdminPrimitives.jsx";
import { SelectInput, TextInput } from "../../../components/ui/FormControls.jsx";
import { allergenFilterOptions, catalogStatusOptions } from "../utils/catalogUtils.js";
import { dataGapFilterOptions, MEAL_SLOT_GAP_FILTERS } from "../utils/mealCostUtils.js";

/**
 * Renders controlled search, category, status, type, allergen and data-gap
 * filters. "No cost price" is disabled when cost prices could not be loaded.
 */
export function ProductFilters({ filters, categories, onChange, costsAvailable = true }) {
  return <FilterBar><TextInput fieldClassName="min-w-60 flex-1" label="Search products" type="search" placeholder="Search by meal or group name" value={filters.search} onChange={(event) => onChange({ ...filters, search: event.target.value })} /><SelectInput fieldClassName="min-w-40" label="Type" value={filters.type} onChange={(event) => onChange({ ...filters, type: event.target.value })}><option value="all">All meal types</option><option value="standard">Standard meals</option><option value="grouped">Grouped meals</option></SelectInput><SelectInput fieldClassName="min-w-44" label="Category" value={filters.category} onChange={(event) => onChange({ ...filters, category: event.target.value })}><option value="all">All categories</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</SelectInput><SelectInput fieldClassName="min-w-44" label="Status" value={filters.status} onChange={(event) => onChange({ ...filters, status: event.target.value })}>{catalogStatusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</SelectInput><SelectInput fieldClassName="min-w-52" label="Allergens" value={filters.allergens || "all"} onChange={(event) => onChange({ ...filters, allergens: event.target.value })}>{allergenFilterOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</SelectInput><SelectInput fieldClassName="min-w-48" label="Data gaps" value={filters.gaps || "all"} onChange={(event) => onChange({ ...filters, gaps: event.target.value })}>{dataGapFilterOptions.map((option) => <option key={option.value} value={option.value} disabled={option.value === MEAL_SLOT_GAP_FILTERS.noCost && !costsAvailable}>{option.label}</option>)}</SelectInput></FilterBar>;
}
