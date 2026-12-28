---
name: Anvil
description: "Local LLM workbench, set as the timing screen for local inference."
colors:
  # Primary: the ink, which is also the action colour
  text: "#141518"
  accent-strong: "#000000"
  accent-soft: "rgba(20, 21, 24, 0.06)"
  text-dark: "#e6e3dd"
  accent-strong-dark: "#ffffff"
  accent-soft-dark: "rgba(230, 227, 221, 0.08)"
  # Secondary: the timing triad, speed figures only
  best: "#6a3ad0"
  pb: "#1c7c47"
  slow: "#8f6200"
  best-dark: "#b28cff"
  pb-dark: "#5fcf8a"
  slow-dark: "#eebf4a"
  # Tertiary: failure, and chart series that carry no meaning
  bad: "#c22f22"
  bad-dark: "#ff6a5c"
  series-2: "#4f7cab"
  series-4: "#a5683a"
  series-2-dark: "#8db3dc"
  series-4-dark: "#d39a6a"
  # Neutral: the rail and status bar (dark in both themes)
  rail: "#0c0d0f"
  rail-selected-ink: "#f7f5f1"
  # Neutral: light theme
  bg: "#f3f3f1"
  surface: "#ffffff"
  surface-2: "#f8f8f6"
  sunken: "#ededea"
  line: "#e6e5e0"
  rule: "#c9c8c2"
  line-strong: "#8a8984"
  text-2: "#4f4e4a"
  text-3: "#6c6a65"
  logo-tile: "#f5f5f3"
  # Neutral: dark theme
  bg-dark: "#121316"
  surface-dark: "#1d1e23"
  surface-2-dark: "#25262c"
  overlay-dark: "#2c2d33"
  sunken-dark: "#0e0f11"
  line-dark: "#33343a"
  rule-dark: "#45464d"
  line-strong-dark: "#6b6c73"
  text-2-dark: "#a9a59e"
  text-3-dark: "#9a968f"
  logo-tile-dark: "#c4c2bc"
  # Neutral: console material, both themes
  console-text: "#d6d2ca"
typography:
  display:
    fontFamily: "'D-DIN', 'DIN Alternate', 'Bahnschrift', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "0.01em"
  figure-stat:
    fontFamily: "'DIN Alternate', 'Bahnschrift', 'D-DIN', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "0.01em"
    fontFeature: "tnum"
  figure-lead:
    fontFamily: "'DIN Alternate', 'Bahnschrift', 'D-DIN', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "15px"
    fontWeight: 700
    letterSpacing: "0.01em"
    fontFeature: "tnum"
  figure:
    fontFamily: "'DIN Alternate', 'Bahnschrift', 'D-DIN', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "13px"
    fontWeight: 700
    letterSpacing: "0.01em"
    fontFeature: "tnum"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.3
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.35
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  small:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
  control:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1
  control-small:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1
  label:
    fontFamily: "'D-DIN Condensed', 'DIN Condensed', 'Bahnschrift SemiCondensed', 'D-DIN', -apple-system, 'Segoe UI', sans-serif"
    fontSize: "11px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "0.08em"
  mono:
    fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Mono', Consolas, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  mark: "1px"
  sm: "2px"
  base: "3px"
  lg: "4px"
spacing:
  x1: "4px"
  x2: "8px"
  x3: "12px"
  x4: "16px"
  x5: "20px"
  x6: "24px"
  x8: "32px"
  x10: "40px"
