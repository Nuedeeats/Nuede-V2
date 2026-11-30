# Nuede storefront redesign — Phase 1 audit and plan

Status: **awaiting approval. No code has been changed.**

Design reference: Claude Design canvas "Nuede — Premium Redesign" (artboards `Home` 1440×7600 and `Menu` 1440×3800).

---

## 1. Codebase audit

### Stack
- npm workspaces monorepo. Two independent Vite 7 + React 19 apps: `apps/storefront` (public site, prerendered/SSR via `entry-server.jsx` + `scripts/build-storefront.mjs`) and `apps/admin` (back office).
- Styling: **Tailwind CSS v4** (`@tailwindcss/vite`), utility classes inline in JSX. No CSS modules / styled-components.
- Icons: `lucide-react`. Forms: `react-hook-form` + zod. Data: TanStack Query + Supabase.
- Shared packages: `@nuede/config` (brand tokens, fonts, logo), `@nuede/domain`, `@nuede/validation`.

### Global style / theme files
| File | Role |
|---|---|
| `packages/config/src/brand.css` | Single source of tokens. Self-hosted Poppins 400/500/600/700 `@font-face`; Tailwind `@theme` (colors, fonts, radii, shadow); `:root` brand variables. Imported by **both** apps. |
| `apps/storefront/src/styles.css` | Imports Tailwind + brand.css; base layer (box-sizing, focus ring, selection), dialog backdrop, `hero-enter` keyframes, reduced-motion rules. |
| `apps/admin/src/styles.css` | Same base layer for admin. |
| `apps/storefront/src/features/launch-countdown/launch-countdown.css` | Plain CSS for the launch countdown band and announcement bar. |
| `apps/*/index.html` | `<meta name="theme-color" content="#fafbf8">`. |

### Storefront component structure
- **Layout:** `components/layout/StorefrontLayout.jsx` (skip link, header, launch announcement, `<main>`, footer), `StorefrontHeader.jsx` (logo, desktop nav, basket button, mobile nav dialog, cart dialog), `StorefrontFooter.jsx`, `Container.jsx` (`max-w-7xl` + gutters).
- **UI primitives:** `components/ui/Button.jsx` (`Button` variants primary/inverse/secondary/ghost/destructive, sizes; `IconButton`), `Surface.jsx` (`Card`, `Badge`, `SectionHeading`, `PageHeader`), `FormControls.jsx` (`TextInput`, `SelectInput`, `TextArea`, `CheckboxField`), `FeedbackStates.jsx` (Loading/Error/Empty/InlineLoading), `Dialog.jsx` (native `<dialog>`), `Toast.jsx`, `ContactBrandIcons.jsx`.
- **Feature components:** content (`Hero`, `FeaturedMeals`, `ScrollCarousel`, `Testimonials`, `FeedbackForm`), launch-countdown, menu (`MenuControls`, `MenuProductCard`, `MenuSkeleton`, `ProductImage`), saved-meals (`FavoriteButton`), cart (`CartDialog`), product-detail (`ProductDetailDialog`, `ConfiguredNutrition`), meal-plans (quiz, cards, schedule, price, allergy UI), checkout (sections, review, Paystack/WhatsApp states).

### Storefront routes (`app/routePaths.js`, `app/router.jsx`)
`/` Home · `/menu` Menu · `/menu/:slug` Product · `/meal-plans` Meal plans · `/meal-plans/:slug` Meal plan detail · `/saved` Saved · `/checkout` Checkout · `/payment` Payment result · `/high-protein-meals`, `/delivery/abuja`, `/about`, `/faq`, `/contact` (SEO landing pages) · `/planner` (redirect) · 404 · error boundary page.

### Admin app
13 pages (dashboard, orders, menu/catalog, meal plans, analytics, testimonials, feedback, delivery, settings, login…). **Not covered by the design** — see decision D2.

