import { useState } from "react";
import { Select } from "../ui";
import { t } from "../../lib/i18n";

const KEY = "anvil.community.read.v1";
export type ReadMode = "live" | "manual" | "bundled";

function initial(): ReadMode {
  try {
    const value = localStorage.getItem(KEY);
    return value === "live" || value === "bundled" ? value : "manual";
  } catch {
    return "bundled";
  }
}

/** Device-only reading preference, independent of opt-in result sharing. */
export function useReadMode() {
  const [mode, setMode] = useState(initial);
  const [failed, setFailed] = useState(false);
  function change(value: ReadMode) {
    setMode(value);
    try {
      localStorage.setItem(KEY, value);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return { mode, change, failed };
}

export default function AccessMode({ mode, change, failed }: ReturnType<typeof useReadMode>) {
  return (
    <div>
      <Select label={t("Community page access")} value={mode} onChange={(e) => change(e.target.value as ReadMode)}>
        <option value="live">{t("Fetch shared results automatically")}</option>
        <option value="manual">{t("Only fetch when I ask")}</option>
        <option value="bundled">{t("Bundled reports only")}</option>
      </Select>
      <div className="small subtle">
        {t("{value} Applies immediately on this device.", { value: mode === "bundled"
          ? t("Opening Community makes no server request.")
          : mode === "manual"
            ? t("Review the filters before contacting the server.")
            : t("Community contacts the configured server when opened or filtered.") })}
      </div>
      {failed && <p role="alert">{t("Could not save this preference. It only applies on this page.")}</p>}
    </div>
  );
}
