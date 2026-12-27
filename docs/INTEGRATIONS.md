# Point a client at a model

Open **Integrations** and choose an engine and model. Choose **Enter manually** to use a different server or model ID. Changing the address also switches to manual entry. Use the server root or its OpenAI base ending in `/v1`. Keep credentials, query parameters and individual request paths out of this field.

## Check the destination

- Expand **Client addresses** to see the OpenAI, Anthropic and Docker base addresses. Anvil derives these locally. Check the client's protocol and the engine build before relying on a route.
- Review the warning when an address leaves loopback or a model is marked as hosted. An engine at a local address can still forward requests elsewhere. HTTP carries requests in plain text.
- **Context** is the per-request window. **Maximum output** reserves room for the reply. Leave it blank for automatic sizing. **Use loaded context** restores the reported window and automatic output budget. Individual examples may request fewer output tokens. The thinking selector describes the requested behavior. Some clients leave the actual setting to the server.
- A typed key stays out of generated settings until you select **Include my key in plain text**. The generated text, clipboard and saved files can then contain that key. Changing the target or closing the settings dialog clears the typed key. Stored engine credentials are represented by placeholders.

## Diagnose current settings

For clients that use environment variables, open **Check existing environment variables**. Paste only the relevant assignments and remove credentials first. Each line may be a name and value joined by `=` or an assignment in the generated shell format. The check runs locally, ignores unrelated lines and reports missing, empty, repeated or differing entries. It never runs commands or evaluates expressions. Key values are never compared. Check the tool's own project and user settings for overrides.

Press **Save to file**, enter a destination and choose **Review file**. This step is read-only. Check the resolved path, action and backup location. A JSON merge lists the affected fields and counts unrelated settings it keeps. Lists are replaced together. If a changed file has comments or ambiguous keys, edit it manually. Files that already match keep their formatting. YAML and source examples replace the whole file.

Only the separate confirmation writes a file. Changing the path or the contents on disk requires another review. The parent folder must already exist. Review is limited to regular UTF-8 files up to 4 MiB. Use a private directory for credentials or backups.

## Recover a previous configuration

**Saved files and recovery** holds paths for this visit to Integrations. Before leaving, keep any recovery instructions you need in a private location. Close the client and keep a copy of later edits. For a changed file, copy the listed backup to the original path. For a new file, move it aside if it is no longer needed. Undo repeated changes in reverse order. Reopen the client and verify its selected provider and model.

The desktop app performs local file review and writing. The browser preview uses sample data and leaves file access disabled.