### Tests and scripts that constrain markup/styling (must keep passing, must not be edited)
`npm test` runs `scripts/*.test.js`; many tests read source files as text. Relevant constraints found:
- `verify-branding.test.js`: header and footer must keep `@nuede/config/nuede-logo.svg` with the exact string `alt="Nuede" width="374" height="112" className="h-auto w-32 shrink-0"`; brand.css must keep `--nuede-green/pale-yellow/orange/gold` hex values, `--color-brand-700: var(--nuede-green)`, `--font-sans`/`--font-display` = Poppins, self-hosted 400/500/600/700 files, and **no `https:` font URL**.
- `verify-whatsapp-payment-and-inverse-button.test.js`: `Button.jsx` must contain exactly `inverse: "bg-white text-brand-950 hover:bg-brand-100 active:bg-brand-200"`.
- `verify-meal-plans-cycle5.test.js`: `HomePage.jsx` must keep the literal `title: "Goal-based meal plans", text: "Five plans, matched to your goal"`; Hero slide literal for meal plans.
- `verify-cycle8-saved-meals.test.js`: FavoriteButton keeps `aria-pressed` and `Remove ${productName} from saved meals`.
- Browser scripts (`verify-*-browser.mjs`) locate `section`, `article`, `summary`, `footer`, `dialog[open]`, `#feedback`, `#checkout-meal-plan-quote-changed`, `a[href=…]` — semantic elements and ids must stay.
- Pre-existing quirk: `bg-brand-200` (used by the test-locked `inverse` variant) is **not defined** in the theme, so `active:bg-brand-200` currently does nothing. I will leave it as is (the string is test-locked).

---

## 2. Design reference inventory

The design covers **two pages** of the storefront only. Its visual language:
- **Square everything** — `border-radius: 0` on buttons, inputs, chips, cards, images, badges.
- **Light, large display type** — Poppins **300**, `letter-spacing: -0.03 to -0.04em`, line-height ~1.0–1.1, fluid `clamp()` sizes (hero up to 108px).
- **Uppercase tracked micro-labels** — 10–12px, weight 500, letter-spacing 0.16–0.3em (eyebrows, nav, buttons, meta).
- **Very generous whitespace** — section padding `clamp(140px,16vw,240px)`, gutters `clamp(24px,6vw,96px)`, content max ~1248px, card grid gaps 72–96px vertical / 48px horizontal.
- **Hairline 1px borders** instead of cards and shadows; no shadows except one floating bar.
- **Outline/solid rectangular buttons** — 48–58px tall, dark solid primary (hover → green), outlined secondary (hover → dark fill), pale-yellow CTA on dark sections.
- **Editorial imagery** — 4:5 portrait image blocks, large full-bleed hero photo block, dark kitchen photo block.
- Dark (`#102318`) bands with pale-yellow (`#FDF2A3`) accents.

### Home artboard — sections
1. Announcement bar (dark, pale-yellow uppercase text).
2. Header: 3-column grid — nav left (Menu, Meal Plans, About, FAQ), logo centred, Saved / Basket (count square) / "Order now" button right; mobile = square hamburger + basket icon.
3. Hero: centred eyebrow, huge light H1, paragraph, two buttons (solid + outline), then a large photo block below.
4. Promise row: three centred icon + uppercase title + text columns.
5. About statement: centred eyebrow, large light paragraph, underlined "Our story" link.
6. Featured meals: eyebrow + H2 + "View the full menu" underlined link; 3-column grid of borderless cards (4:5 image, save button on image, category, name, macro line, price + outline "Add to basket").
7. How it works: kitchen photo + numbered 01–03 steps + CTA.
8. Meal plans (dark): "Coming soon", 5-plan list, email "Notify me" form.
9. Testimonial: single large quote, name, square prev/next buttons.
10. FAQ: two columns, `<details>` with "+" that rotates when open.
11. Footer (dark): big CTA headline + button, 4 columns (logo/blurb, Explore, Nuede, Get in touch), bottom bar with nutrition disclaimer and ©.

