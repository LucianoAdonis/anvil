import { t } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { errorText } from "../../lib/format";
import { CONSOLE_LINES, useLineBuffer } from "../../lib/lineBuffer";
import { useTauriEvent } from "../../lib/useTauriEvent";
import { Button, EmptyState, Select, TextInput } from "../ui";

interface LogRequest {
  key: string;
  pending: string[] | null;
}

/** A log snapshot may already include a prefix of the live events received while it was read. */
function joinLogs(history: string[], pending: string[]) {
  const max = Math.min(history.length, pending.length);
  for (let size = max; size > 0; size--) {
    const start = history.length - size;
    if (history[start] !== pending[0]) continue;
    if (pending.slice(0, size).every((line, i) => history[start + i] === line)) return history.concat(pending.slice(size));
  }
  return history.concat(pending);
}

export function useEngineConsole() {
  const [text, push, reset] = useLineBuffer();
  const [error, setError] = useState("");
  const request = useRef<LogRequest | null>(null);

  useTauriEvent(api.onEngineLog, event => {
    const current = request.current;
    if (!current || current.key !== event.profile) return;
    if (current.pending) {
      current.pending.push(event.line);
      if (current.pending.length > CONSOLE_LINES) current.pending.shift();
    }
    push(event.line);
  });

  async function read(key: string) {
    const mine: LogRequest = { key, pending: [] };
    request.current = mine;
    reset(null);
    setError("");
    try {
      const lines = await api.engineLogs(key);
      if (request.current === mine) reset(joinLogs(lines, mine.pending ?? []));
    } catch (e) {
      if (request.current === mine) setError(errorText(e));
    } finally { mine.pending = null; }
  }
  return { text, error, read };
}

const error = /\b(error|fatal|failed|failure|panic|exception|out of memory|denied|refused)\b/i;
const warn = /\b(warn|warning|deprecated)\b/i;

export function EngineConsole({ text, issue }: { text: string | null; issue: string }) {
  const [frozen, setFrozen] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [level, setLevel] = useState("");
  const [context, setContext] = useState(false);
  const output = useRef<HTMLPreElement>(null);
  const shown = frozen ?? text;
  const lines = shown ? shown.split("\n") : [];
  const needle = search.toLowerCase().trim();
  const hits = lines.map(line => (!needle || line.toLowerCase().includes(needle))
    && (!level || error.test(line) || (level === "issues" && warn.test(line))));
  const count = hits.filter(Boolean).length;
  const filtered = lines.filter((_, i) => hits[i] || (context && (hits[i - 1] || hits[i + 1])));
  useEffect(() => {
    if (output.current && frozen === null && !needle && !level) output.current.scrollTop = output.current.scrollHeight;
  }, [shown, frozen, needle, level]);

  return (
    <div className="stack engine-tools">
      {issue && <p role="alert">{t("Could not read earlier output. {issue} Live messages can still appear.", { issue })}</p>}
      {!shown ? <EmptyState icon="terminal" title={t("Waiting for output")} compact>{t("Lines appear here as the engine prints them.")}</EmptyState> : (
        <>
          <div className="engine-filters">
            <TextInput type="search" label={t("Find in output")} value={search} onChange={e => setSearch(e.target.value)} />
            <Select label={t("Log level")} value={level} onChange={e => setLevel(e.target.value)}>
              <option value="">{t("All output")}</option>
              <option value="issues">{t("Warnings and errors")}</option>
              <option value="errors">{t("Errors only")}</option>
            </Select>
          </div>
          <div className="row">
            <label className="row">
              <input type="checkbox" checked={context} onChange={e => setContext(e.target.checked)} />
              {t("Show surrounding lines")}
            </label>
            <Button size="sm" onClick={() => setFrozen(frozen === null ? text : null)}>
              {frozen === null ? t("Pause display") : t("Resume display")}
            </Button>
            {frozen && frozen !== text && <span className="small">{t("More output is available.")}</span>}
          </div>
          <p className="small subtle">{t("Latest {CONSOLE_LINES} lines. Levels are inferred from keywords. Output may include private details.", { CONSOLE_LINES })}</p>
          <span role="status" className="small">{count ? t("{count} of {lines} lines match", { count, lines: lines.length }) : t("No matching lines.")}</span>
          {count > 0 && <pre className="console" tabIndex={0} ref={output} aria-label={t("Console output")}>{filtered.join("\n")}</pre>}
        </>
      )}
    </div>
  );
}
