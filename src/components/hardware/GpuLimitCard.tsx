import { useEffect, useState } from "react";
import { appuxApi, type GpuLimit } from "../../lib/api";
import { Badge, Button, Card, CardHeader, Icon, Modal, Notice } from "../ui";
import { ForNewcomers } from "../../lib/experience";
import { checkLimit, gbText, raiseCommand } from "./gpuLimit";
import { msg, rich, t } from "../../lib/i18n";

const SOURCE_TEXT: Record<GpuLimit["source"], string> = {
  metal: msg("read from Metal"),
  sysctl: msg("set with iogpu.wired_limit_mb"),
  estimate: msg("estimated from RAM"),
};

function CommandLine({ command, label }: { command: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="cmd-row">
      <code className="cmd" aria-label={label}>{command}</code>
      <Button
        size="sm"
        variant="ghost"
        icon={copied ? "check" : "copy"}
        aria-label={t("Copy: {label}", { label })}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(command);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? t("Copied") : t("Copy")}
      </Button>
    </div>
  );
}

function RaiseSheet({ limit, onClose }: { limit: GpuLimit; onClose: () => void }) {
  const [gb, setGb] = useState(String(((limit.suggested_mb ?? limit.current_mb) / 1024).toFixed(0)));
  const value = Number(gb);
  const check = checkLimit(value, limit.ram_mb, limit.current_mb);
  const command = check.level === "invalid" ? null : raiseCommand(value);
  return (
    <Modal title={t("Raise the GPU memory limit")} onClose={onClose} width={640} footer={<Button onClick={onClose}>{t("Close")}</Button>}>
      <div className="stack">
        <p className="small">
          {t("macOS lets the GPU use {current_mb} of this Mac's {ram_mb}. Raising the limit lets larger models run fully on the GPU. Anvil does not run this command: copy it into Terminal, which asks for your password.", { current_mb: gbText(limit.current_mb), ram_mb: gbText(limit.ram_mb) })}
        </p>
        <label className="gpu-limit-input">
          {t("New limit (GB)")}
          <input type="number" min={1} max={Math.floor(limit.ram_mb / 1024) - 1} step={1} value={gb} onChange={(e) => setGb(e.target.value)} />
          {limit.suggested_mb != null && <span className="small subtle">{t("Suggested for this Mac: {suggested_mb}", { suggested_mb: gbText(limit.suggested_mb) })}</span>}
        </label>
        <Notice tone={check.level === "ok" ? "info" : check.level === "warn" ? "warn" : "error"}>{check.message}</Notice>
        {command && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="small subtle">{t("Raise it (until the next restart):")}</span>
            <CommandLine command={command} label={t("Raise the GPU memory limit")} />
          </div>
        )}
        <div className="stack" style={{ gap: 6 }}>
          <span className="small subtle">{t("Go back to the macOS default:")}</span>
          <CommandLine command={limit.reset_command} label={t("Reset the GPU memory limit")} />
          <span className="small subtle">{t("Check the setting (0 means the default):")}</span>
          <CommandLine command={limit.check_command} label={t("Check the GPU memory limit")} />
        </div>
        <Notice tone="warn">
          <strong>{t("Before you raise it")}</strong>
          <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            <li>{t("Too high freezes the Mac: stutter, beachballs, and at worst a kernel panic and a forced restart that loses unsaved work.")}</li>
            <li>{t("It adds no memory. The GPU takes more of the same RAM, so every other app gets less. Close browsers and heavy apps first.")}</li>
            <li>{t("Leave about 8 GB, or 20 to 25% of RAM, for macOS. If Memory Pressure turns yellow or red, or swap grows, the model is too big.")}</li>
            <li>{t("It resets when the Mac restarts. To undo it sooner, run the reset command above.")}</li>
            <li>{t("Engines read the limit when they load a model: reload the model (or restart the engine) afterwards.")}</li>
            <li>{t("Apple does not document this setting (macOS 14 and later); an update can change it. Some apps, LM Studio among them, keep their own size cap.")}</li>
          </ul>
        </Notice>
      </div>
    </Modal>
  );
}

/** The GPU memory limit of a Mac with Apple Silicon; renders nothing on other systems. */
export default function GpuLimitCard() {
  const [limit, setLimit] = useState<GpuLimit | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => appuxApi.gpuLimit())
      .then((l) => { if (!cancelled) setLimit(l ?? null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (!limit) return null;
  const raised = (limit.sysctl_mb ?? 0) > 0;
  const keyMissing = limit.sysctl_mb == null;
  return (
    <Card className="gpu-limit" aria-label={t("GPU memory limit")}>
      <CardHeader
        title={t("GPU memory limit")}
        icon={<span className="stat-icon"><Icon name="memory" size={16} /></span>}
        actions={raised ? <Badge tone="warn" dot>{t("Raised until restart")}</Badge> : <Badge>{t("macOS default")}</Badge>}
      />
      <p className="small">
        {rich("The GPU may use {current_mb} of {ram_mb} ({source_text}).", { current_mb: <strong className="num">{gbText(limit.current_mb)}</strong>, ram_mb: <span className="num">{gbText(limit.ram_mb)}</span>, source_text: t(SOURCE_TEXT[limit.source]) })}
        <ForNewcomers basic>{" "}{t("Models larger than that run partly from system memory, which is much slower.")}</ForNewcomers>
      </p>
      {keyMissing ? (
        <p className="small muted">{rich("This macOS has no {iogpu} setting (it needs macOS 14 or later), so Anvil has no command to offer.", { iogpu: <code className="mono">iogpu.wired_limit_mb</code> })}</p>
      ) : limit.suggested_mb == null ? (
        <p className="small muted">
          {limit.ram_mb <= 8704 ? t("On a Mac with 8 GB, raising the limit is not advised: macOS needs the rest.") : t("The limit already leaves what Anvil suggests for macOS; raising it further is not advised.")}
        </p>
      ) : null}
      <div className="row" style={{ gap: 8 }}>
        {!keyMissing && (
          <Button icon="zap" onClick={() => setOpen(true)}>
            {limit.suggested_mb != null ? t("Raise for large models (to {suggested_mb})", { suggested_mb: gbText(limit.suggested_mb) }) : t("Commands and warnings")}
          </Button>
        )}
        <span className="small subtle">{t("Resets at restart.")}</span>
      </div>
      {open && <RaiseSheet limit={limit} onClose={() => setOpen(false)} />}
    </Card>
  );
}