### Menu artboard — sections
1. Announcement bar + header (as above, Menu active with underline; basket as outlined button).
2. Centred page hero: eyebrow "The menu", light H1, paragraph.
3. Sticky filter bar between hairlines: square category chips (selected = dark fill), "High protein" toggle (selected = pale yellow), search input with icon, Sort select.
4. Result count label (uppercase).
5. Product grid `repeat(auto-fill,minmax(300px,1fr))`: 4:5 image with "High protein" tag, category label, name, square icon-only save button, 4-column macro `<dl>` between hairlines, price + outline add button (filled dark when added).
6. Empty state: large light line + "Clear filters" outline button.
7. Floating sticky basket bar (dark, pale-yellow CTA).
8. Compact dark footer with logo + nutrition disclaimer.

---

## 3. Existing color palette (complete)

### Brand / semantic tokens — `packages/config/src/brand.css`
| Token | Value | Notes |
|---|---|---|
| `--color-brand-950` | `#102318` | dark green — primary text/dark surfaces |
| `--color-brand-900` | `#173323` | dark green surface |
| `--color-brand-700` → `--nuede-green` | `#096E21` | action green |
| `--color-brand-100` | `#e9f3e9` | pale green tint |
| `--color-brand-pale-yellow` → `--nuede-pale-yellow` | `#FDF2A3` | |
| `--color-brand-orange` → `--nuede-orange` | `#FF7B16` | |
| `--color-brand-gold` → `--nuede-gold` | `#FFBD59` | |
| `--color-canvas` | `#fafbf8` | page background (also `:root` background, `theme-color` meta in both `index.html`) |
| `--color-surface` | `#ffffff` | cards/controls |
| `--color-ink` | `#1c1f1d` | body text (also `:root` color) |
| `--color-muted` | `#667369` | secondary text |
| `--color-line` | `#e2e7e1` | borders |
| `--color-success` | `#16733e` | |
| `--color-warning` | `#956515` | |
| `--color-danger` | `#a33a2e` | |
| `--shadow-floating` | `rgb(16 35 24 / 0.14)` | = brand-950 @ 14% |

### Other hard-coded values
| Value | Where |
|---|---|
| `rgb(16 35 24 / 0.55)` (brand-950 @ 55%) | dialog backdrop — `apps/storefront/src/styles.css:48`, `apps/admin/src/styles.css:13` |
| `#096e21`, `#173323`, `#667369`, `#956515`, `#e2e7e1`, `#e9f3e9` | admin charts — `BreakdownCharts.jsx`, `SalesTrendChart.jsx` (duplicates of tokens) |
| `#096E21` | admin logo SVG filter — `AdminLogo.jsx` |

### Tailwind default palette colors already in use (storefront)
`white` (`#fff`), `transparent`, `current`, `red-50`, `red-200`, `amber-50`, `amber-200`, `emerald-50`, `emerald-700`, plus gradient stops in fixtures only (`storefrontFixtures.js`, dev data not rendered on public pages).

### Opacity variants already in use (storefront)
`white/40`, `white/70`, `white/80`, `muted/70`, `brand-950/80`, `brand-700/20`, `brand-700/30` (ring), `surface/75`, `surface/95`, `line/40`, `line/60`, `brand-100/45`, `brand-pale-yellow/55`. Admin additionally: `white/50`, `warning/40`, `danger/30`, `danger/50`, `canvas/95`, `brand-100/40`.

### Themes
There is **no dark mode** or alternate theme in either app. Nothing to preserve beyond the single light theme.

---

## 4. Mapping

### 4a. Design color roles → existing colors
Most of the design was drawn with this site's own palette already. Where it introduced new values, they map as follows.

