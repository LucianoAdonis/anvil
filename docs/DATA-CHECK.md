# Check local records before a backup

In **Settings → Backup and transfer**, expand **Check saved data before a backup**. Choose **Check saved data**. The desktop app reads the current files. Nothing is uploaded or changed by the check. The summary contains counts and byte sizes. **Copy counts as JSON** copies only those totals and issue codes.

The transfer tool covers profiles and settings. Keep separate private copies of the results and chat folders if you want the same history on a new machine. Protect those copies as carefully as the originals. Chats can include attachments and personal information.

## What to check

- Review both the current settings file and its optional previous copy. A previous copy can help if the current file is damaged. Starting the normal app may already have run settings recovery.
- Check unreadable profiles, duplicate names and mismatches between filenames and names inside profiles. A readable profile can still refer to a missing model.
- Keep each repeat with its original result. A missing, unreadable or skipped original can leave a repeat unresolved. A cycle indicates a set of links that can never reach an original.
- Keep the chat library with its conversations. It contains folder definitions and memories. When the library cannot be read, checks for missing folders are inconclusive.
- An empty folder can be healthy. Use the totals to compare with what you expect. Quit processes that are writing data before a final check or copy. The scan reads files sequentially.

## Script a check

Run the CLI against the same Anvil data folder before starting the app. The command never initializes a missing folder or runs settings recovery.

```sh
anvil audit --json --gate
```

JSON goes to standard output. With `--gate`, a missing home, skipped item or any finding returns a nonzero status. Without it you can inspect the report without failing a backup job. Use `anvil audit` for a readable summary.

The scan covers the two settings files, TOML profiles, JSON results, chats and chat library. Other chat metadata, including presets, is excluded. It skips symbolic links and unexpected file types. Limits are 32 MiB per record, 512 MiB in total and 20,000 directory entries per folder. A limit means partial coverage. The command does not verify the contents of a backup, model weights, installed engines or logs.
