# Nuede visual foundation

## 2026 storefront redesign (supersedes the storefront shape and type notes below)

The storefront follows the editorial redesign recorded in `REDESIGN_PLAN.md`, and the admin console now shares the same language. Colors are unchanged; only shape, type and motion moved. Shared tokens, the `eyebrow` / `label-caps` / `press` utilities and the dialog, toast and disclosure motion live in `packages/config/src/editorial.css`, imported by both apps after `brand.css`. Storefront-only rhythm (gutters, section spacing, photo zoom, hero entrance) stays in `apps/storefront/src/styles.css`; the admin keeps its denser operational spacing.

- Square geometry: `--radius-control`, `--radius-card`, `--radius-dialog` and the Tailwind radius scale are `0` in the storefront.
- Type: Fraunces (self-hosted variable font, weights 100–900) everywhere in both apps, replacing Poppins at the client's request; Light (300) for `font-display` headings with slightly tightened tracking; display sizes `text-display-xl/lg/md/sm`; `eyebrow` and `label-caps` utilities for uppercase tracked labels; buttons are 11–12px uppercase.
- Rhythm: `max-w-site` container with `px-gutter` (`clamp(1.5rem, 6vw, 6rem)`), `py-section` / `py-section-sm` vertical spacing, hairline `line` rules instead of boxed cards where possible.
- Buttons: primary is `brand-950` with a `brand-700` hover; secondary is an outline that fills dark on hover; a `link` variant renders underlined uppercase text links.
- Dark bands (`brand-950`) use pale-yellow labels and add the `on-dark` class so focus rings switch to pale yellow; `white/15` is the divider opacity on dark.
- Header: navigation left, centred logo, outlined basket right; the inline navigation appears from 1280px, the menu dialog below that.

## Cycle 17 content completion

The homepage now has a dark promotional hero with controllable slides, live featured cards, a brand section, published testimonial carousel, native FAQ disclosures, a visible nutrition note, private feedback form and configurable contact/footer links. Live catalog images use the existing image component; a deliberate typographic hero remains usable when photography is missing. Historical fixture references below describe earlier cycles, not the current homepage.

The testimonial and feedback admin screens use responsive cards, existing labeled controls and native dialogs. Publication is a textual state and a separate confirmed action; conversion is an editable unpublished draft. Focus restoration includes nested conversion. Carousels support keyboard and native touch scrolling, ratings include numbers, reduced-motion preferences are honored, and multiple storefront feedback states use unique heading IDs. Focused browser checks cover five viewport widths, including mobile admin editing. See [Cycle 17 evidence](CYCLE17.md).

## Purpose

Cycle 1 establishes a small reusable visual and interaction language for two independent applications. This document prevents later feature cycles from inventing new colors, spacing, controls, modal behavior, or responsive conventions.

It is not a standalone component library and does not claim full WCAG compliance.

## Brand tokens

The canonical CSS values live in `packages/config/src/brand.css` and are consumed through `@nuede/config/brand.css`.

- `brand-950` and `brand-900`: primary dark green text/surfaces.
- `brand-700`: primary action and selected state.
- `brand-100`: subtle selected and supporting surface.
- `canvas` and `surface`: warm page and white component surfaces.
- `ink`, `muted`, and `line`: text hierarchy and restrained borders.
- `success`, `warning`, and `danger`: status meaning. Always pair status color with text or an icon.

Do not add a large decorative palette. New colors require a real semantic need.

## Typography

- Editorial storefront display: Georgia/Cambria serif stack.
- Interface, forms, tables, and admin: system sans-serif stack.
- Storefront heroes may use fluid display sizing; operational controls must retain predictable readable sizing.
- Eyebrows use small uppercase green text with restrained letter spacing.
- Body copy uses generous line height and a readable maximum width.

No unapproved font file or external font request is allowed.

## Layout and spacing

- Use Tailwind's four-pixel spacing rhythm.
- Mobile page gutters begin at 16px, grow to 24px on tablet, and 32px or more on large layouts.
- Storefront content is bounded near 1280px with narrower editorial copy.
- Admin content is bounded near 1600px and prioritizes operational canvas width.
- Separate major regions primarily through whitespace and thin borders, not nested shadows.

## Components

- Controls use a restrained 8–10px radius and minimum 44px height for primary interactive targets.
- Cards/panels use 16–20px radii, a one-pixel border, and normally no shadow.
- Shadows are reserved for floating dialogs and notifications.
- Primary buttons use action green; secondary buttons use a border; ghost buttons support lower-priority actions; destructive styling is rare.
- Disabled controls must remain legible, expose the native disabled state, and not rely on visual styling alone.

## Navigation and responsive behavior

- Desktop storefront navigation is inline; mobile navigation is a labelled modal menu.
- Admin uses a persistent sidebar at laptop widths and a modal menu below that threshold.
- Storefront cards collapse from three columns to two and then one.
- Meal plans use a single-column quiz and recommendation, then plan cards (three, two, one columns); a plan page puts its day-by-day menu beside a sticky order panel on large screens and stacks it on narrow screens. Allergy warnings use the existing danger colours with text and an icon, never colour alone.
- Checkout stacks the summary below the form before adopting a side panel on laptop layouts.
- Admin tables use a labelled horizontal scroll region and retain a practical minimum width rather than compressing columns into illegibility.

## Accessibility and interaction

- Both applications provide a skip link and semantic landmarks.
- Every page has one primary heading.
- Form labels stay visible and error/helper text is associated with its field.
- Focus-visible rings use the brand action color with an offset.
- Active navigation uses text/shape as well as color and exposes `aria-current` through React Router.
- Dialogs use native `dialog`, an accessible title, Escape handling, initial focus, focus containment, and opener focus restoration.
- Toasts use polite live regions; errors may use alert semantics.
- Animations are limited to simple transitions and busy indicators. Reduced-motion preferences suppress non-essential movement.

## Assets and fixtures

No approved production logo, font, or food-photo asset existed at Cycle 1 implementation time. The text wordmark and gradient image fields are temporary layout devices.

Fixture names, prices, orders, metrics, delivery areas, testimonials, feedback, payment states, and meal-plan slots are not production data or business rules. They must be replaced by the responsible future cycle.
