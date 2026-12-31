---
version: alpha
name: corp-kb Swiss Monochrome
description: >
  Swiss typographic monochrome design system for corp-kb-ui: high-contrast
  black-and-white hierarchy, zero-friction quick capture, dense scalable list
  for 500+ notes, and Obsidian-class local and global knowledge graphs.
  Built for pure static PWA delivery under strict CSP with system fonts only.
---

# corp-kb-ui Design System

## Overview

**Swiss Typographic Precision meets Effortless Capture and Networked Thought.**

`corp-kb-ui` is a pure static, offline-capable PWA shell for a personal Markdown knowledge base. Its visual language combines three deliberate disciplines:

1. **Swiss Monochrome Structure:** High-contrast black-and-white surfaces (`#ffffff` / `#fafafa` / `#0a0a0a` in light mode; `#0a0a0a` / `#111111` / `#f5f5f5` in dark mode), `1px` hairline dividers, `2px` architectural corners, and zero decorative shadows or gradients.
2. **Keep-Simple Capture:** Adding a raw note to `inbox/` takes one tap or one line of input — no mandatory folders, tags, or metadata dialogs at capture time.
3. **Obsidian-Class Graph & Navigation:** Designed to stay fast and scannable at 500+ notes via a collapsible topic/tag sidebar, a dense sortable index list (with optional card grid), and one-tap access to both a global knowledge graph and a note-level local graph with outgoing links and backlinks.

Everything is authored in vanilla CSS using system font stacks only — zero build tools, zero external CDNs, zero `@import`, and zero `url(...)` rules.

## Colors

Hierarchy is established through monochrome ink contrast, surface tone shifts, and strict black/white inversion for active states. Chromatic color is deliberately withheld from chrome and navigation so that the single **Signal Vermilion** accent immediately flags items awaiting AI processing (`pending_ai` / `inbox/`) and destructive states.

- **Primary (`#0A0A0A`):** Pure ink for primary text, active navigation backgrounds (light mode), primary CTAs, and active graph edges.
- **Secondary (`#525252`):** Secondary body copy, excerpts, and inactive navigation labels.
- **Signal (`#C93018` light / `#FF6B4A` dark):** Reserved exclusively for the `Входящие · AI` queue dot, pending-note indicator, and destructive error states. Never used as a generic brand accent.
- **Neutral Surfaces:** Pure white (`#FFFFFF`) for the reading/list canvas and subtle off-white (`#FAFAFA`) for the navigation rail and inspector in light mode; deep obsidian (`#0A0A0A`) and near-black (`#111111`) in dark mode.

```yaml
colors:
  primary: "#0A0A0A"
  on-primary: "#FFFFFF"
  secondary: "#525252"
  light:
    surface: "#FFFFFF"
    surface-rail: "#FAFAFA"
    surface-hover: "#F2F2F2"
    border: "#E5E5E5"
    border-strong: "#171717"
    ink: "#0A0A0A"
    ink-secondary: "#525252"
    ink-muted: "#6E6E6E"
    inverse-bg: "#0A0A0A"
    inverse-fg: "#FFFFFF"
    signal: "#C93018"
    signal-surface: "#FDF2F0"
  dark:
    surface: "#0A0A0A"
    surface-rail: "#111111"
    surface-hover: "#1A1A1A"
    border: "#242424"
    border-strong: "#F5F5F5"
    ink: "#F5F5F5"
    ink-secondary: "#A3A3A3"
    ink-muted: "#8A8A8A"
    inverse-bg: "#F5F5F5"
    inverse-fg: "#0A0A0A"
    signal: "#FF6B4A"
    signal-surface: "#261310"
```

## Typography

All text uses CSP-safe system stacks (`Helvetica Neue` / `system-ui` for UI and prose; `ui-monospace` for counts, dates, file paths, and inline code). Uppercase kickers and column headers use wide tracking (`0.1em`–`0.16em`), while note titles use tight negative tracking (`-0.02em`) for Swiss editorial authority. Numeric counters and dates always enable `font-variant-numeric: tabular-nums`.

