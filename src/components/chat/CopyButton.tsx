import { t } from "../../lib/i18n";
import { useState } from "react";
import { Icon } from "../ui";

/** Copies text to the clipboard and says so for a moment. */
export function CopyButton({ text, label = t("Copy"), className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={className ?? "md-copy"}
      aria-label={done ? t("Copied") : label}
      title={done ? t("Copied") : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      <Icon name={done ? "check" : "copy"} size={13} />
      <span>{done ? t("Copied") : label}</span>
    </button>
  );
}
