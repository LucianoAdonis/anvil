# Languages

Anvil's app speaks English and Spanish. It starts in the computer's language. People change it in Settings, Appearance, or in the first step of the welcome guide, and the change applies at once. The choice is kept on the computer.

## What is translated

Every page, dialog, menu and panel. Engine descriptions, engine states and PC levels are too, though the Rust side words them. Most errors from the Rust side, the notes on a run, the setup notes for each app, people's own speed reports, the notes on each model in Discover, the release notes, exported files and the shareable result cards are in English.

Some things stay as they are in every language: model, engine and file names, commands, settings such as `--ctx-size`, chats, and the instructions sent to a model. Words people meet in other tools (benchmark, prompt, token, slots) are kept too, and the glossary explains them.

## How it works

The English text is the key, so the code still reads as the app does.

- `t("Open Chat")` returns the text in the current language. Values go in braces: `t("{count} files", { count })`. Never join pieces of a sentence: word order differs.
- `rich("Open {page} first.", { page: <a>...</a> })` is the same for a sentence with elements in it.
- `msg("Home")` marks a text in a module-level constant. Pass it through `t()` where it is shown.
- `t("Run##noun")` shows "Run" in English and has its own Spanish. Use it when one English word is two words in Spanish, such as a button and a column title.
- `useLang()` makes a component follow a language change. Components under the app's shell already do; one wrapped in `memo` needs it.
- `fromData(text)` and `<FromData text={...} />` (`src/lib/fromData.tsx`) are for texts that come from the Rust side or from `data/`. They look the text up, recognise the sentences with names in them from a list of templates, and mark what stays in English for screen readers. When you change one of those sentences in Rust, change its template too.
- `locale()` in `src/lib/format.ts` gives dates the right form.

Spanish is in `src/lib/es.ts`, the glossary in `src/lib/esGlossary.ts`, and the sentences that the Rust side and `data/` write (advice, built-in profiles, test descriptions, tool catalog) in `src/lib/esData.ts`. They load only when the app is in Spanish. A text without a translation shows in English.

`src/lib/i18n.test.tsx` fails when a text has no Spanish, when a translation is no longer used, when the two sides do not have the same values, or when a sentence in `esData.ts` is no longer in the Rust or data file it came from.

## Wording in Spanish

Neutral Latin American Spanish, with *tú*. Short, plain sentences. No em dashes.

## Add a page or a dialog

Wrap its texts and add the Spanish. Check it in Spanish in a narrow window: Spanish runs about a fifth longer.
