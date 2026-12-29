import type { ReactNode } from "react";
import { useLang } from "../../lib/i18n";

/** Marks a part that is not translated yet, so screen readers read it with an English voice. */
export function InEnglish({ children }: { children: ReactNode }) {
  return useLang() === "en" ? <>{children}</> : <div lang="en" style={{ display: "contents" }}>{children}</div>;
}