```yaml
typography:
  brand-mark:
    fontFamily: "Helvetica Neue, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: 0.16em
  headline-lg:
    fontFamily: "Helvetica Neue, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
    fontSize: 22px
    fontWeight: 600
    lineHeight: 1.22
    letterSpacing: -0.025em
  headline-md:
    fontFamily: "Helvetica Neue, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: -0.01em
  body-lg:
    fontFamily: "Helvetica Neue, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.65
  body-md:
    fontFamily: "Helvetica Neue, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
    fontSize: 13.5px
    fontWeight: 400
    lineHeight: 1.45
  body-sm:
    fontFamily: "Helvetica Neue, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.45
  label-caps:
    fontFamily: "Helvetica Neue, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
    fontSize: 10.5px
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: 0.1em
  button-caps:
    fontFamily: "Helvetica Neue, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
    fontSize: 11px
    fontWeight: 600
    lineHeight: 1
    letterSpacing: 0.08em
  mono-meta:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: 11px
    fontWeight: 400
    lineHeight: 1.3
    letterSpacing: 0.02em
```

## Layout

The layout is structured on a **4px base rhythm** and adapts cleanly between desktop and mobile without duplicating navigation walls:

- **Desktop (`>= 768px`):** Two-column shell — a fixed `224px` left Swiss navigation rail (brand, search, `+ Новая заметка`, core views, collapsible `Темы` and `Теги` trees, sync footer) paired with a fluid main workspace.
  - **Index Workspace:** Context bar (active scope, count, sort, `Список / Карточки / Граф` switcher), single-line inline `inbox/` capture bar, and the scrollable view. Default view is the dense 4-column index (`Заметка / Тема / Связи / Дата`) built to scan 500+ notes effortlessly.
  - **Note Reader:** Two-column split — `56ch`–`64ch` prose measure on the left and a `224px` right inspector holding the local radial graph, outgoing links (`→`), and backlinks (`←`).
- **Mobile (`< 768px`):** Single-column focus with thumb-zone ergonomics.
  - Top bar: menu button (`☰`, opens slide-over sidebar drawer), inline search input, and one-tap Graph toggle.
  - Bottom dock: fixed `inbox/` quick-capture bar + `+` button in the thumb zone, padded with `env(safe-area-inset-bottom)`.
  - Reader: switches between `Текст` and `Связи (N)` via a segmented toggle in the top reader bar, with back-navigation history across `[[wikilink]]` hops.
  - All primary touch targets maintain `min-height: 44px` and `min-width: 44px`.

```yaml
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  xxl: 32px
  touch-min: 44px
  sidebar-width: 224px
  inspector-width: 224px
  topbar-height: 48px
  measure-max: 680px
```

## Elevation & Depth

**Strictly Flat & Shadowless.** Elevation is communicated exclusively through `1px solid` structural hairlines (`colors.light.border` / `colors.dark.border`) and subtle tonal separation between the primary reading surface (`surface`) and auxiliary panels (`surface-rail`).

- **Never use drop shadows** on cards, sidebars, toolbars, or inputs.
- **Overlays only:** Modal dialogs (`#capture-dialog`, `#delete-dialog`) and the mobile slide-over drawer separate from the page via a translucent scrim (`rgba(10, 10, 10, 0.36)` light / `rgba(0, 0, 0, 0.65)` dark) and a `1px solid` high-contrast border (`border-strong`).
- **Graph canvas:** Uses a subtle `20px` CSS `radial-gradient` dot matrix (pure CSS, no `url()`) to anchor spatial orientation.

## Shapes

**Architectural Sharpness (`2px` radius).** Interactive controls, inputs, cards, modals, and buttons share a crisp `2px` radius to reinforce the Swiss typographic grid. Only circular status dots (`pending_ai` indicator, tree leaf markers) and graph nodes use `9999px`.

```yaml
rounded:
  none: 0px
  sm: 2px
  md: 4px
  full: 9999px
```

