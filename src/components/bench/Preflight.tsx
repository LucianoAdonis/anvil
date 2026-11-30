import { useCallback, useEffect, useState } from "react";
import { preflightApi, type EngineKind, type Preflight as PreflightData, type PreflightFinding } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Card, CardHeader } from "../ui";
import { HelpTip } from "../help/HelpTip";

const KIND_LABEL: Record<PreflightFinding["kind"], string> = {
  game: "Game",
  llm_server: "Model server",
  browser: "Browser",
  creative: "Creative app",
  capture: "Capture or overlay",
  launcher: "Launcher or chat app",
  other: "App",
};

function gb(bytes: number): string {
  return `${(bytes / 1073741824).toFixed(1)} GB`;
}

// Lists running programs that would skew a benchmark. Anvil never closes anything itself.
export default function Preflight({ engine }: { engine: EngineKind | null }) {
  const [data, setData] = useState<PreflightData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await preflightApi.check(engine));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }, [engine]);

  useEffect(() => {
    void run();
  }, [run]);

  const high = data?.findings.filter((f) => f.impact === "high").length ?? 0;

  return (
    <Card>
      <CardHeader
        title={<>Before you run <HelpTip title="Before you run">Games, browsers with many tabs and other model servers hold GPU memory and GPU time. Close what this list flags for numbers you can compare.</HelpTip></>}
        actions={
          <Button size="sm" icon="refresh" onClick={() => void run()} loading={busy}>
            Check again
          </Button>
        }
      />
      {error && <p className="muted">{error}</p>}
      {data && (
        <>
          <p>
            <Badge tone={high > 0 ? "bad" : data.findings.length > 0 ? "warn" : "ok"} dot>
              {high > 0 ? "Close programs first" : data.findings.length > 0 ? "Minor noise" : "Ready"}
            </Badge>{" "}
            {data.summary}
          </p>
          {data.findings.length > 0 && (
            <ul className="preflight-list">
              {data.findings.map((f) => (
                <li key={f.pid + f.name}>
                  <strong>{f.name}</strong> <Badge tone={f.impact === "high" ? "bad" : "warn"}>{KIND_LABEL[f.kind]}</Badge>
                  <span className="muted num">
                    {" "}
                    {f.vram_bytes != null && f.vram_bytes > 0 ? `${gb(f.vram_bytes)} VRAM, ` : ""}
                    {Math.round(f.cpu_pct)}% CPU, {gb(f.ram_bytes)} RAM
                  </span>
                  <div className="muted">{f.reason}</div>
                </li>
              ))}
            </ul>
          )}
          <p className="muted">Anvil only reports these. Close them yourself if you want a clean test.</p>
        </>
      )}
    </Card>
  );
}