components:
  button-primary:
    backgroundColor: "{colors.text}"
    textColor: "{colors.surface}"
    typography: "{typography.control}"
    rounded: "{rounded.base}"
    padding: "0 12px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "{colors.accent-strong}"
  button-primary-dark:
    backgroundColor: "{colors.text-dark}"
    textColor: "{colors.bg-dark}"
  button-primary-dark-hover:
    backgroundColor: "{colors.accent-strong-dark}"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.base}"
    padding: "0 12px"
    height: "32px"
  button-secondary-hover:
    backgroundColor: "{colors.accent-soft}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text-2}"
    typography: "{typography.control}"
    rounded: "{rounded.base}"
    padding: "0 12px"
    height: "32px"
  button-ghost-hover:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.bad}"
    typography: "{typography.control}"
    rounded: "{rounded.base}"
    padding: "0 12px"
    height: "32px"
  button-small:
    typography: "{typography.control-small}"
    padding: "0 10px"
    height: "28px"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.base}"
    padding: "0 10px"
    height: "32px"
  field-dark:
    backgroundColor: "{colors.surface-2-dark}"
    textColor: "{colors.text-dark}"
  segmented-pressed:
    backgroundColor: "{colors.text}"
    textColor: "{colors.bg}"
    typography: "{typography.control}"
    padding: "0 12px"
    height: "30px"
  tag:
    backgroundColor: "transparent"
    textColor: "{colors.text-2}"
    typography: "{typography.control-small}"
    rounded: "{rounded.sm}"
    padding: "0 6px"
    height: "20px"
  chip:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-2}"
    typography: "{typography.mono}"
    rounded: "{rounded.sm}"
    padding: "0 6px"
    height: "20px"
  state-mark:
    backgroundColor: "{colors.text}"
    rounded: "{rounded.mark}"
    size: "8px"
  rail:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.text-2-dark}"
    width: "216px"
  rail-item:
    backgroundColor: "transparent"
    textColor: "{colors.text-2-dark}"
    typography: "{typography.control}"
    rounded: "{rounded.base}"
    padding: "0 12px"
    height: "32px"
  rail-item-selected:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.rail-selected-ink}"
  status-bar:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.text-2-dark}"
    typography: "{typography.small}"
    height: "28px"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "16px"
  panel-dark:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.text-dark}"
  notice:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    rounded: "{rounded.base}"
    padding: "12px"
  table-label:
    textColor: "{colors.text-3}"
    typography: "{typography.label}"
    padding: "8px 12px"
  table-cell:
    textColor: "{colors.text}"
    typography: "{typography.body}"
    padding: "8px 12px"
  stat-value:
    textColor: "{colors.text}"
    typography: "{typography.figure-stat}"
  meter:
    backgroundColor: "{colors.line}"
    height: "4px"
  timing-best:
    textColor: "{colors.best}"
    typography: "{typography.figure-lead}"
  timing-pb:
    textColor: "{colors.pb}"
    typography: "{typography.figure-lead}"
  timing-slow:
    textColor: "{colors.slow}"
    typography: "{typography.figure-lead}"
  timing-struck:
    textColor: "{colors.text-3}"
    typography: "{typography.figure-lead}"
  engine-logo-tile:
    backgroundColor: "{colors.logo-tile}"
    rounded: "{rounded.sm}"
  engine-logo-tile-dark:
    backgroundColor: "{colors.logo-tile-dark}"
---

# Design System: Anvil

## Overview

**Creative North Star: "The Timing Screen"**

Anvil is the timing screen for local inference. Every engine on the machine runs the same laps, and the screen says who is fastest, by how much, and under which conditions. The direction, Live timing, borrows from motorsport timing towers and printed classification sheets: a dark rail down the left like a timing tower, ruled rows on an asphalt-graphite ground (paper in light), and figures that are the product, bold and tabular in a DIN-style face, ranked by weight, case and rule rather than by boxes and colour.

Density is high and calm, because the window stays open beside a terminal for hours. A page is one header row, a strip of readings, then tables with fixed columns whose values update in place. Colour is scarce on purpose: purple, green and yellow appear only on speed figures and only between like-for-like runs, red only for failure and danger, and everything else is ink on ground. The selected thing burns brightest while the rest recedes, and one control per view is filled.

The system refuses the category's SaaS card dashboard: stat tiles, icon chips, soft shadows and slate-blue glow. Dark is tuned first, as a lightness ladder rather than one black plane; light keeps the same dark rail and status bar around a paper sheet. This file covers the desktop app (`src/`); the landing page under `site/` keeps its own stylesheet.

**Key Characteristics:**
- A dark rail and status bar in both themes; a graphite ladder in dark, paper and black ink in light.
- Every measurement in a bold, tabular DIN-style face; condensed caps for column labels; the platform sans for prose.
- Ruled rows and tables on the ground instead of cards, with fixed columns and values updated in place.
- Square geometry: 2 to 4 px radii, square status marks, a square switch.
- The timing triad (purple, green, yellow) reserved for like-for-like speed figures; red only for failure and danger.
- One filled primary per view, in ink (light) or warm off-white (dark).
- Motion limited to 120 to 180 ms colour and opacity changes, plus one signature flash when a figure posts.

