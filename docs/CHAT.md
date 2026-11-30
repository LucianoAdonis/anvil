# Chat

The Chat page is a local chat app for whatever engine is running: LM Studio, llama.cpp, Ollama, Strata or any OpenAI-compatible server Anvil finds. There is no account and no cloud. The only requests Chat makes go to the engine you pick.

![A Markdown reply with a table and a code block](screenshots/chat-conversation-light.png)

## What it does

- **Markdown replies**: headings, lists, tables, task lists, code blocks with syntax highlighting and a Copy button. Links open in your system browser when you click them. Replies never run HTML (it is shown as text, then sanitized) and never load images: an image in a reply shows as its description, because loading it would be a request to another server.
- **Many chats**: a list with search (titles and message text), pin, rename, move to a folder, export and delete (with a confirmation). Chats are saved as you go.
- **Folders**: group chats and give them a default system prompt, model, thinking state, temperature and max tokens. A chat can override each one; an empty field inherits.
- **Memories**: short notes you write ("I use Windows 11 and PowerShell"), for all chats or for one folder. Switched on, they are appended to the system prompt. Each chat can turn memories off.
- **Per-chat settings**: engine and model, max tokens per reply, how much history to send, temperature, thinking and the system prompt. The Context card shows the model's loaded context (asked of the engine), an estimate of what the next request uses (about four characters per token, plus a fixed cost per image) and a warning when the conversation no longer fits; the oldest messages are then left out, and the newest message is always sent.
- **Attachments**: images (PNG, JPEG, WebP, GIF, up to 12 MB) by drag and drop, paste or the paperclip, sent as OpenAI-style content parts with `data:` URLs; text files (up to 512 KB) are sent as context in fenced blocks. Anvil asks the engine whether the model reads images (LM Studio's model `type`, llama.cpp's `/props`, Ollama's `/api/show`, otherwise a guess from the name) and blocks sending an image to a model the engine reports as text only.
- **No dead end**: with no engine running, Chat lists your profiles with a Start button; with an engine but no model loaded, it offers to load one (LM Studio) or to pick one that loads on the first message (Ollama, llama-swap).
- **Comfort**: stop, regenerate, edit and resend (from any of your messages), copy, a speed readout on every reply (tokens per second, time to first token, tokens, total time), a composer that stays at the bottom, and a layout that folds the settings panel and then the chat list away in narrow windows.

![Per-chat settings with the context budget](screenshots/chat-settings-light.png)

![Folders and memories](screenshots/chat-library-light.png)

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

## Where it is stored

Everything is under the Anvil home (see [PRIVACY-AND-SAFETY.md](PRIVACY-AND-SAFETY.md)):

- `chats/<id>.json`: one conversation, with its messages, attachments (images embedded) and its own settings.
- `chats/_library.json`: folders and memories.

A file that does not parse is skipped in the list and left untouched on disk. Deleting a folder keeps its chats (they move to Other chats) and its memories (they become global, switched off).

## Export and import

- One chat or all of them, as Markdown (readable) or JSON (`anvil-chats/1`, with folders and memories), to `exports/` in the Anvil home. Memories also export as Markdown on their own.
- Import takes an `anvil-chats/1` file or a single exported chat. It never overwrites: a chat whose id already exists gets a new id, and folders and memories that already exist are kept as they are.

## Code

- Storage, export and import: `crates/anvil-core/src/chats.rs` (with tests).
- Content parts and the model capability probe: `crates/anvil-core/src/chat.rs`.
- Commands: `chats_*`, `chat_*` and `chat_stream` in `src-tauri/src/commands.rs`; `chatApi` in `src/lib/api.ts`.
- What is sent (settings resolution, memories, history trimming, token estimate): `src/lib/chatPrompt.ts` (with tests).
- UI: `src/pages/Chat.tsx` and `src/components/chat/`.

Markdown uses `react-markdown` with `remark-gfm`, `rehype-sanitize` (GitHub's allow-list) and `rehype-highlight` (highlight.js grammars, highlighting runs after sanitizing).
