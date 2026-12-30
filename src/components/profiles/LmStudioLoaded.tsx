// LM Studio already holds this profile's model with other settings (loaded from LM Studio
// itself, or before the profile changed): say which differ and offer "Reload with this
// profile", which unloads LM Studio's copies and loads the model the way Start does.
import { useEffect, useState } from "react";
import { effectiveApi, type LmStudioLoaded as Loaded, type Profile } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Button, Notice } from "../ui";
import { rich, t } from "../../lib/i18n";

export function LmStudioLoaded({ profile, refreshKey }: { profile: Profile; refreshKey?: unknown }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ ok: boolean; text: string } | null>(null);
  const [checks, setChecks] = useState(0);
  const key = JSON.stringify([profile, refreshKey, checks]);

  useEffect(() => {
    let alive = true;
    const item = window.setTimeout(() => {
      effectiveApi
        .lmstudioLoaded(profile)
        .then((l) => { if (alive) setLoaded(l); })
        .catch(() => { if (alive) setLoaded(null); });
    }, 300);
    return () => { alive = false; window.clearTimeout(item); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  async function reload() {
    setBusy(true);
    setDone(null);
    try {
      const s = await effectiveApi.reload({ key: null, profile });
      setDone({ ok: true, text: s.note ?? t("Loaded again with this profile.") });
      setChecks((n) => n + 1);
    } catch (e) {
      setDone({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  const differs = loaded?.differs ?? [];
  if (differs.length === 0) {
    return done ? <Notice tone={done.ok ? "success" : "error"}>{done.ok ? done.text : t("Reload failed: {text}", { text: done.text })}</Notice> : null;
  }
  return (
    <Notice tone="warn">
      <div className="stack" style={{ gap: 8 }}>
        <span>
          {rich("LM Studio has {model} loaded with other settings: {differs}.", { model: <strong>{profile.model}</strong>, differs: differs.join("; ") })}
        </span>
        {done && !done.ok && <span className="small">{t("Reload failed: {text}", { text: done.text })}</span>}
        <div className="row" style={{ gap: 8 }}>
          <Button size="sm" icon="refresh" onClick={() => void reload()} loading={busy} disabled={busy}>
            {t("Reload with this profile")}
          </Button>
          <span className="small muted">{t("Unloads it from LM Studio and loads it again with these settings.")}</span>
        </div>
      </div>
    </Notice>
  );
}
