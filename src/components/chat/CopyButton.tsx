import { t } from "../../lib/i18n";
import { useState } from "react";
import { writeRich, type RichCopy } from "../../lib/richCopy";
import { Icon } from "../ui";

/** Copies text to the clipboard and says so for a moment. With `rich`, what it returns is copied
 *  with its formatting; `text` is for when it returns null. */
export function CopyButton({ text, rich, label = t("Copy"), title, className }: { text: string; rich?: () => RichCopy | null; label?: string; title?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={className ?? "md-copy"}
      aria-label={done ? t("Copied") : label}
      title={done ? t("Copied") : title ?? label}
      onClick={() => {
        const shown = rich?.();
        void (shown ? writeRich(shown) : navigator.clipboard?.writeText(text))?.then(() => {
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        }).catch(() => undefined);
      }}
    >
      <Icon name={done ? "check" : "copy"} size={13} />
      <span>{done ? t("Copied") : label}</span>
    </button>
  );
}
