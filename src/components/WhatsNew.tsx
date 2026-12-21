// Release notes in the app: the "New in this release" list before an update installs
// (Settings > About) and once after Anvil starts as a new version.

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
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!version || !notes) return;
    const seen = readSeen();
    if (seen === version) return;
    if (seen === null && !usedBefore()) {
      writeSeen(version);
      return;
    }
    setShow(true);
  }, [version, notes]);
  if (!show || !version || !notes) return null;
  const dismiss = () => {
    writeSeen(version);
    setShow(false);
  };
  return (
    <Notice tone="success">
      <strong>Anvil updated to v{version}.</strong>{" "}
      <button type="button" className="link-button" onClick={dismiss}>Dismiss</button>
      <details className="whats-new" open>
        <summary>What's new</summary>
        <ReleaseNotes text={notes} />
      </details>
    </Notice>
  );
}
