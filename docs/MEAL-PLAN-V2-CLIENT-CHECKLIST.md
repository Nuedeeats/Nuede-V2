# Meal plans: before we switch on the new pricing and allergy swaps

This is your to-do list before the new meal plans go live. Until every box is ticked, customers may see the wrong prices, or be told a plan can't be made safe when it could be.

Everything below is done in the **admin dashboard**. Only owners and administrators can change cost prices and pricing rules. Editors can see them but can't change them.

---

## What is changing

- **Allergies.** When a customer ticks an allergy, any meal in their plan that contains it is automatically swapped for a safe meal. If there is no safe meal for a slot, the customer can't order that plan and is given the dietitian's number instead. They are never sent a meal containing their allergy.
- **Prices.** A plan no longer has a price you type in. Its price is the total of its meals' own prices, minus your meal-plan discount.
- **Your profit.** Before any price is shown or charged, the discount is checked against your minimum profit margin, using cost prices that only you can see.

---

## 1. Tag where each meal can be swapped in

**Where:** Menu → Edit (or Manage, for meals with options) → "Can be swapped into"

- [ ] For **every meal**, tick each slot (Breakfast, Lunch, Dinner, Snack) where it could replace another meal.
- [ ] **Check the slots we filled in for you.** We pre-ticked each meal's slots from your current plan schedules. These are only a starting point, so please look at every one.
- [ ] Leave every slot empty for a meal that should **never** be used as a replacement.
- [ ] Use the **"Meal plan data"** box at the top of the Menu page. Click **Show them** next to "meals have no swap slots" to see what is left.

*Why it matters:* a meal can only be swapped in if it is tagged for that slot. The more safe meals you tag, the fewer customers are turned away.

## 2. Enter a cost price for every meal used in a plan

**Where:** Menu → Edit → "Cost price (NGN)". For meals with options, open each option and enter its own cost.

- [ ] Enter a cost price for **every meal and every option** that appears in a plan, or that could be swapped into one.
- [ ] Click **Show them** next to "meals have no cost price" until that count is zero.
- [ ] Check the "Margin at full price" hint under each cost. It turns amber if the cost is at or above the selling price.

*Why it matters:* if any meal in a plan has no cost price, **that plan gets no discount** while a minimum margin is set. Customers will simply see the full price.

Customers never see cost prices.

## 3. Set your pricing rules

**Where:** Settings → Meal plan pricing

- [ ] **Meal plan discount (%)**: how much cheaper a plan is than buying its meals one by one (0–50%).
- [ ] **Minimum profit margin (%)**: the lowest profit you'll accept on a plan (0 means off). If the discount would push a plan below this, the discount is reduced for that plan automatically.
- [ ] **Minimum price per meal (NGN)** (optional): the lowest a plan can cost per meal. Leave it empty to turn it off.
- [ ] Click **Save meal plan pricing**, and check the worked example under the fields.

## 4. Clear the warnings on the Meal Plans page

**Where:** Meal Plans

- [ ] The banner at the top should say **"All 5 plans meet your pricing rules."**
- [ ] For each plan that "needs attention", read its warning and fix it:
  - **"N meals have no cost price, so this plan gets no discount."** Enter the missing costs (step 2). The link takes you straight there.
  - **"Discount reduced to Y% on this plan to keep your X% margin."** This is allowed. Check you're happy with the lower discount, or review the meal prices or costs.
  - **"Below your minimum margin even at full price."** The plan's meals cost too much compared with their prices. It is still sold, at full price. Review the meal prices or costs.
- [ ] Check each plan's price, discount and margin on its card. Cost and margin are visible to admins only.

## 5. Review the allergy coverage table

**Where:** Meal Plans → "Allergen coverage" table

Each cell shows what happens for a customer with one allergy:

- ✓ **no swaps**: the plan is already safe.
- **N swaps**: we'll swap N meals automatically.
- ✗ **N slots can't be made safe**: customers with that allergy can't order this plan and are referred to the dietitian.

- [ ] For every ✗ cell, decide what to do:
  - **tag more meals** for that slot (step 1), or **add a suitable meal**; or
  - **accept** that customers with that allergy are referred to the dietitian for that plan.
- [ ] Click a cell to open the **Allergy check**. It shows the swapped menu and the price after swaps. You can also tick several allergies at once there to check combinations.

## 6. Approve what customers will read

Please read and approve, or send us changes to, the following:

- [ ] **Swap wording**, such as "Swapped" and "Replaces Creamy Chicken · contains dairy", and "Adjusted for your allergies (2 meals swapped)".
- [ ] **When a plan can't be made safe**: "We can't make Day 3 breakfast safe for a dairy allergy. Please speak to our dietitian on +234 907 601 0745."
- [ ] **Kitchen cross-contact note**: "Our kitchen prepares every meal in the same space, so we can't rule out cross-contact with other allergens. If your allergy is severe, please speak to our dietitian before ordering."
- [ ] **Price lines**: "Meals total", "Meal plan discount", "Plan price", "Delivery is added at checkout (per day)".
- [ ] **When the price changes during checkout**: "Your plan's meals or price changed. The plan price is now ₦X (it was ₦Y)."
- [ ] **FAQ answers** to "How do Nuede meal plans work?" and "What if I have allergies?".
- [ ] **Kitchen view of an order**: "N meals were swapped for the customer's allergies. Prepare the swapped meals shown below, not the plan's usual meals."

## 7. Confirm the business rules we assumed

We built the system on the eleven rules below. Each one can be changed. Please tick each one to confirm it, or tell us what you'd like instead. (Full wording: A1–A11 in `docs/MEAL-PLAN-V2-CYCLES.md`.)

- [ ] **A1. Which meal replaces an unsafe one.** First, a safe option of the same meal. Otherwise, another meal tagged for that slot, preferring one not already used that day, then the closest calories, then the closest price.
- [ ] **A2.** A swapped-in meal is charged at **its own price**, so a plan can cost slightly more or less after swaps.
- [ ] **A3.** The discounted price is **rounded up to the nearest naira**, and is never more than the full price.
- [ ] **A4.** **Margin** = (price − cost) ÷ price.
- [ ] **A5.** If the discount would break your margin, the **discount is reduced** just enough. The order is not refused.
- [ ] **A6.** If a plan is below your margin **even at full price**, it is sold at full price and you are warned. It is not blocked.
- [ ] **A7.** If a margin is set but **any meal in the plan has no cost price**, that plan gets **no discount** and you are warned.
- [ ] **A8.** The **largest discount** you can set is **50%**.
- [ ] **A9.** **"Other allergies"** typed in by the customer can't be checked automatically, so the customer must still read the guidance and tick to confirm.
- [ ] **A10.** If a plan's usual meal is **sold out or unavailable**, the plan can't be ordered until it is back. Swaps are only for allergies.
- [ ] **A11.** **Owners and administrators** can change cost prices and pricing rules. Editors can only view them.

There are also a few open questions in the Meal Plan v2 cycle reports (`docs/MEAL-PLANS-CYCLE6.md` to `CYCLE12.md`), for example whether editors should see cost prices at all. Please answer these too.

---

## When everything is ticked

Tell us, and we will:

1. apply the database changes and deploy the updated server functions;
2. publish the updated website and admin dashboard;
3. place a small test order with an allergy, and check the price, the swaps and the WhatsApp message with you.

You can switch the pricing rules off at any time by setting the discount and the minimum margin to 0%. Allergy swaps stay on, because they keep customers safe.
