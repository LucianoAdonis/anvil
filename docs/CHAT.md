# Chat

The Chat page is a local chat app for whatever engine is running: LM Studio, llama.cpp, Ollama, Strata or any OpenAI-compatible server Anvil finds. There is no account and no cloud. The only requests Chat makes go to the engine you pick.

![A Markdown reply with a table and a code block](screenshots/chat-conversation-light.png)

## What it does

- **Markdown replies**: headings, lists, tables, task lists, code blocks with syntax highlighting and a Copy button. Links open in your system browser when you click them. Replies never run HTML (it is shown as text, then sanitized) and never load images: an image in a reply shows as its description, because loading it would be a request to another server.
- **Your own messages** render as Markdown too, with your line breaks kept (a single Enter is a new line, not a joined paragraph) and code in backticks or fences shown as code.
- **Many chats**: a list with search (titles and message text), pin, rename (from the menu, by double-clicking a chat, or by clicking the title above the conversation), move to a folder, export and delete. Chats are saved as you go.
- **Everyday jobs**: an empty chat offers Summarize a document, Fix my writing, Translate a text, Answer a message and Explain in plain words. A job writes its instructions in the message box, before anything already typed there, and says what is still missing; Send waits for a text or a file. The instructions stay visible and can be changed (`src/lib/chatJobs.ts`). They were tried in English and Spanish with Qwen3.5 2B: it did each job, but left mistakes when it corrected Spanish.
- **Titles**: a new chat is named after its first message (first line, at most 60 characters), or after the job and your text. **Name with the model** (in the chat's ... menu) asks the loaded model for a short title, with thinking off; its answer is cleaned (quotes, a "Title:" prefix and thinking blocks removed) and never accepted when it looks like a file path. Chats that older builds named after the model's file path are shown as the model's short name (`C:\models\Qwen3-8B-Q4_K_M.gguf` shows as `Qwen3-8B-Q4_K_M`), and their first message renames them.
- **Delete**: a chat from its trash button in the list (on hover), its menu, or the trash button above the conversation; every chat in a folder from the folder's ... menu (the folder and its memories stay); one message or reply from its Delete action. Chats ask first; every delete shows an **Undo** for a few seconds that stores exactly what was removed again.
- **Picks up where you left off**: the chat you had open is opened again when you come back to Chat or restart Anvil. Chat stays loaded while you visit other pages, so a reply keeps streaming; while it streams it is saved every few seconds, so closing Anvil mid-reply keeps what was written (a reply cut off before any text is marked as interrupted, with Regenerate).
- **Avatars**: yours and the assistant's, under Folders and memories, Avatars: the built-in icon, two initials or an emoji on a colour, or a picture (shrunk to 128 px and stored embedded in `chats/_library.json`, never as a path or link). A chat can use its own in its settings, Appearance.
- **Focus mode**: the Focus button or `Ctrl+Shift+M` hides the chat list, the settings panel, the page header and the engine and model pickers, leaving the conversation centred. The ... menu next to Focus hides individual header controls (engine picker, model picker, Folders and memories, Chat settings). Both are remembered on this PC, as is whether the settings panel is open.
- **Folders**: group chats and give them a default system prompt, model, thinking state, temperature and max tokens. A chat can override each one; an empty field inherits.
- **Memories**: short notes you write ("I use Windows 11 and PowerShell"), for all chats or for one folder. Switched on, they are appended to the system prompt. Each chat can turn memories off.
- **Per-chat settings**: engine and model, max tokens per reply, how much history to send, temperature, thinking and the system prompt. The Context card shows the model's loaded context (asked of the engine), an estimate of what the next request uses (about four characters per token, plus a fixed cost per image) and a warning when the conversation no longer fits; the oldest messages are then left out, and the newest message is always sent. They are left out in steps, not one per turn, so the engine's prompt cache keeps working (see [Context and the prompt cache](#context-and-the-prompt-cache)).
- **Attachments**: images (PNG, JPEG, WebP, GIF, up to 12 MB) by drag and drop, paste or the paperclip, sent as OpenAI-style content parts with `data:` URLs; text files (up to 512 KB) are sent as context in fenced blocks. **Documents**: PDF, Word (`.docx`), PowerPoint (`.pptx`) and OpenDocument text (`.odt`), up to 50 MB. Anvil takes the text out in its own window (`src/lib/documents.ts`; PDFs with Mozilla's pdf.js in a worker) and sends only that, with each page or slide named so the model can say where it found something. Pictures, layout, headers, footnotes and comments are left out, and PDFs in Chinese, Japanese or Korean that rely on character tables outside the file can come out incomplete. When the text is longer than the model's context, Chat says how long it is and offers two ways to shorten it: the first pages that fit, or the parts about the question in the message box. For the second, `keepRelevant` compares words (BM25, no accents or case, nothing sent anywhere), keeps the best pages in order and puts `[...]` where it left something out. It matches words, not meaning, so a question in another language than the document may find nothing, and Chat says so. The choice holds for that attachment: for another topic, attach the file again; when a later turn pushes the document out of the context, Chat says the model no longer sees it. **Scans**: a PDF without text is attached as pictures of its pages (JPEG, 1,000 pixels on the short side, the first 10 pages), for a model that reads images. Each page takes about 1,400 tokens; when they do not all fit, Chat offers the first ones that do. pdf.js draws them, with its JavaScript decoders for JBIG2 and JPEG 2000, which office scanners use (`pdfDecoders` in `vite.config.ts`). In a PDF where only some pages are scans, Chat attaches the text, names the pages that are pictures and offers to attach those as well (at most 10). A page with a picture and less than a line of text counts as one, because some scanners stamp their name on every page. A scan in a folder is counted as unreadable. Anvil asks the engine whether the model reads images (LM Studio's model `type`, llama.cpp's `/props`, Ollama's `/api/show`, otherwise a guess from the name) and blocks sending an image to a model the engine reports as text only.
- **The missing vision file**: most models read pictures only with a second file (`mmproj-*.gguf`) loaded beside them, and a model downloaded without it answers text only. When a picture or a scan is attached to such a model, Chat names the file's size and offers **Add it**: Anvil downloads it from the model's own Hugging Face repo into the model's folder and loads the model again from the same profile. If the file is there already, only the reload is offered. This is for llama.cpp models that Anvil started and keeps in its own models folder, from the repos in Discover's list and the suggested models (`anvil-core/src/library/vision.rs`); a profile that sets its vision projector to a file or `off` is left alone. Nothing is downloaded or reloaded without the click.
- **Ask about a folder**: the link above the message box opens the system's folder window. Choose a code project or a folder of documents, and every message of that chat goes with the parts of its files that fit the question. Under your message, a line says how many files were used; open it for the names and the lines or pages, and for the exact text the model got. It works with any model, without tools.
  - **How parts are picked**: `anvil-core/src/source_folder.rs` cuts files into pieces of about 1,000 characters and ranks them by the words they share with the message (BM25: no accents or case, `readFile` and `read_file` as the same name). Words in a file's name or path count more, a file with several good parts comes before one with a single lucky line, and tests and data tables count for less. The question before it counts a little, so "and where is it used?" keeps its subject. It matches words, not meaning: ask with words the files use. The first message also gets a short list of what is in the folder and the start of its README.
  - **How much**: at most 24,000 characters per message, and never more than about a third of the context. With less room than one part needs, Chat says so and sends nothing.
  - **What is read**: text files up to 1 MB and PDF, DOCX, PPTX and ODT files up to 50 MB, at most 5,000 files, 200 documents and 48 MB of text; past that, Chat says that only part of the folder is searched. Left out: hidden files, what `.gitignore` names, folders such as `node_modules`, `target` and `dist`, lock files, media and archives, and files that usually hold keys (`*.env`, `*.pem`, `credentials.json` and similar; the bar counts them). Links are not followed. A whole disk, your whole user folder and the Anvil home are refused.
  - **Read-only, in memory**: Anvil never writes to the folder and keeps no index on disk. Files are read again when a message is sent, only if they changed. The parts sent are saved with the chat, like an attachment. The folder's path stays in the chat on this PC: exports leave it out and imports cannot set it.
  - When the engine is on another computer, or the model is a hosted one, the bar says where the parts are sent.
- **No dead end**: with no engine running, Chat lists your profiles with a Start button; with an engine but no model loaded, it offers to load one (LM Studio) or to pick one that loads on the first message (Ollama, llama-swap).
- **Copy**: a reply is copied with its formatting, so an email or a document gets real headings, lists, links and tables, and a plain text box gets clean text without `**` or `#`. Table cells are separated by tabs there, which a spreadsheet reads as columns. **Copy Markdown** gives the text as the model wrote it (not shown at the "New to local models" level). Colours and Anvil's own buttons never go along (`src/lib/richCopy.ts`).
- **Comfort**: stop, regenerate, edit and resend (from any of your messages), copy, a speed readout on every reply (tokens per second, time to first token, tokens, total time), a composer that stays at the bottom, and a layout that keeps the conversation clear: in medium windows (about 1000 to 1440 px wide) open chat settings take the chat list's place and the list opens from the Chats button; narrower, the settings float over the thread and then the list folds away.

![Per-chat settings with the context budget](screenshots/chat-settings-light.png)

![Folders and memories](screenshots/chat-library-light.png)

![Focus mode: only the conversation](screenshots/chat-focus-light.png)

![Avatars](screenshots/chat-avatars-light.png)

## Delivery, reading pace, suggested replies and presets

![Suggested replies above the message box](screenshots/chat-conversation-light.png)

- **Reading pace**: a chat can show replies at a chosen speed instead of as fast as the model writes them: Off, Reading pace (about 8 tokens per second), Fast reader (about 15), Skim (about 30), or any value up to 60 on the slider (chat settings, Reading and replies). It only paces the display. The model still generates at full speed, the full reply is saved as it arrives, and **Show all** (under the reply), **Stop** or `Esc` shows the rest at once. While a reply is being revealed the footer says how far ahead the model is; afterwards it shows both speeds, for example "model 212.4 tok/s" and "shown at 8 tok/s". Tokens are counted at about four characters each until the engine reports the reply's token count, then at the reply's own ratio. The pace can be set per chat, per folder or as an app default.
- **Delivery** (chat settings, Reading and replies): **Stream as it is written** (the default, at the reading pace when one is set) or **Whole message after a delay**, which feels like messaging a person. The reply is written hidden behind a "typing" indicator, then appears complete. The delay is either:
  - **Fixed**: a number of seconds, or
  - **Typing speed**: as long as typing the reply at a chosen speed would take (characters per second, with Slow typist, Typist and Fast presets), kept between an **at least** and an **at most** number of seconds.

  The first part's delay counts from when the reply began, so a slow model is not made slower: a reply that took longer to write than its delay appears as soon as it is finished. **Split long replies by paragraph** delivers a long reply as one bubble per paragraph (never splitting a code block), each after its own delay, like a messaging app; a paragraph can arrive while the model is still writing the next. The reply is still requested at full speed and saved as it streams, so nothing is lost if Anvil closes; **Show all**, **Stop** and `Esc` show everything at once. Stats, errors and the message actions appear with the last part. Delivery can be set per chat, per folder, in a preset and as an app default; the **Roleplay and story** preset uses it by default (typing speed of 40 characters a second, 1.5 to 10 seconds, by paragraph).
- **Suggested replies**: with **Suggest replies** on, Anvil asks the model for replies after each answer and shows them as buttons above the message box. Clicking one puts it in the message box to edit, or sends it straight away with **Send on click**; with Send on click on, the pencil on each chip puts it in the box to edit instead. **More** asks for more, different from the ones shown (they are added, up to 16 on a reply); the refresh button replaces them and the cross hides them. The suggestions are stored on the reply, so they are still there when the chat is opened again.
  - Options, per chat, per folder, in a preset or as app defaults: **how many** (2 to 8, default 3), **length** (short phrases, full sentences, or mixed), **style** (varied: a follow-up question, going deeper, a change of direction; questions; requests and decisions; or **in character**, your side of a story or roleplay: what you say or do next), and an optional instruction in your own words (up to 500 characters, for example "answer as my character, Mara"). The Roleplay and story preset asks for four mixed-length replies in character.
  - How it asks: a second, short request (thinking off, a token budget that grows with the count and length, the system prompt and the last six messages as plain text) that asks for JSON `{"suggestions": [...]}`, with the engine's JSON schema mode (`response_format` of type `json_schema` with `maxItems` set to the count, which LM Studio, llama.cpp, llama-swap, Ollama and vLLM accept). An engine that refuses the field with an HTTP 4xx is asked again without it. More sends the suggestions already shown, so the model avoids them.
  - The answer is read tolerantly: thinking blocks, code fences and text around the JSON are ignored, a bare array or a numbered or bulleted list is accepted, items are trimmed, de-duplicated (also against the ones already shown) and capped at the count asked for and 200 characters. When nothing usable comes back, no suggestions are shown and the reply is untouched.
  - It never blocks the reply: it starts only after the reply finished (not after an error or Stop), runs as its own cancelable job, and is cancelled when you send, regenerate, switch chats or press Cancel.
  - Asking the model for the reply and the suggestions in one structured answer was considered and left out: a streamed JSON reply cannot be shown or paced cleanly as Markdown.
- **Presets** ("setups"): one click sets a chat's system prompt, temperature and top P, thinking, max tokens, a context hint, delivery and the reading pace, suggested replies and their options, and tools on or off. Pick one on a new chat (Start from a setup) or in chat settings, Setup. Applying a preset replaces what it sets and resets what it leaves out, so presets do not pile up; the engine, model, history, memories, avatars and chosen tool servers are kept. Changing any of those settings afterwards marks the chat "Changed from a preset".
  - Built-in: Quick chat, Thoughtful (thinking on), Roleplay and story (whole messages after a typing delay, by paragraph, and in-character suggested replies), Coding helper, Study buddy (fast reader pace and suggested replies) and Brainstorm.
  - **Save as preset** stores the current chat's setup under a name. **Manage presets** lists them: use, edit or delete your own, copy a built-in to change it, hide built-ins and restore them (like the built-in default profiles). The same dialog holds the app defaults: delivery, reading pace, suggested replies and their options for chats that do not say, Send on click, and a preset new chats start from.
  - The context hint is only a hint: the engine decides what is loaded. When the loaded context is smaller, the Context card says so.

![A chat set up from the story preset](screenshots/chat-setup-light.png)

![Managing presets and the app defaults](screenshots/chat-presets-light.png)

## Context and the prompt cache

A slow model spends much of its wait reading the prompt, and with a long chat that is mostly the history. Engines such as llama.cpp keep the last prompt in a cache and only read what is new, but only while the start of the prompt stays exactly the same.

- **Stable start**: when a conversation no longer fits, Chat does not drop one old message per turn (which would change the start every turn and throw the cache away). It cuts at fixed points, about 40% of the budget apart, counted from the first message. Between cuts the start of what is sent stays byte-identical, so each turn reads only the new messages. A long test conversation changed its start 8 times in 40 turns instead of on almost every turn. A fixed **history** count (send the last N messages) is your explicit choice and still slides one message at a time.
- **Context line** under every reply: the prompt as the engine counted it, how much came from its cache, and how long it took to read (llama.cpp `timings.cache_n` and `prompt_ms`, or OpenAI-style `usage.prompt_tokens_details.cached_tokens`), for example "Prompt 4,100 tokens, 3,900 from cache (95%), read in 0.21 s". Opened, it lists Anvil's estimate of what filled the context: system prompt, memories, tool descriptions, earlier messages, this message, and how many older messages were left out. When most of a long prompt was read again it says so: the start changed (a cut, an edited system prompt or memory, a chat template that rewrites earlier turns) or the engine keeps no cache.
- **Tool descriptions** are sent compacted: JSON Schema `$schema`, `$id`, `$comment`, `examples` and display `title`s are removed before the tools go to the model (names, types, enums, required fields and descriptions stay). The tool run reports their estimated size on the context line, and with many tools or skills only the ones a step needs are sent in full ([tool loadout and skills on demand](TOOLS.md#token-efficiency-tool-loadout-and-skills-on-demand)).

## Tools

A chat can call MCP tools (web search, fetch, files, git, memory and more) enabled on the Tools page: turn them on in the chat's settings, tick the servers and optionally a skill. Tool calls show inline in the reply with Allow and Deny for anything that writes, runs code or leaves the PC. How it works and its safety rules: [TOOLS.md](TOOLS.md#chat).

## Keyboard

| Keys | Does |
|---|---|
| `Enter` / `Shift+Enter` | Send / new line |
| `Up` (empty message box) | Edit your last message |
| `Esc` | Stop the reply being written, or show the rest of a reply shown at a reading pace or delivered after a delay |
| `Ctrl+Shift+O` | New chat |
| `Ctrl+Shift+F` | Search chats |
| `Ctrl+Shift+G` | Regenerate the last reply |
| `Ctrl+Shift+S` | Show or hide chat settings |
| `Ctrl+Shift+M` | Focus mode |

## Where it is stored

Everything is under the Anvil home (see [PRIVACY-AND-SAFETY.md](PRIVACY-AND-SAFETY.md)):

- `chats/<id>.json`: one conversation, with its messages, attachments (images embedded) and its own settings.
- `chats/_library.json`: folders, memories and the app's avatars.
- `chats/_presets.json`: your presets, the hidden built-in presets and the app defaults for Chat (delivery, reading pace, suggested replies and their options, Send on click, the new-chat preset). Checked when stored (names, ranges of temperature, top P, pace and delivery delays, suggestion counts, thinking values); a broken file is an error and is never emptied.

The open chat, focus mode, which header controls show and whether the settings panel is open are remembered in the app's local storage (`anvil.chat.*`), per PC.

A file that does not parse is skipped in the list and left untouched on disk. Deleting a folder keeps its chats (they move to Other chats) and its memories (they become global, switched off).

## Export and import

- One chat or all of them, as Markdown (readable) or JSON (`anvil-chats/1`, with folders and memories), to `exports/` in the Anvil home. Memories also export as Markdown on their own.
- Import takes an `anvil-chats/1` file or a single exported chat. It never overwrites: a chat whose id already exists gets a new id, and folders and memories that already exist are kept as they are.

## Code

- Storage, export and import: `crates/anvil-core/src/chats.rs` (with tests).
- Content parts and the model capability probe: `crates/anvil-core/src/chat.rs`.
- Commands: `chats_*`, `chat_*` and `chat_stream` in `src-tauri/src/commands.rs`; `chatApi` in `src/lib/api.ts`.
- What is sent (settings resolution, memories, history trimming, token estimate): `src/lib/chatPrompt.ts` (with tests).
- Titles, model labels, hard line breaks, avatars and remembered layout: `src/lib/chatView.ts` (with tests); titles and avatars on the Rust side in `chats.rs` (`display_title`, `clean_model_title`, `validate_avatar`).
- Presets, their validation and the app defaults: `crates/anvil-core/src/chat_presets.rs` (with tests; `ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core chat_presets` refreshes `src/test/chat-presets-fixture.json`). Suggested replies (instruction from the options, request, JSON schema, tolerant parsing, retry without the schema): `crates/anvil-core/src/chat_suggest.rs` (with tests). Delivery and suggestion options and their ranges: `Delivery` and `SuggestOptions` in `crates/anvil-core/src/chats.rs`. Commands: `chat_presets`, `chat_preset_save`, `chat_preset_delete`, `chat_presets_restore`, `chat_defaults_save`, `chat_suggest`.
- Reading pace: `src/lib/chatPace.ts` and `src/components/chat/usePacedText.ts`; whole-message delivery (delays, paragraph split, schedule): `src/lib/chatDelivery.ts` and `src/components/chat/useDelivery.ts`; presets and the settings they resolve: `src/lib/chatPresets.ts` (all with tests). UI tests: `src/pages/ChatPresets.test.tsx`.
- A folder to ask about: `crates/anvil-core/src/source_folder.rs`, `src-tauri/src/source_run.rs`, `src/lib/sourceFolder.ts` and `src/components/chat/SourceFolder.tsx`.
- UI: `src/pages/Chat.tsx` and `src/components/chat/` (`ReplySuggestions.tsx`, `ChatPresets.tsx`).

Markdown uses `react-markdown` with `remark-gfm`, `rehype-sanitize` (GitHub's allow-list) and `rehype-highlight` (highlight.js grammars, highlighting runs after sanitizing).