## Motion & Micro-interaction

Motion is crisp, immediate, and utilitarian. Interactive state changes complete within `120ms`, and drawers/sheets glide in with a swift deceleration curve. Nothing bounces, pulses, or loops. All transitions respect `@media (prefers-reduced-motion: reduce)` by collapsing to `0ms`.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.22, 1, 0.36, 1)
  surface-exit:
    duration: 140ms
    delay: 0ms
    timingFunction: cubic-bezier(0.4, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone of voice:** Calm, direct, and utilitarian (Russian UI copy; technical paths, filenames, and identifiers stay in original Latin form such as `inbox/`, `graph.json`, `ingest.yml`). Avoid exclamation marks, promotional copy, and conversational filler.
- **Capitalization:** Uppercase with wide tracking (`0.08em`–`0.12em`) is reserved for section kickers, column headers, and primary action buttons (`НОВАЯ ЗАМЕТКА`, `ТЕМЫ`, `ТЕГИ`, `ЗАМЕТКА / ТЕМА / СВЯЗИ / ДАТА`). Note titles, navigation items, and body copy use sentence case.
- **Terminology:** Use «Заметки» (notes), «Входящие · AI» (pending inbox items), «Темы» (topics), «Теги» (tags), «Граф связей» (global graph), «Локальный граф» (local graph), «Исходящие» (outgoing links), and «Бэклинки» (incoming links).
- **Button and action labels:** Action verbs naming the exact result («Сохранить», «В inbox/», «Разбор AI», «Сбросить», «Открыть»), never vague labels like «ОК» or «Отправить».
- **Empty, loading, and error states:** Empty filtered lists state «Ничего не найдено» with a one-click «Сбросить» action. Error banners explain what failed (network, PAT scope, SHA conflict) and offer the single direct recovery step.
- **Numbers and dates:** Tabular monospace numerals (`DD.MM` in compact lists, `YYYY-MM-DD` in note metadata), link counts prefixed with `⇄ N`, and directional indicators `→` / `←` for outgoing and incoming links.

## Components

All components map directly onto existing `corp-kb-ui` DOM IDs (`#search-input`, `#new-note-button`, `#notes-list`, `#detail-view`, `#note-graph`, `#note-outgoing-list`, `#note-incoming-list`, `#capture-dialog`, `#delete-dialog`) and are constructed via safe DOM APIs (`createElement` / `textContent`, never `innerHTML`).

- **Primary CTA (`button-primary`):** Inverted solid fill (`#0A0A0A` with `#FFFFFF` text in light mode; `#F5F5F5` with `#0A0A0A` text in dark mode), uppercase tracked label, `2px` radius. Used for `+ Новая заметка` and primary dialog confirm actions.
- **Secondary Button (`button-secondary`):** Transparent background, `1px` border, primary ink text; inverts on hover. Used for `В inbox/`, `Сбросить`, and secondary controls.
- **Sidebar Navigation Item (`nav-item` / `nav-item-active`):** Full-width row with leading `15px` stroke icon, label, and right-aligned monospace count. Active item inverts cleanly to `inverse-bg` / `inverse-fg`.
- **Index Row (`index-row`):** Full-width flat row separated by `1px` bottom border; shows optional `6px` signal dot for `pending_ai`, bold title, single-line muted excerpt, topic, `⇄ N` link count, and tabular date.
- **Swiss Note Card (`note-card`):** Optional 2-column grid alternative to the index list — `1px` border, `2px` radius, uppercase topic + date header, title, 3-line clamped excerpt, and bottom hairline with tags and link count. Pending notes receive a `2px` left signal border.
- **Search & Capture Inputs (`input-field`):** `1px` border transitioning to `border-strong` on focus, zero outer glow rings, explicit clear (`✕`) control.
- **Graph Nodes & Edges:** Monochrome strokes and fills (`surface` fill with `ink` ring; selected node inverts to `inverse-bg` with a dashed outer halo; unrelated nodes dim to `0.22` opacity). `pending_ai` nodes use a `signal` stroke. Selecting a node opens a bottom inspection bar with title, outgoing/backlink counts, and an «Открыть» button.

```yaml
components:
  button-primary:
    backgroundColor: "{colors.light.inverse-bg}"
    textColor: "{colors.light.inverse-fg}"
    typography: "{typography.button-caps}"
    rounded: "{rounded.sm}"
    padding: 12px
    height: 44px
  button-primary-dark:
    backgroundColor: "{colors.dark.inverse-bg}"
    textColor: "{colors.dark.inverse-fg}"
    typography: "{typography.button-caps}"
    rounded: "{rounded.sm}"
    padding: 12px
    height: 44px
  button-secondary:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.sm}"
    padding: 10px
    height: 44px
  nav-item:
    backgroundColor: "{colors.light.surface-rail}"
    textColor: "{colors.light.ink-secondary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    padding: 10px
  nav-item-hover:
    backgroundColor: "{colors.light.surface-hover}"
    textColor: "{colors.light.ink}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    padding: 10px
  nav-item-active:
    backgroundColor: "{colors.light.inverse-bg}"
    textColor: "{colors.light.inverse-fg}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    padding: 10px
  nav-item-dark:
    backgroundColor: "{colors.dark.surface-rail}"
    textColor: "{colors.dark.ink-secondary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    padding: 10px
  nav-item-dark-hover:
    backgroundColor: "{colors.dark.surface-hover}"
    textColor: "{colors.dark.ink}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    padding: 10px
  index-row:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    typography: "{typography.body-md}"
    padding: 12px
  index-row-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.ink}"
    typography: "{typography.body-md}"
    padding: 12px
  meta-caption:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink-muted}"
    typography: "{typography.mono-meta}"
  meta-caption-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.ink-muted}"
    typography: "{typography.mono-meta}"
  hairline:
    backgroundColor: "{colors.light.border}"
    height: 1px
  hairline-strong:
    backgroundColor: "{colors.light.border-strong}"
    height: 1px
  hairline-dark:
    backgroundColor: "{colors.dark.border}"
    height: 1px
  hairline-dark-strong:
    backgroundColor: "{colors.dark.border-strong}"
    height: 1px
  note-card:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    padding: 12px
  input-field:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.ink}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    padding: 10px
    height: 44px
  signal-badge:
    backgroundColor: "{colors.light.signal-surface}"
    textColor: "{colors.light.signal}"
    typography: "{typography.label-caps}"
    rounded: "{rounded.sm}"
    padding: 6px
  signal-badge-dark:
    backgroundColor: "{colors.dark.signal-surface}"
    textColor: "{colors.dark.signal}"
    typography: "{typography.label-caps}"
    rounded: "{rounded.sm}"
    padding: 6px
```

## Do's and Don'ts

- **Do** keep the interface monochrome and reserve the signal vermilion color exclusively for `pending_ai` inbox items and errors.
- **Do** keep all primary interactive controls at `>= 44px` height on touch viewports and respect `safe-area-inset-top` / `safe-area-inset-bottom`.
- **Do** support `auto`, `light`, and `dark` themes via `prefers-color-scheme` and `:root[data-theme="light"|"dark"]`.
- **Do** keep every existing element `id` required by `tests/static-audit.test.js` and update `SHELL_ASSETS` + `CACHE_NAME` in `sw.js` whenever static assets change.
- **Don't** add external fonts, CDNs, `@import`, or `url(...)` rules in `styles.css`, or `innerHTML` / inline styles / inline event handlers in HTML or JS.
- **Don't** wrap every list, filter bar, or reader section in shadowed card boxes or render multi-colored pill/tag soup on note rows.
- **Don't** render all filter `<select>` dropdowns permanently open above the note list; route topics, tags, and secondary filters through the collapsible sidebar navigation and compact context bar.
- **Don't** commit private notes, tokens, local filesystem paths, or links to private repositories into `DESIGN.md` or any public repository file.
