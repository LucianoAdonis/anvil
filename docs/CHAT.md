# Chat

The Chat page is a local chat app for whatever engine is running: LM Studio, llama.cpp, Ollama, Strata or any OpenAI-compatible server Anvil finds. There is no account and no cloud. The only requests Chat makes go to the engine you pick.

![A Markdown reply with a table and a code block](screenshots/chat-conversation-light.png)

## What it does

- **Markdown replies**: headings, lists, tables, task lists, code blocks with syntax highlighting and a Copy button. Links open in your system browser when you click them. Replies never run HTML (it is shown as text, then sanitized) and never load images: an image in a reply shows as its description, because loading it would be a request to another server.
- **Your own messages** render as Markdown too, with your line breaks kept (a single Enter is a new line, not a joined paragraph) and code in backticks or fences shown as code.
- **Many chats**: a list with search (titles and message text), pin, rename (from the menu, by double-clicking a chat, or by clicking the title above the conversation), move to a folder, export and delete. Chats are saved as you go.
- **Titles**: a new chat is named after its first message (first line, at most 60 characters). **Name with the model** (in the chat's ... menu) asks the loaded model for a short title, with thinking off; its answer is cleaned (quotes, a "Title:" prefix and thinking blocks removed) and never accepted when it looks like a file path. Chats that older builds named after the model's file path are shown as the model's short name (`C:\models\Qwen3-8B-Q4_K_M.gguf` shows as `Qwen3-8B-Q4_K_M`), and their first message renames them.
- **Delete**: a chat from its trash button in the list (on hover), its menu, or the trash button above the conversation; every chat in a folder from the folder's ... menu (the folder and its memories stay); one message or reply from its Delete action. Chats ask first; every delete shows an **Undo** for a few seconds that stores exactly what was removed again.
- **Picks up where you left off**: the chat you had open is opened again when you come back to Chat or restart Anvil. Chat stays loaded while you visit other pages, so a reply keeps streaming; while it streams it is saved every few seconds, so closing Anvil mid-reply keeps what was written (a reply cut off before any text is marked as interrupted, with Regenerate).
- **Avatars**: yours and the assistant's, under Folders and memories, Avatars: the built-in icon, two initials or an emoji on a colour, or a picture (shrunk to 128 px and stored embedded in `chats/_library.json`, never as a path or link). A chat can use its own in its settings, Appearance.
- **Focus mode**: the Focus button or `Ctrl+Shift+M` hides the chat list, the settings panel, the page header and the engine and model pickers, leaving the conversation centred. The ... menu next to Focus hides individual header controls (engine picker, model picker, Folders and memories, Chat settings). Both are remembered on this PC, as is whether the settings panel is open.
- **Folders**: group chats and give them a default system prompt, model, thinking state, temperature and max tokens. A chat can override each one; an empty field inherits.
- **Memories**: short notes you write ("I use Windows 11 and PowerShell"), for all chats or for one folder. Switched on, they are appended to the system prompt. Each chat can turn memories off.
- **Per-chat settings**: engine and model, max tokens per reply, how much history to send, temperature, thinking and the system prompt. The Context card shows the model's loaded context (asked of the engine), an estimate of what the next request uses (about four characters per token, plus a fixed cost per image) and a warning when the conversation no longer fits; the oldest messages are then left out, and the newest message is always sent.
- **Attachments**: images (PNG, JPEG, WebP, GIF, up to 12 MB) by drag and drop, paste or the paperclip, sent as OpenAI-style content parts with `data:` URLs; text files (up to 512 KB) are sent as context in fenced blocks. Anvil asks the engine whether the model reads images (LM Studio's model `type`, llama.cpp's `/props`, Ollama's `/api/show`, otherwise a guess from the name) and blocks sending an image to a model the engine reports as text only.
- **No dead end**: with no engine running, Chat lists your profiles with a Start button; with an engine but no model loaded, it offers to load one (LM Studio) or to pick one that loads on the first message (Ollama, llama-swap).
- **Comfort**: stop, regenerate, edit and resend (from any of your messages), copy, a speed readout on every reply (tokens per second, time to first token, tokens, total time), a composer that stays at the bottom, and a layout that folds the settings panel and then the chat list away in narrow windows.

![Per-chat settings with the context budget](screenshots/chat-settings-light.png)

![Folders and memories](screenshots/chat-library-light.png)

![Focus mode: only the conversation](screenshots/chat-focus-light.png)

![Avatars](screenshots/chat-avatars-light.png)

## Tools

A chat can call MCP tools (web search, fetch, files, git, memory and more) enabled on the Tools page: turn them on in the chat's settings, tick the servers and optionally a skill. Tool calls show inline in the reply with Allow and Deny for anything that writes, runs code or leaves the PC. How it works and its safety rules: [TOOLS.md](TOOLS.md#chat).

## Keyboard

| Keys | Does |
|---|---|
| `Enter` / `Shift+Enter` | Send / new line |
| `Up` (empty message box) | Edit your last message |
| `Esc` | Stop the reply being written |
| `Ctrl+Shift+O` | New chat |
| `Ctrl+Shift+F` | Search chats |
| `Ctrl+Shift+G` | Regenerate the last reply |
| `Ctrl+Shift+S` | Show or hide chat settings |
| `Ctrl+Shift+M` | Focus mode |

## Where it is stored

Everything is under the Anvil home (see [PRIVACY-AND-SAFETY.md](PRIVACY-AND-SAFETY.md)):

- `chats/<id>.json`: one conversation, with its messages, attachments (images embedded) and its own settings.
- `chats/_library.json`: folders, memories and the app's avatars.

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
- UI: `src/pages/Chat.tsx` and `src/components/chat/`.

Markdown uses `react-markdown` with `remark-gfm`, `rehype-sanitize` (GitHub's allow-list) and `rehype-highlight` (highlight.js grammars, highlighting runs after sanitizing).