| Design role | Design value | Existing color used | Notes |
|---|---|---|---|
| Page background | `#fafbf8` | `canvas` | exact match |
| Primary text / headings | `#102318` | `brand-950` | exact |
| Body text | `#1c1f1d` | `ink` | exact |
| Muted text | `#667369` | `muted` | exact |
| Hairline borders | `#e2e7e1` | `line` | exact |
| Eyebrow / link / accent | `#096E21` | `brand-700` | exact |
| Primary button bg / hover | `#102318` → `#096E21` | `brand-950` → `brand-700` | **changes current primary**, which is green → dark. Both existing colors. |
| Dark sections, announcement, footer | `#102318` | `brand-950` | exact |
| Photo block on dark | `#173323` | `brand-900` | exact |
| Accent on dark (eyebrows, counts, CTA) | `#FDF2A3` | `brand-pale-yellow` | exact |
| Card / input background | `#fff` | `surface` | exact |
| Image placeholder tint (green) | `#e9f3e9` | `brand-100` | exact |
| Nav link color | `#3d4a41` | `muted` (#667369) | **new value not adopted.** Muted on canvas = 4.79:1 (AA pass). Hover → `brand-700`. |
| Input / chip border | `#c9d2c8` | `line` default, `muted` on hover | **new value not adopted.** See contrast note C1. |
| Placeholder tints `#dfe8dd`, `#f3edd3`, `#f6efd6` | — | `brand-100` and existing `brand-pale-yellow/55` | new values not adopted |
| Placeholder captions `#4c5a50`, `#5b5536` | — | `muted` / `brand-950` | new values not adopted |
| Text on dark, 72–76% | `rgba(250,251,248,.72/.76)` | `white/80` or `white/70` (existing) | `white/70` on brand-950 = 8.6:1 |
| Text on dark, 55–66% | `rgba(250,251,248,.55/.66)` | `white/70` (existing) | stays ≥ AA |
| Divider on dark, 14% | `rgba(250,251,248,.14)` | **proposed new opacity variant `white/15`** | needs approval (opacity of existing white). Alternative without any new variant: `brand-900` solid line (very subtle). |
| Input border on dark, 32% | `rgba(250,251,248,.32)` | `white/40` (existing) | |
| Floating bar shadow | `rgba(16,35,24,.22)` | `shadow-floating` (brand-950 @ 14%) | |
| Selected "High protein" chip | `#FDF2A3` | `brand-pale-yellow` | brand-950 text on it = 14.4:1 |
| Error / warning / success | (not drawn) | `danger`, `warning`, `success` + existing `red-50`/`amber-50` tints | unchanged |

**No new hex, rgb or hsl values will be introduced.** The only new item proposed is the `white/15` opacity variant above (optional).

### 4b. Contrast checks (WCAG AA)
| Pair | Ratio | Result |
|---|---|---|
| muted on canvas | 4.79 | pass |
| muted on white | 4.97 | pass |
| muted on brand-100 | 4.37 | **fails** — I'll use `brand-950/80` there (as the countdown already does) |
| brand-700 on canvas | 6.19 | pass |
| white on brand-700 (primary hover) | 6.43 | pass |
| canvas/white on brand-950 | 15.85 | pass |
| pale-yellow on brand-950 | 14.43 | pass |
| brand-950 on pale-yellow | 14.43 | pass |
| white/70 on brand-950 | 8.62 | pass |
| white/50 on brand-950 | 5.08 | pass |
| warning on canvas | 4.87 | pass |
| danger on canvas | 6.31 | pass |
| white on orange `#FF7B16` | 2.59 | **fails** — I will not put white text on orange anywhere. The design's optional orange CTA swatch is not used. |
| brand-700 on brand-950 | 2.56 | **fails** — green text never goes on dark bands; pale-yellow is used there instead (as designed). |

**C1 — form control borders:** the existing `line` border (#e2e7e1) is 1.25:1 against white, below the 3:1 non-text contrast guideline. This is **pre-existing** (today's inputs already use it), and the design's `#c9d2c8` would also fail (~1.6:1). Proposal: keep `line` at rest and `muted` (4.97:1) on hover/focus, plus the existing 2px `brand-700` focus ring. If you'd rather fix it fully, I can use `muted` as the resting border for inputs/selects (passes) — tell me which.

### 4c. Typography
| Role | Current | New (from design) |
|---|---|---|
| Family | Poppins (self-hosted) everywhere | Poppins (no change) |
| Display headings (H1/H2, `font-display`) | weight 400 (default), `leading-tight`, `tracking-tight` on hero | **weight 300**, letter-spacing −0.03/−0.04em, line-height 1.0–1.1, fluid `clamp()` sizes: H1 hero `clamp(46px,7.2vw,108px)`, page H1 `clamp(44px,6vw,92px)`, section H2 `clamp(34px,4vw,56px)` |
| Eyebrows | 12px, bold 700, 0.2em, brand-700 | 11px, weight 500, **0.3em**, uppercase, brand-700 (pale-yellow on dark) |
| Nav links | 14px semibold | 12px, weight 400/500, 0.16em, uppercase |
| Buttons | 14–16px semibold | 11–12px, weight 500, 0.18em, uppercase |
| Card titles | 24px `font-display` | 20px, weight 400, −0.01em |
| Meta / labels | 12px bold uppercase 0.16em | 10–11px, weight 400–500, 0.16–0.22em uppercase, muted |
| Body | 14–16px, line-height 1.75 | 14–16px, line-height ~1.8–1.85, lead paragraphs weight 300 |

**Font loading:** the design depends on Poppins **Light (300)**, which the repo does not ship (only 400/500/600/700). `font-synthesis: none` is set, so `font-weight: 300` would silently render as 400. See decision **D1**. No external font requests will be added (a test forbids them), and no npm packages are needed.

### 4d. Spacing, radius, shadow and other tokens
New tokens will be declared in **`apps/storefront/src/styles.css`** in a storefront-local `@theme` block, so the admin app (which shares `brand.css`) is unaffected and the test-locked brand.css lines stay untouched.

| Token | Current | New (storefront only) |
|---|---|---|
| `--radius-control` | 0.625rem | **0** |
| `--radius-card` | 1.125rem | **0** |
| `--radius-dialog` | 1.5rem | **0** |
| `rounded-full` on chips, badges, count pill, dot indicators | full | chips/badges/count → square (class change); carousel dot indicators stay round (functional affordance) — or square if you prefer |
| `--shadow-floating` | brand-950 @14% | unchanged (dialogs, toasts) |
| Section padding (new utility/token) | `py-16 sm:py-20` | `--spacing-section: clamp(6rem, 12vw, 11rem)` (slightly tighter than the design's 240px max so long pages stay usable; see deviation list) |
| Page gutter | 16 / 24 / 32px | `clamp(1.5rem, 6vw, 6rem)` → applied in `Container` |
| Container max width | `max-w-7xl` (1280px) | **1248px content + gutters** (design) |
| Eyebrow tracking `--tracking-eyebrow` | 0.2em | 0.3em |
| Label tracking `--tracking-label` | 0.16em | 0.18em |
| Display tracking `--tracking-display` | — | −0.04em |
| Control height | 40–48px | 48px default, 58px large (hero/CTA) — still ≥ 44px targets |

### 4e. Design element → existing component/file

| Design element | Existing component / file | Treatment |
|---|---|---|
| Announcement bar (dark) | `features/launch-countdown/LaunchAnnouncement.jsx` + `launch-countdown.css` | Restyle to dark brand-950 bar with pale-yellow uppercase tracked text; keep its current copy, link, dismiss button and session-storage logic. Move it **above** the header in `StorefrontLayout` (order only). Note: it only renders off the home page today; unchanged. |
| Header (nav left / logo centre / actions right) | `components/layout/StorefrontHeader.jsx` | Restructure to 3-column grid. Keep `storefrontNavigation` (Home, Menu, Meal Plans, Saved) + About + FAQ links, NavLink active state with underline, basket button (aria-label, dialog), mobile menu dialog. Logo `<img>` className stays test-locked (128px). Square count badge in brand-950/pale-yellow. Header stays sticky. |
| Mobile nav (square hamburger) | same + `Dialog.jsx` | Square outlined icon button; dialog restyled (square, uppercase links). |
| Hero | `features/content/Hero.jsx` | Restyle: centred light H1, eyebrow, slide text and buttons (solid dark + outline); photo moves into a large full-width block below the text (`brand-900` bg when no photo). **Carousel kept** (prev/next, dots, pause, auto-rotate, aria-live) restyled as square controls. Copy unchanged. Background changes from dark band to canvas (H1 on canvas). |
| Promise row | features strip in `pages/HomePage.jsx` | Centred 3 columns, icon above, uppercase title, muted text. Keep current lucide icons and copy (test-locked literal). |
| Launch countdown band (not in design) | `LaunchCountdown.jsx` + `.css` | Restyle to the design language: square hairline unit boxes, light large numerals, uppercase labels. |
| Featured meals | `FeaturedMeals.jsx` + `ScrollCarousel.jsx` + `MenuProductCard.jsx` | Cards restyled (see Menu). **Kept as a horizontal carousel** with square prev/next (design shows a static 3-up grid — see D5). "View the full menu" becomes underlined uppercase link style (still the same `Button to=…`, ghost variant restyled as text-link). |
| About statement | About section in `HomePage.jsx` | Design is a light, centred, large statement. Current is a dark two-column band. Restyle to light centred editorial layout; keep both current paragraphs and the "About Nuede" button (styled as underlined link). |
| How it works | — | **No equivalent** (new content). See D4. |
| Meal plans dark band, plan list, "Notify me" email form | — | **No equivalent.** Meal plans are already live on `/meal-plans`; there is no email capture. Not built. See D4. |
| Testimonial (single large quote) | `Testimonials.jsx` (carousel of cards) | Restyle each `<figure>` as borderless, large light quote text, uppercase name, rating kept as text; carousel controls square. Keeps multi-card carousel behaviour. |
| FAQ with "+" indicator | FAQ section in `HomePage.jsx`, `FaqPage` in `SeoLandingPages.jsx` | Two-column layout, hairline `<details>`, larger summary text, add an `aria-hidden` "+" span that rotates 45° when open (CSS only, `group-open:`). Native disclosure behaviour unchanged. |
| Nutrition note (not in design) | `HomePage.jsx` | Restyle as quiet editorial block. |
| Feedback form (not in design) | `FeedbackForm.jsx` + `FormControls.jsx` | Square controls, uppercase labels, hairline layout; all validation/submission untouched. |
| Footer | `StorefrontFooter.jsx` | Restyle to design columns, uppercase column headings, hairline bottom bar. Background: see D3 (logo is a JPEG with a white background). Keep current links, contact icons, hours, service-area copy. The design's big CTA headline band is new content — see D4. |
| Menu page hero | `PageHeader` in `Surface.jsx` (used by Menu and 8 other pages) | Centred eyebrow + light display H1 + paragraph, no bottom border, large vertical padding. |
| Sticky filter bar | `features/menu/components/MenuControls.jsx` | Square uppercase chips (selected = brand-950 fill; "High protein" selected = pale-yellow), search with icon, between hairlines, sticky below the header. Keeps: visible search label (design hides it — I'll keep it visible or `sr-only`? see D6), categories, all 4 refine filters, result count (`aria-live`), Reset. |
| Sort select | — | **No sort functionality exists.** Not built. |
| Menu product card | `MenuProductCard.jsx`, `ProductImage.jsx`, `Badge`, `FavoriteButton.jsx` | Borderless card, image aspect 4:5, category uppercase, name 20px, description kept, status badge square, save button square, nutrition between hairlines, price + button row. Keeps every current element and label. See D7 for macro grid and icon-only save button. |
| "High protein" image tag | — | Product has `isHighProtein`; adding a visual tag on the image would be **new UI** (not new data). See D4. |
| Empty state "No meals match" | `EmptyState` in `FeedbackStates.jsx` | Borderless, centred, light large title, square outline action. Applies to all Empty/Error/Loading states. |
| Floating basket bar | — | **No equivalent** (cart lives in the header dialog). Not built. |
| Menu page compact footer | — | The site uses one footer for all pages; not split. |

### 4f. Parts of the current site the design doesn't cover (restyled for consistency)
All use the shared primitives, so most change comes from tokens + `Button`, `Card`, `Badge`, `PageHeader`, `SectionHeading`, `FormControls`, `Dialog`, `Toast`, `FeedbackStates`:
- **Product page** `/menu/:slug` and **ProductDetailDialog** (options, add-ons, nutrition) — square controls, uppercase labels, hairline sections.
- **Cart dialog** — square, hairline line items, uppercase totals labels, dark primary CTA.
- **Meal plans** `/meal-plans` (quiz, recommendation, plan cards, allergy fields/guidance, dietitian note) and **meal plan detail** (schedule, sticky price panel, start date, unresolved-slot alert) — square cards with hairlines, light display headings. Allergy warnings keep danger colour + icon + text.
- **Checkout** (delivery details, meal-plan section, payment methods, review), **Paystack ready**, **WhatsApp order created**, **Payment result** — square cards/inputs, consistent labels.
- **Saved** page, **SEO landing pages** (High-protein, Delivery Abuja, About, FAQ, Contact), **404**, **error page**.
- **Toasts** — square, dark (already dark).
- **Skip link** — square.

---

## 5. Decisions I need from you

**D1 — Poppins Light (300).** The design's look relies on weight 300 display type, which isn't in the repo.
- (a) Recommended: add self-hosted `Poppins-Light.ttf` (same OFL-licensed Google Fonts family already in `packages/config/src/fonts/`, covered by the existing `OFL.txt`) and a `font-weight: 300` `@font-face`. Not an npm package; no external request. I'd need your OK to download that one file (~160 KB, from the official `google/fonts` GitHub repo), or you can drop it into `packages/config/src/fonts/` yourself.
- (b) Use weight 400 wherever the design uses 300 (heavier, less airy look; zero new assets).

**D2 — Admin app scope.** The design is storefront-only. I recommend **leaving admin visually unchanged** (tokens scoped to the storefront). Say if you want admin restyled too.

**D3 — Footer background.** The design has a dark footer, but the official logo file is a JPEG of green artwork on a **white** background, so on dark green it shows a white rectangle (the design used separate light-on-dark logo assets that don't exist in this repo).
- (a) Recommended: dark footer with the logo on a small square canvas-coloured plate.
- (b) Keep the footer light (canvas) with the new column/typography styling.
- (c) You supply a light/transparent logo variant (the `alt`/`className` test strings would still be kept).

**D4 — New content in the design with no current equivalent** (not built unless you say so; all would need copy approval):
1. Header "Order now" button (would link to `/menu`, new label).
2. "How it works" 3-step section with kitchen photo.
3. Home meal-plans dark band listing the 5 plans (+ "Coming soon", which is out of date — plans are live) and the email "Notify me" form (no backend for it — definitely not built).
4. Footer CTA band "Good food. Clear choices. Delivered." + "Order now".
5. "High protein" tag on product images (data exists: `isHighProtein`).
6. Menu Sort select (no sorting logic exists — not built).
7. Floating basket summary bar on the menu (not built).
8. Photo placeholders captioned "Photograph" (the site uses real catalog images with an "Image unavailable" fallback — kept).

**D5 — Featured meals layout.** Design: static 3-up grid. Current: carousel of up to 8 with prev/next. Recommended: keep the carousel (behaviour), styled per design. Alternative: show a 3-up grid on desktop — that hides meals 4–8, a behaviour change, so I won't do it without your say-so.

**D6 — Menu search label.** The design visually hides the "Search the menu" label (icon + placeholder only). Recommended: keep it visible as a small uppercase label (better accessibility). Alternative: `sr-only` (still accessible to screen readers).

**D7 — Menu card details.**
- Nutrition: design shows a 4-column Kcal/Protein/Carbs/Fat grid; current shows a wrapping text line ("1,090 kcal · 51g protein …") plus "Partial nutrition information" warning. Recommended: keep the current text line restyled (no markup/format change). Alternative: 4-column grid (render-only restructuring, same values).
- Save button: design is icon-only; current shows text "Save"/"Saved". Recommended: keep the text (copy rule), square button.
- Card description, status badge, "Choose from N options", status message are not in the design — kept.

**D8 — Primary button colour.** Design primary = dark `brand-950` (hover `brand-700`); current primary = green `brand-700` (hover `brand-900`). Recommended: follow the design (both are existing colours; contrast passes).

**D9 — Divider on dark:** approve the `white/15` opacity variant, or use solid `brand-900` (no new variant).

**D10 — Form borders (C1):** keep `line` at rest (as today), or switch inputs to `muted` borders to meet 3:1.

---

## 6. Wording differences (kept as current — flagged only)
| Location | Current (kept) | Design |
|---|---|---|
| Hero H1 | "Prepared meals in Abuja, made for real life." | "Same favourites. Smarter choices." |
| Hero lead / CTAs | slide text, "View menu" / "Meal plans", "Find my plan" / "View menu" | "Chef-prepared meals…", "Explore the menu" / "Meal plans" |
| Promise row | Prepared meals / Make it yours / Goal-based meal plans | Prepared fresh / Nutrition, upfront / Make it yours |
| About | two paragraphs, H2 "Food for the way you live.", button "About Nuede" | one long statement, link "Our story" |
| Testimonials heading | "From the people at our table." (H2) + eyebrow "Customer stories" | eyebrow "From the people at our table" |
| FAQ | 4 items incl. meal plans/allergies | different 4 items |
| Menu H1 | "Prepared meals, made for real life." | "Prepared fresh, every day." |
| Menu filters | All meals + categories; Meals with options / Available only / High protein / Complete nutrition | All meals / Main meals / Sides; "High protein · 40g+" |
| Card button | "Customize" / "Choose meal" / "View details" | "Add to basket" |
| Announcement | "Our official launch: … View the countdown." | "Prepared meals, delivered across Abuja · Meal plans arriving soon" |
| Footer | current blurb, "Explore" + "Get in touch" columns, "© year Nuede · Abuja" | 4 columns, extra links, disclaimer in bottom bar |
| Header nav | Home, Menu, Meal Plans, Saved, About, FAQ | Menu, Meal Plans, About, FAQ (+ Saved on the right) |

SEO elements (titles, meta, structured data, heading levels, alt text) are untouched. Heading **levels** stay as they are even where the design uses different levels.

---

## 7. Implementation order (Phase 2, after approval)
One commit per step, all on the current branch:
1. **Tokens** — storefront `@theme` overrides (radii → 0, tracking, spacing, container width, display weight); optional Poppins 300 `@font-face` (D1). brand.css test-locked lines unchanged.
2. **Global/base** — body type rhythm, heading defaults, link styles, focus ring kept, `Button` variants/sizes (uppercase, tracked, square; `inverse` string unchanged), `IconButton`, `FormControls`, `Badge`, `Card`.
3. **Layout shell** — announcement bar, header (desktop + mobile dialog), footer, `Container`.
4. **Shared components** — `PageHeader`, `SectionHeading`, `FeedbackStates`, `Dialog`, `Toast`, `ScrollCarousel`, `ProductImage`, `FavoriteButton`, `MenuProductCard`, `MenuSkeleton`, `MenuControls`.
5. **Pages** — Home → Menu → Product/detail dialog → Cart → Meal plans → Meal plan detail → Checkout & payment states → Saved → SEO landing pages → 404/error.

All states styled: hover, `focus-visible` (2px brand-700 ring kept; on dark bands pale-yellow ring for visibility — existing colour), active, disabled (opacity + native `disabled`), loading/busy, error, empty, success.

## 8. Baseline before any change (recorded 2026-11-30)
- `npm run lint`: **passes**.
- `npm test`: **157 pass / 23 fail before any redesign change.** All 23 fail at import time with `ERR_MODULE_NOT_FOUND` for `@nuede/validation/*`: `node_modules/@nuede/validation` is an **empty folder** rather than a link to `packages/validation` (the other workspace links are folders too — likely the repo was copied/synced via OneDrive, which drops npm's workspace symlinks). This is an environment problem, not a code problem. Running `npm install` at the root should re-link the workspaces; I'll do that before Phase 2 with your OK so the full suite can be used as the regression gate.

## 9. Verification plan (Phase 3)
`npm run lint`, `npm test`, `npm run build` (both apps), `npm run test:seo`; diff review for logic changes; scan of the diff for any color literal; dev server check of every route at 375 / 768 / 1280 / 1440 widths.
