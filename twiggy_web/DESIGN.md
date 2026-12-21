---
name: "Twiggy Genie"
description: "Warm luxury culinary editorial design system for an Indian food ordering platform with a conversational food concierge."
---

## Overview

Twiggy Genie pairs the tactile warmth of an editorial culinary publication with the crisp, calm precision of Linear. The interface is sunlit, spacious, and unhurried—designed for discerning diners in Indian metros who want effortless, allergy-safe meal discovery and ordering without visual noise.

- **Brand Personality:** Warm, editorial, trustworthy, and quietly intelligent.
- **Target Audience:** Urban diners ordering daily meals, comforting classics, or group lunches who value dietary certainty (Veg, Jain, allergen-free) and fast clarity.
- **Design Style:** Sunlit Minimalism & Editorial Precision — warm alabaster canvas, pure porcelain cards with hairline borders and soft diffused shadows, serif editorial headings paired with crisp geometric UI sans and tabular monospace for prices and tool traces.
- **Negative Constraints (Do's and Don'ts):**
  - **Do NOT** use dark mode, purple/neon AI gradients, glowing blobs, or cluttered discount banners.
  - **Do NOT** use generic SaaS blues or saturated gradients; keep every surface grounded in warm alabaster, oat, and porcelain.
  - **Do** keep dietary safety signals (Cardamom Green) and allergen warnings (Chili Red) strictly semantic—never decorative.

## Colors

The palette is anchored in Warm Alabaster (`#FAF7F2`) and Soft Oat (`#F3EDE3`) surfaces, contrasted against Deep Espresso (`#1A1614`) typography and Tandoor Terracotta (`#D94E1F`) primary actions. Semantic accents—Cardamom Green (`#157A4B`), Saffron Gold (`#C88A1E`), and Chili Red (`#C92A2A`)—communicate dietary verification, ratings, and allergen alerts at a glance.

- **Surface & Canvas:** Warm Alabaster (`#FAF7F2`) forms the sunlit workspace ground; Pure Porcelain (`#FFFFFF`) elevates cards, chat responses, and the receipt sidebar; Soft Oat (`#F3EDE3`) anchors the left navigation rail and user message bubbles.
- **Tandoor Terracotta (`#D94E1F` / hover `#B83D14`):** Reserved exclusively for primary CTAs, active navigation pills, and live preparation indicators.
- **Dietary & Safety Semantics:** Cardamom Green (`#157A4B` on `#EAF5EF`) marks Veg, Jain, and Peanut-Free verification; Saffron Gold (`#C88A1E` on `#FDF6E7`) highlights ratings and confirmation IDs; Chili Red (`#C92A2A`) flags non-veg items and allergen warnings.

```yaml
colors:
  surface: "#FAF7F2"
  surface-elevated: "#FFFFFF"
  surface-oat: "#F3EDE3"
  surface-tint: "#FFEDE8"
  border-subtle: "#EAE3D9"
  border-strong: "#D8CFC2"
  on-surface: "#1A1614"
  on-surface-muted: "#6B625B"
  primary: "#D94E1F"
  primary-hover: "#B83D14"
  on-primary: "#121212"
  success: "#157A4B"
  on-success: "#FFFFFF"
  success-container: "#EAF5EF"
  on-success-container: "#0E5835"
  warning: "#C88A1E"
  on-warning: "#1A1614"
  warning-container: "#FDF6E7"
  on-warning-container: "#7A520B"
  error: "#C92A2A"
  on-error: "#FFFFFF"
  error-container: "#FDECEC"
  on-error-container: "#8B1A1A"
```

## Typography

A three-voice editorial hierarchy: **Fraunces** (semibold serif) brings culinary warmth to the brand wordmark and key headlines; **Plus Jakarta Sans** delivers effortless legibility across conversation threads, menus, and controls; **JetBrains Mono** (11–12px, tabular figures) renders INR prices (`₹`), delivery ETAs, confirmation IDs, and subtle tool-trace pills.

