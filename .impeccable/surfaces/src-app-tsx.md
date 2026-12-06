---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/styles.css","src/pages/Home.tsx"]
---

## Scope

The Anvil desktop app UI: every page shares `src/styles.css`, the shell in `src/App.tsx` and the kit in `src/components/ui/`. Mode: Operate. Both themes (System, Light, Dark); dark is tuned first.

## Audience, task, constraints

- Local-LLM users on their own GPU or Mac who run several engines. The task: see what runs, what fits and how fast, then act from the same row (start, stop, benchmark, chat).
- Product truth lives in PRODUCT.md. Engine logos stay as given, on a neutral light tile. No eyebrows above headings. No em dashes. Offline: no remote fonts. WCAG AA in both themes; reduced motion honoured.
- Behaviour and copy volume belong to the parallel "local AI experts" thread (experience level, engine start logic); this surface owns the look.

## Direction contract

THESIS: Anvil is the timing screen for local inference: every engine on the machine runs the same laps, and the screen says who is fastest, by how much, and under which conditions. It refuses the category's SaaS card dashboard (stat tiles, icon chips, soft shadows, slate-blue glow).

OWN-WORLD: Asphalt-graphite ground with a darker timing-tower rail in both themes; warm off-white ink in dark, paper white and black ink in light. Condensed DIN-style caps for column labels, bold tabular DIN figures for every measurement, the platform sans for prose. Ruled rows instead of cards, square status marks, one off-white (dark) or ink (light) primary button per view. The timing triad is reserved for speed figures: purple fastest like for like on this PC, green an engine's own best, yellow slower than its best. Red only for failure and danger (an invalid run, a model that will not fit, a tool that runs code), never for slow; categories such as result sources take series colours, never the triad.

STORY: The user opens Anvil and reads in one glance the rig, the memory in use, every running engine with its model, context, slots and last measured speed, and how that speed compares. They trust the colours because colours only appear under like-for-like conditions (same model, thinking state and slots), and they act from the row.

FIRST VIEWPORT: Rail on the left: brand glyph, search, three nav groups, the active item the brightest thing in it. Content: one header row whose heading is the rig line (GPU, CPU, RAM, OS) with "Run a benchmark" as the only primary button at the right; a three-column memory strip (VRAM, RAM, GPU load) with flat bars; a "Running" table with fixed columns Engine, Model, Context, Slots, Last decode, To best, State; below it Latest results with the triad and their conditions; the status bar along the bottom in the rail colour.

SIGNATURE INTERACTION: when a measured figure posts (a benchmark finishes, a figure is re-measured), it takes its timing colour and flashes once in place, like a sector time posting, with the gap to best updated beside it; no layout shift. Motion grammar: 120 to 180 ms colour and opacity transitions, no entrance animations, live values update in place, reduced motion removes the flash.

FORM: Live timing (motorsport timing screens and printed classification sheets), grounded candidate 6 of 7; seed:02cc083bde71126f. Raises kept from declined challengers: fixed columns with values updated in place (split-flap concourse); selection burns brightest while the rest recedes (midnight transit diagram); rank by weight, case and rule, with five type sizes, 11, 12, 13, 15 and 22 px (timetable slide rack); nothing disappears, an invalid result is struck rather than removed (jet-age ticket wallet); the action colour only on what can be pressed (warm consumer surface); one 4 px grid for all alignment (Crouwel grid specimen).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

- L has not yet confirmed the direction, the primary audience or brand commitments (asked 2026-12-05); work proceeds on the assigned direction.
- Self-hosted display face pending L's permission to download one; until then the DIN voice uses the installed DIN Alternate (macOS) and Bahnschrift (Windows).