## Colors

Ink on ground, with four reserved signals: three timing colours that only speed figures may wear, and one red that only failure may wear.

### Primary
- **Timing Ink** (#141518, `text`) and **Warm Off-White Ink** (#e6e3dd, `text-dark`): all text, and the action colour. The one filled primary button per view is this ink with the ground as its label (white on black in light, near-black on off-white in dark); a checked switch fills with it, a pressed segment inverts to it, the focus outline is drawn in it, and checkboxes are tinted with it.
- **Pressed Black** (#000000, `accent-strong`) and **Pressed White** (#ffffff, `accent-strong-dark`): the primary button on hover.
- **Ink Wash** (rgba(20, 21, 24, 0.06), `accent-soft`) and **Off-White Wash** (rgba(230, 227, 221, 0.08), `accent-soft-dark`): the only hover fill, behind a hovered row, outlined button, menu item or segment. A selected row deepens it to 8 percent ink.

### Secondary
The timing triad. Each colour has a light value tuned for paper and a dark value tuned for graphite, and each clears 4.5:1 on its ground.
- **Overall Best Purple** (#6a3ad0 light, #b28cff dark; `best`, `best-dark`): the fastest valid run in a like-for-like race on this machine, the word "Best" in the To best column, and the fastest bar in the decode chart.
- **Engine Best Green** (#1c7c47 light, #5fcf8a dark; `pb`, `pb-dark`): an engine's own best in the race, when it is not the fastest overall.
- **Slower Yellow** (#8f6200 light, #eebf4a dark; `slow`, `slow-dark`): a valid run slower than its engine's own best. On paper it deepens to an ochre to hold contrast.

### Tertiary
- **Failure Red** (#c22f22 light, #ff6a5c dark; `bad`, `bad-dark`): failure and danger only. An invalid run (its chart bar becomes a red outline), a model that will not fit, a tool that runs code or browses the web, thinking forced on by the engine, a destructive button or menu item, an error notice's border and icon.
- **Series Steel Blue** (#4f7cab light, #8db3dc dark; `series-2`, `series-2-dark`) and **Series Copper** (#a5683a light, #d39a6a dark; `series-4`, `series-4-dark`): categorical chart series and result sources (A against B; community, reported, reference). Series 1 is the ink and series 3 is Label Ink. Series colours carry no meaning of their own.

### Neutral
- **Timing Tower Black** (#0c0d0f, `rail`): the rail and the status bar, in both themes. Inside them every token resolves to its dark value.
- **Selected Ink** (#f7f5f1, `rail-selected-ink`): the label and icon of the selected page in the rail, a step brighter than the ink.
- **Classification Paper** (#f3f3f1, `bg`) and **Asphalt Graphite** (#121316, `bg-dark`): the page ground. Tables, lists, strips and the sticky header sit directly on it.
- **Sheet White** (#ffffff, `surface`) and **Panel Graphite** (#1d1e23, `surface-dark`): panels that hold a form, a tool or a chart; dialogs; the chat thread; the selected rail item. Text fields take Sheet White in light.
- **Raised Paper** (#f8f8f6, `surface-2`) and **Raised Graphite** (#25262c, `surface-2-dark`): chips, key caps, notices and quiet tiles one step above a panel. Text fields take Raised Graphite in dark.
- **Floating Graphite** (#2c2d33, `overlay-dark`): menus, popovers, toasts and the command palette in dark; in light they take Sheet White.
- **Pressed Paper** (#ededea, `sunken`) and **Pit Black** (#0e0f11, `sunken-dark`): inline code, command rows and path rows, pressed into the surface.
- **Hairline** (#e6e5e0, `line`) and **Graphite Hairline** (#33343a, `line-dark`): the line under each row, between status readouts, around chips; the track of a meter.
- **Sheet Rule** (#c9c8c2, `rule`) and **Graphite Rule** (#45464d, `rule-dark`): the heavier rule above a list, table or strip, under column labels and under the page header; the edge of floating layers.
- **Control Edge** (#8a8984, `line-strong`) and **Graphite Control Edge** (#6b6c73, `line-strong-dark`): the 1 px border of every outlined control (buttons, fields, tags, switches, segmented groups). It clears 3:1 on the ground in both themes.
- **Secondary Ink** (#4f4e4a, `text-2`) and **Warm Grey Ink** (#a9a59e, `text-2-dark`): descriptions, secondary values, rail items at rest, neutral meter fills.
- **Label Ink** (#6c6a65, `text-3`) and **Warm Label Grey** (#9a968f, `text-3-dark`): column labels, units, hints, placeholders and struck figures. Both still clear 4.5:1.
- **Console Ink** (#d6d2ca, `console-text`): logs and command previews on console material, which is Asphalt Graphite in light and Pit Black in dark.
- **Logo Tile Paper** (#f5f5f3, `logo-tile`) and **Dimmed Logo Tile** (#c4c2bc, `logo-tile-dark`): the neutral tile under every engine logo; near-white with a hairline in light, a warm grey with no border in dark and inside the rail and status bar, so dark marks stay legible and a row of logos does not glare.

Artwork keeps its own colour and is not palette: engine logos are shown as given, monogram tiles fill with the engine's or brand's identity colour (letters in white or near-black, whichever contrasts more), and code blocks and command previews use their own syntax hues. None of these colours leaves its tile or code block. The in-app brand glyph currently paints its spark gold (#ffc75f), while the canonical `assets/anvil-mark.svg` is one colour; the gold is carried, not palette.

### Named Rules
**The Like-for-Like Rule.** Purple, green and yellow mark speed figures only, and only inside a race: two or more valid runs with the same model, suite, run type, thinking state, parallel slots and machine (`src/lib/timing.ts`). A lone run, unlike runs and noisy runs carry no colour.

**The Red Means Failure Rule.** Red is failure and danger, nothing else. A slow result is yellow or plain ink, never red; a category is a series colour, never red.

**The Ink State Rule.** States are ink, told apart by shape: a filled square is on (loaded, valid, fits), a half-filled square is caution (noisy, server on with no model, update available), a hollow square is off. The ok and warn tokens resolve to the ink in both themes.

## Typography

**Display Font:** D-DIN (Datto's DIN 1451 interpretation, bundled under the SIL Open Font License 1.1 in `public/fonts/d-din/`). Titles and the rig line use it through `var(--din-display)`. Figures use `var(--din)`, which puts the system DIN cuts with tabular digits first (DIN Alternate on macOS, Bahnschrift on Windows) because D-DIN's figures are proportional only, then D-DIN everywhere else.
**Body Font:** the platform sans, `var(--sans)` (-apple-system on macOS, Segoe UI Variable Text on Windows, then system-ui).
**Label/Mono Font:** D-DIN Condensed, bundled with D-DIN, through `var(--din-label)`; and `var(--mono)` (ui-monospace, SF Mono, Cascadia Mono, Consolas, Menlo).

**Character:** The DIN voice is the timing sheet: engineered and condensed when it labels, bold and tabular when it measures. The platform sans carries prose and stays out of its way.

**Bundled faces.** D-DIN and D-DIN Condensed (regular and bold, WOFF2) ship inside the app with their licence, so titles and labels read the same on every platform and offline. The files are unmodified; a changed copy must drop the reserved names "D-DIN" and "D-DIN Condensed". One gap remains: D-DIN has no tabular figures, so measurements keep the system DIN cuts that have them and fall back to D-DIN only where those are missing (Linux), with proportional digits there.

### Hierarchy
- **Display** (D-DIN 700, 22px, line-height 1.25, +0.01em): the page title in the sticky header, one per page. On Home the title is the rig line (GPU, CPU, RAM, OS), parted by middle dots in Label Ink that never end a wrapped line.
- **Figure, stat** (DIN 700, 22px, 1.15, tabular): the readings in a stat strip (VRAM, RAM, GPU load). The unit follows in DIN 700 at 13px in Label Ink.
- **Figure, lead** (DIN 700, 15px, tabular): the speed column of a timing table, the figure the row is ranked on.
- **Figure** (DIN 700, 13px, tabular, +0.01em): every other measurement: table figures, sizes, counts and dates in tables. It steps to 12px in the status bar, in chart values and in the rail's live count.
- **Headline** (sans 600, 15px, 1.3): section heads (h2), dialog and drawer titles, package names in a list.
- **Title** (sans 600, 13px, 1.35): panel titles (h3) and the main line of a table cell or list row.
- **Body** (sans 400, 13px, 1.5): prose and table text. Prose keeps a 60 to 62ch measure, even in a wide panel.
- **Small** (sans 400, 12px, 1.5): hints, cell sub-lines, field hints, toast text, status bar text. 12px is the floor for running text.
- **Control** (sans 500, 13px, line-height 1): buttons, rail items, segmented buttons and switch labels. **Control, small** (sans 500, 12px) sets small buttons and tags.
- **Label** (D-DIN Condensed 700, 11px, 1.2, +0.08em, uppercase): column labels, stat labels, rail group labels, fieldset legends, palette groups. Only labels go below 12px.
- **Mono** (12px, 1.6 in consoles): code, commands, paths, logs, and chips for quants, ids and versions.

### Named Rules
**The Figure Face Rule.** A measurement is always set in the figure face, bold and tabular; prose never is. Units step down to Label Ink beside their figure, in the same face.

**The Five Sizes Rule.** Type ranks by weight, case and rule across five sizes: 11, 12, 13, 15 and 22 px. A new screen adds no sixth size.

**The Custom Property Rule.** The DIN faces are reached only through `var(--din)`, `var(--din-display)` and `var(--din-label)`; no component names D-DIN, DIN Alternate, DIN Condensed or Bahnschrift, so a face changes in one place.

## Layout

The shell is a two-column grid: a 216px rail and a workspace whose content pane scrolls while the document never does, with the 28px status bar along the workspace's foot. Pages centre at a 1360px maximum width with 32px side padding (20px under 1000px) and 40px at the foot.

Every page opens with a sticky header on the ground: the title (and an optional description held to 62ch) at the left, context actions at the right, 20px above and 16px below, a Sheet Rule under it, then 24px to the first block. A strip of readings directly under the header shares its rule. Sections follow at a 32px rhythm; a section head (h2, an optional hint in Label Ink, actions at the right) sits 12px above its content.

Lists are ruled rows across the content width: a Sheet Rule above, a hairline under each row, 16px of vertical padding, parts in fixed columns that every row shares (CSS subgrid), actions outlined at the row end. Tables follow the same model: a rule above, condensed caps labels sitting on a heavier rule, 8 by 12px cells, figures right-aligned and tabular, a unit on its own line under its label, the first and last columns flush with the page edge, sticky labels that take the surface they scroll over.

Two-pane pages pair a main column with a side column (320 to 400px on the right, or 260 to 340px on the left), 24px apart, stacking under 1100px. Row lists drop to fewer columns under 1180px, and a four-reading strip splits 4, then 2 and 2, never 3 and 1. Under 1000px the rail becomes a 64px icon rail (names stay as accessible labels and tooltips), and the status bar sheds its least important readouts first (load and version at 1200px, meters at 1000px, RAM at 760px). Windows shorter than 860px tighten the rail so the nav never scrolls. Footers, section heads and segmented groups wrap rather than clip, because translations are planned.

Spacing steps on a 4px grid: 4 and 8px inside controls and groups, 12px between stacked items, 16px of panel padding, 24px gutters and header gap, 32px between sections. The build still carries 6px inline gaps in the kit (tag, key and label groups), a 7px icon gap on the segmented control and on buttons outside the kit, and 10 and 14px values in feature CSS; they diverge from the grid and are not part of the scale.

### Named Rules
**The Ruled Rows Rule.** A list of things (engines, models, tools, picks, glossary terms) is ruled rows on the ground with shared columns, never a grid of boxes. A panel holds a form, a tool or a chart, never a list item.

**The Timing Tower Rule.** The rail and the status bar frame every page in their dark values, in both themes.

## Elevation & Depth

Flat. Nothing on the page casts a shadow at rest. In dark, depth is a lightness ladder: page (Asphalt Graphite), panel (Panel Graphite, no border), raised (Raised Graphite), floating (Floating Graphite), with Pit Black for code and consoles pressed below the page. In light, panels are Sheet White with a hairline on Classification Paper. Rules do the structural work that shadows do elsewhere: a Sheet Rule above every list, table and strip and under the header, hairlines between rows.

Shadows appear only under floating layers (menus, popovers, toasts, the command palette, dialogs and drawers). Every one of them also takes a Sheet Rule edge, and all but drawers sit on a lighter surface, because a shadow alone is invisible on graphite. A scrim (rgba(6, 7, 8, 0.55) under dialogs, 0.4 under drawers) dims the page behind modal layers.

### Shadow Vocabulary
- **Float, light** (`box-shadow: 0 4px 12px rgba(20, 21, 24, 0.1), 0 16px 40px rgba(20, 21, 24, 0.14)`): every floating layer in the light theme.
- **Float, dark** (`box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5), 0 24px 56px rgba(0, 0, 0, 0.45)`): every floating layer in the dark theme.

### Named Rules
**The Flat Ground Rule.** Rows, tables, strips and panels never cast shadows. A lifted element is a floating layer, or it is not lifted.

## Shapes

Square geometry with the corners just broken. Three radii: 2px (`sm`) for tags, chips, key caps, menu items and small badges; 3px (`base`) for buttons, fields, notices, switches and segmented groups; 4px (`lg`) for panels, dialogs, menus, toasts and empty-state frames. Status marks and key swatches are 8px squares with a 1px corner (`mark`). Mark tiles (engine logos, monograms, tool glyphs) take 2 to 4px by size, 9 percent of the edge, clamped. Nothing is a pill or a circle, the switch included: its track and thumb are square.

Borders are 1px. Outlined controls use Control Edge; containers use Hairline or Sheet Rule. An empty slot is a dashed Control Edge frame. Caution on a bar is a 135 degree hatch of ink rather than a colour; caution on a mark is a half-filled square; a reference bar is hatched in Label Ink. Meters are flat: 4px tall (8px large), square ends, on a Hairline track.

Icons are Anvil's own line set on a 24px grid: a 1.75 stroke, round caps and joins, the current colour, 16px in controls and 14px in small buttons.

### Named Rules
**The Broken Corner Rule.** Radii are 1px (marks), 2, 3 or 4 px. A new component picks one of them; nothing rounds further.

## Components

Flat, ruled and square; the filled control is rare.

### Buttons
- **Shape:** gently squared (3px radius); 32px tall with 12px side padding, 28px and 10px when small, 36px and 16px when large; an icon-only button is square and carries an accessible name.
- **Primary:** the ink as fill with the ground as label: Timing Ink with white text in light, Warm Off-White with near-black text in dark. One per view, at the right of the page header (Home: "Run a benchmark"; Settings: "Save") or as a form's submit inside its panel (Benchmarks: "Run").
- **Hover / Focus:** the primary deepens to Pressed Black or Pressed White; outlined buttons gain the Ink Wash and a Secondary Ink border, and deepen to a 12 percent wash when pressed. Colour changes run 120ms on `var(--ease)`. Focus is a 2px ink outline at 2px offset. Disabled is 45 percent opacity with no hover change.
- **Secondary (default):** transparent with a Control Edge border and an ink label.
- **Ghost:** no border, Secondary Ink label; section-head links ("Dashboard", "All results") and quiet row actions.
- **Danger:** Failure Red label, a 55 percent red border, a 10 percent red wash on hover.
- **In a row:** a primary inside a ruled list is demoted to the outlined style. Row actions on Home's Running table appear on hover and keyboard focus without changing the column width.

### Chips
- **State tag:** a square mark and a word, with no box: filled on, half caution, hollow off, red failure ("Model loaded", "valid", "noisy", "invalid").
- **Outlined tag:** 20px tall, 2px radius, a Control Edge border, a 12px Secondary Ink label at 500. The accent tag strengthens its border and lifts its label to ink; it never takes a hue.
- **Chip:** monospace 12px at 500 on Raised Paper with a hairline, for quants, ids, versions and licence identifiers.
- **Provenance tag (Speed simulator):** measured and reported are told apart by solid and dotted borders; the user's own run is an inverted ink tag. Never by colour. An estimate, the common case, carries no tag: it is a range, and the legend says so.

### Cards / Containers
- **Corner Style:** 4px.
- **Background:** Sheet White with a Hairline border in light; Panel Graphite with no border in dark.
- **Shadow Strategy:** none; see Elevation & Depth.
- **Border:** Hairline in light only; a selected panel, or an interactive one on hover, strengthens it to Control Edge.
- **Internal Padding:** 16px; the head row sits 12px above the body; a footer is a hairline with 12px above.
- **Use:** a panel holds a form, a tool or a chart (New run, Speed suite, Before you run, Engine capabilities, Chat decode speed). Inside a panel a notice becomes a ruled line and sections are divided by hairlines, never boxes in boxes.
- **Notice:** 12px padding, 3px radius, a Hairline border on Raised Paper; the icon carries the tone. Success and caution keep the ink icon with a Control Edge border; an error takes a red border, a red icon and a 6 percent red tint, and is announced.
- **Empty state:** a dashed frame, a left-aligned title and sentence, the action under them.

### Inputs / Fields
- **Style:** 32px tall, 3px radius, a 1px Control Edge border, 10px side padding; Sheet White in light, Raised Graphite in dark; placeholders in Label Ink. Selects draw their own chevron.
- **Focus:** a 2px ink outline drawn over the border (offset -1px); on hover the border darkens to Label Ink.
- **Error / Disabled:** disabled is 55 percent opacity. A value that cannot work (a context too small for a suite) turns its figure red, with the reason in a notice.
- **Labels:** stacked above the field in 12px Secondary Ink at 500; hints in 12px Label Ink.
- **Switch:** a 34 by 18px square track with a Control Edge border and a 12px square thumb in Label Ink; on, the track fills with ink and the thumb takes the ground colour. It is a real checkbox with the switch role.
- **Segmented control:** a ruled group of 30px buttons divided by hairlines; the pressed segment inverts to ink. Counts sit in a small figure badge.

### Navigation
- **Rail:** 216px of Timing Tower Black. The brand lockup at the top (the anvil glyph, "Anvil" in the figure face, the subtitle "Local LLM workbench" in Label Ink), a ruled search button that opens the command palette with its key caps, then three groups (Run, Measure, System) under condensed caps labels, and the theme picker and version at the foot.
- **Items:** 32px tall (28px in short windows), 13px at 500 in Warm Grey Ink, the line icon at 72 percent opacity. Hover lifts the label to ink on a 5 percent white wash.
- **Active:** the brightest thing in the rail: a Panel Graphite fill, the label in Selected Ink at 600, the icon at full strength.
- **Live count:** a figure in ink on a ruled 20px tag (engines running), never a state colour.
- **Narrow windows:** under 1000px the rail is 64px of icons, groups divided by hairlines, the count pinned to the icon's corner.
- **Status bar:** 28px in the rail colour along the workspace's foot; readouts divided by hairlines, readings in the figure face in ink, 64 by 4px meters.

### Timing Table
The signature, on Home (Running, Latest results) and Benchmarks (Results).
- **Columns:** fixed and in a set order (Home's Running: Engine, Model, Context, Slots, Last decode, To best, State). The speed column (tok/s) leads at 15px.
- **Marks:** the speed figure takes its timing colour only inside a like-for-like race, with the mark's meaning spelled out in the cell's title.
- **To best:** the interval to the leader in tok/s, as a timing screen shows it: "Best" in purple on the fastest run, a true minus sign before the gap behind it (−19.3), blank when there is no race.
- **Struck, never removed:** an invalid run keeps its row; its figure is struck through in Label Ink and its chart bar becomes a red outline.
- **Conditions in place:** each row carries its thinking state and slots (on Home, the last run's thinking state sits under the model), so a colour is never read without its conditions.
- **Key:** "Fastest like for like", "Engine's best", "Slower than its best", as 8px squares with Secondary Ink words, set once per screen beside the first table or chart that carries a mark.
- **Posting (Benchmarks results and chart):** when a run finishes, its figure flashes once in its timing colour (a 900ms background wash peaking at 28 percent of the figure's colour) with the gap updated beside it. Nothing moves, nothing flashes on first load, and reduced motion removes it.

### Stat Strip and Meters
A ruled strip of readings, not tiles: a rule over the strip, a hairline under each reading, 24px column gaps. Each reading stacks a condensed caps label, the figure at 22px with its unit, a 12px hint, and a flat meter: Secondary Ink when neutral, ink when on, a hatch for caution, red for failure. Meter widths change over 180ms.

### Engine Marks
- **Logo tile:** each project's own logo, unaltered, on Logo Tile Paper with a hairline in light, on Dimmed Logo Tile with no border in dark and in the rail and status bar. Padding is 14 percent of the tile (8 percent for wide wordmarks).
- **Monogram tile:** where no logo ships or the brand's terms restrict it: two letters in the figure face on the engine's or brand's identity colour, in white or near-black, whichever contrasts more.
- **Sizes:** 20 to 28px in table rows, 26px beside a panel title, 32 to 34px in ruled lists.

### Overlays
Dialogs (560px), menus, popovers, toasts (bottom right, 380px) and the command palette sit on a lighter surface with a Sheet Rule edge, a 4px radius and the Float shadow. Drawers open from the right at full height on the page ground, with a Sheet Rule down their open edge and the same shadow. All of them appear with a 120 to 160ms opacity fade, never a slide or a rise.

### Console and Code
Logs and command previews are monospace 12px at 1.6 in Console Ink on console material, with a 3px radius and a hairline. A command line is a sunken row led by a "$" in Label Ink, and it wraps rather than clips.

### Explainer Panels (carried)
The "What is an engine?" panel (a filled panel holding a heading, prose and term chips; the icon tile left in its markup is hidden) ships today, but it belongs to a parallel rework of explainers for experienced users. It is carried, not a pattern for new screens.

### Named Rules
**The One Primary Rule.** One filled button per view, in ink. Every other action is outlined or ghost, and a primary inside a ruled list is demoted to outlined.

**The Posting Rule.** A newly measured figure flashes once in its timing colour, in place, with its gap updated beside it; the layout never shifts, nothing flashes on first load, and reduced motion removes it.

## Do's and Don'ts

### Do:
- **Do** set every measurement in the figure face, bold and tabular, and right-align it in tables.
- **Do** keep one filled primary per view: ink in light, warm off-white in dark, at the right of the page header or as a form's submit.
- **Do** colour a speed figure purple, green or yellow only inside a like-for-like race, and set the timing key once per screen beside the first marked table or chart.
- **Do** print a figure's conditions (thinking state, parallel slots) in its row, so no colour is read without them.
- **Do** strike an invalid result in place (Label Ink, line-through; a red outline for its bar) instead of hiding it.
- **Do** show state as an ink square mark and a word: filled on, half caution, hollow off.
- **Do** build lists as ruled rows on the ground with shared fixed columns, a Sheet Rule above and hairlines between rows.
- **Do** keep the rail and the status bar in their dark values in both themes.
- **Do** put engine logos, unaltered, on the neutral logo tile in both themes.
- **Do** keep motion to 120 to 180ms colour and opacity transitions on `var(--ease)`, update live values in place, and let reduced motion remove the posting flash.
- **Do** theme the browser's own surfaces from the palette: selection at 22 percent ink, the caret in ink, thin scrollbars in ink tints, a 2px ink focus outline.

### Don't:
- **Don't** build the category's SaaS card dashboard: stat tiles, icon chips, soft shadows, slate-blue glow.
- **Don't** use purple, green or yellow in Anvil's own UI for anything but timing marks: not for states, categories, links, highlights or selection. Categories take series colours.
- **Don't** use red for slow; red is failure and danger only.
- **Don't** colour a lone run, a noisy run, or runs with different thinking states or slots as a race.
- **Don't** put a shadow on anything that is not a floating layer.
- **Don't** round past 4px, or draw pill-shaped or circular containers, tags, marks or switches.
- **Don't** place a caps label, kicker or eyebrow above a heading; condensed caps label columns, readings and groups only.
- **Don't** wrap list items in boxes or nest panels; inside a panel, divide with hairlines.
- **Don't** add a sixth type size or set running text below 12px.
- **Don't** name the DIN faces directly; use `var(--din)` and `var(--din-label)`.
- **Don't** recolour or alter an engine logo, or set it on anything but the neutral logo tile.
- **Don't** stand Unicode arrows or emoji in for icons; draw from the line set.
- **Don't** animate content in: no entrance animations, slides or rises. Floating layers fade.
