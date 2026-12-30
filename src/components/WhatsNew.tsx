// Release notes in the app: the "New in this release" list before an update installs
// (Settings > About) and once after Anvil starts as a new version.

import { t } from "../lib/i18n";
import { lazy, Suspense, useEffect, useState } from "react";
import { Notice } from "./ui";
import { BUNDLED_WHATS_NEW, readSeen, writeSeen } from "../lib/releaseNotes";

// Loaded on demand like Chat's, so the start-up bundle stays small.
const Markdown = lazy(() => import("./chat/Markdown"));

/** Keys only an earlier copy of Anvil leaves behind: someone who updated, not a first start. */
const EARLIER_USE_KEYS = ["anvil.experience", "anvil.theme", "anvil.dashboard.hidden", "anvil.chat.last"];

function usedBefore(): boolean {
  try {
    return EARLIER_USE_KEYS.some((k) => window.localStorage.getItem(k) !== null);
  } catch {
    return false;
  }
}

export function ReleaseNotes({ text }: { text: string }) {
  return (
    <div className="release-notes small">
      <Suspense fallback={<pre className="small">{text}</pre>}>
        <Markdown text={text} />
      </Suspense>
    </div>
  );
}

/** Shown once after Anvil starts as a new version. A first start records the version silently. */
export function WhatsNewNotice({ version, notes = BUNDLED_WHATS_NEW }: { version: string | null; notes?: string | null }) {
  // Settings can populate the theme and experience caches before app_info resolves.
  // Only keys that existed at mount can belong to an earlier session.
  const [hadEarlierUse] = useState(usedBefore);
  const [expanded, setExpanded] = useState(false);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!version || !notes) return;
    const seen = readSeen();
    if (seen === version) return;
    if (seen === null && !hadEarlierUse) {
      writeSeen(version);
      return;
    }
    setShow(true);
  }, [version, notes, hadEarlierUse]);
  if (!show || !version || !notes) return null;
  const dismiss = () => {
    writeSeen(version);
    setShow(false);
  };
  return (
    <Notice tone="success">
      <div className="row">
        <strong>{t("Anvil updated to v{version}.", { version })}</strong>
        <button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t("What's new")}
        </button>
        <button type="button" className="link-button" onClick={dismiss}>{t("Dismiss")}</button>
      </div>
      {expanded && <ReleaseNotes text={notes} />}
    </Notice>
  );
}
