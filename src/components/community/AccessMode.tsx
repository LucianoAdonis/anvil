import { useState } from "react";
import { Select } from "../ui";

const KEY = "anvil.community.read.v1";
export type ReadMode = "live" | "manual" | "bundled";

function initial(): ReadMode {
  try {
    const value = localStorage.getItem(KEY);
    return value === "manual" || value === "bundled" ? value : "live";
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
      <Select label="Community page access" value={mode} onChange={(e) => change(e.target.value as ReadMode)}>
        <option value="live">Fetch shared results automatically</option>
        <option value="manual">Only fetch when I ask</option>
        <option value="bundled">Bundled reports only</option>
      </Select>
      <div className="small subtle">
        {mode === "bundled"
          ? "Opening Community makes no server request."
          : mode === "manual"
            ? "Review the filters before contacting the server."
            : "Community contacts the configured server when opened or filtered."}{" "}
        Applies immediately on this device.
      </div>
      {failed && <p role="alert">Could not save this preference. It only applies on this page.</p>}
    </div>
  );
}
