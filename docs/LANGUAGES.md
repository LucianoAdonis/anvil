# Languages

Anvil's app speaks English and Spanish. It starts in the computer's language. People change it in Settings, Appearance, or in the first step of the welcome guide, and the change applies at once. The choice is kept on the computer.

## What is translated

The welcome guide, Home, the one-button setup, Chat, the glossary and the `?` notes, the menu, the command palette, the status bar, updates and the Appearance settings. Other pages, Chat's side panels and messages worded by the Rust side are in English. A page that is not translated says so at the top, and is marked as English so that screen readers read it with the right voice (`InEnglish`).

Some things stay as they are in every language: model, engine and file names, commands, settings such as `--ctx-size`, chats, and the instructions sent to a model. Words people meet in other tools (benchmark, prompt, token, slots) are kept too, and the glossary explains them.

## How it works

The English text is the key, so the code still reads as the app does.

- `t("Open Chat")` returns the text in the current language. Values go in braces: `t("{count} files", { count })`. Never join pieces of a sentence: word order differs.
- `rich("Open {page} first.", { page: <a>...</a> })` is the same for a sentence with elements in it.
- `msg("Home")` marks a text in a module-level constant. Pass it through `t()` where it is shown.
- `useLang()` makes a component follow a language change. Components under the app's shell already do; one wrapped in `memo` needs it.
- `locale()` in `src/lib/format.ts` gives dates the right form.

Spanish is in `src/lib/es.ts`, and the glossary in `src/lib/esGlossary.ts`. Both load only when the app is in Spanish. A text without a translation shows in English.

`src/lib/i18n.test.tsx` fails when a text has no Spanish, when a translation is no longer used, or when the two sides do not have the same values.

## Wording in Spanish

Neutral Latin American Spanish, with *tú*. Short, plain sentences. No em dashes.

## Translate another page

Wrap its texts, add the Spanish, and add the page to `TRANSLATED_PAGES` in `src/App.tsx`. Check it in a narrow window: Spanish runs about a fifth longer.