```yaml
typography:
  display-lg:
    fontFamily: "Fraunces"
    fontSize: 36px
    fontWeight: 600
    lineHeight: 42px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Fraunces"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.3px
  headline-lg:
    fontFamily: "Fraunces"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 30px
    letterSpacing: -0.3px
  headline-md:
    fontFamily: "Fraunces"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: -0.2px
  title-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: -0.1px
  title-md:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 23px
    letterSpacing: 0px
  body-md:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 21px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0px
  label-md:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0.2px
  mono-md:
    fontFamily: "JetBrains Mono"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "JetBrains Mono"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0px
```

## Layout & Spacing

The desktop workspace uses a structured **3-column application shell** (`1440×900`):
- **Left Rail (`240px` fixed):** Soft Oat (`#F3EDE3`) background with `1px` right border (`#EAE3D9`), housing brand identity, primary navigation, recent concierge sessions, and the user's dietary shield profile.
- **Center Canvas (`fluid`):** Warm Alabaster (`#FAF7F2`) background with generous horizontal breathing room (`max-w-3xl` centered conversation column), a top context chip strip, chronological concierge thread, and a floating composer dock at the bottom.
- **Right Sidebar (`340px` fixed):** Pure Porcelain (`#FFFFFF`) receipt card with `1px` left border (`#EAE3D9`), pinned cart summary, live ETA, itemized INR breakdown, and checkout actions.

Spacing follows a strict **4px / 8px** base grid with generous internal card padding (`16px–24px`) and clear vertical rhythm (`16px–24px` between conversation turns).

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 32px
  page-margin: 24px
```

## Elevation & Depth

Hierarchy relies on **tonal surface stepping** and **hairline 1px borders** (`#EAE3D9`) rather than heavy drop shadows. Elevated Porcelain (`#FFFFFF`) cards on the Warm Alabaster (`#FAF7F2`) canvas use a soft, warm diffused shadow (`0 4px 20px -4px rgba(26, 22, 20, 0.06), 0 1px 3px rgba(26, 22, 20, 0.04)`) to feel like crisp paper resting on linen. Interactive hover states shift surface tint or deepen border contrast without lifting abruptly.

## Shapes

Corners are soft, tactile, and consistent:
- **Cards & Elevated Panels:** `16px` (`rounded-lg`)
- **Inputs & Stepper Controls:** `12px` (`rounded-md`)
- **Inner Containers & Traces:** `8px` (`rounded-DEFAULT`)
- **Badges, Chips & Composer Pill:** Full pill `9999px` (`rounded-full`)

```yaml
rounded:
  sm: 6px
  DEFAULT: 8px
  md: 12px
  lg: 16px
  xl: 20px
  full: 9999px
```

## Motion & Micro-interaction

Motion is calm, crisp, and purposeful. Button hovers and chip selections transition color and opacity in `120ms`. Collapsible tool-trace pills and card entrances decelerate smoothly in `220ms`. The live order preparation indicator uses a subtle, low-amplitude pulse on its terracotta dot—nothing else loops or animates for decoration.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 220ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone of Voice:** Warm, attentive, concise—like a knowledgeable maitre d' who respects your time. Never robotic, never overly chatty or hype-driven.
- **Capitalisation:** Sentence case for conversation copy, chips, and helper labels; Title Case for brand marks, navigation destinations, and dish names.
- **Terminology:** Always use "Genie Concierge" (never "AI Bot"), "Safety Shield" for dietary filters, and `₹` with tabular numerals for all Indian Rupee amounts (no decimals for whole-rupee dish prices).
- **Action Labels:** Clear verb-first phrases (`Yes, Place Order`, `Review & Confirm`, `Invite Friends (Group Order)`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Chip** → `@components/chip.html` — `chip-action`, `chip-input`, `chip-with-icon`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
