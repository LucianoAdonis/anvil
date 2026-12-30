// Dismissible tips and advice banners. A <Tip> renders like a Notice with a close button; what the
// user dismissed is saved in settings (`dismissed_tips`, through appuxApi) so it stays hidden on
// every page and after a restart. The lightbulb in the status bar (TipsButton) lists the tips on
// the current page and every dismissed one, and brings them back.
//
// Tips in use (ids): storage:<title> (Hardware > Storage advice, and the same advice above
// Models > Downloads), builds:note (Your build), optimize:client:<note> (Optimize client notes).
// Experts (src/lib/experience.tsx) see no lightbulb and no `generic` tip (builds:note); advice
// about this machine (storage) and about a config (Optimize) shows at every level.
import { t } from "./i18n";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { appuxApi, type DismissedTip } from "./api";
import { useToast } from "../components/ui/Toast";
import { errorText } from "./format";

export interface TipEntry {
  id: string;
  title: string;
}

interface TipsState {
  dismissed: DismissedTip[];
  /** Tips mounted on the current page, dismissed or not. */
  current: TipEntry[];
  isDismissed: (id: string) => boolean;
  dismiss: (id: string, title: string) => void;
  /** Restore one tip, or every dismissed tip with null. */
  restore: (id: string | null) => void;
  register: (tip: TipEntry) => () => void;
}

const TipsContext = createContext<TipsState | null>(null);

/** A stable id part from free text: lower case, letters and digits, dashes, at most 60 characters. */
export function tipSlug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

export function TipsProvider({ children }: { children: ReactNode }) {
  const [dismissed, setDismissed] = useState<DismissedTip[]>([]);
  const [current, setCurrent] = useState<TipEntry[]>([]);
  const notify = useToast();

  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => appuxApi.tipsDismissed())
      .then((d) => { if (!cancelled && Array.isArray(d)) setDismissed(d); })
      .catch(() => { /* ignore: every tip shows; the failure is in anvil.log */ });
    return () => { cancelled = true; };
  }, []);

  const dismiss = useCallback((id: string, title: string) => {
    // Hide at once; the saved list replaces it when the backend answers.
    setDismissed((d) => [...d.filter((x) => x.id !== id), { id, title }]);
    Promise.resolve()
      .then(() => appuxApi.tipDismiss(id, title))
      .then((d) => { if (Array.isArray(d)) setDismissed(d); })
      .catch((e) => notify({ title: t("Could not save that the tip was dismissed"), text: t("It may show again next time. {why}", { why: errorText(e) }), tone: "bad" }));
  }, [notify]);

  const restore = useCallback((id: string | null) => {
    setDismissed((d) => (id == null ? [] : d.filter((x) => x.id !== id)));
    Promise.resolve()
      .then(() => appuxApi.tipsRestore(id))
      .then((d) => { if (Array.isArray(d)) setDismissed(d); })
      .catch((e) => notify({ title: t("Could not bring the tip back"), text: errorText(e), tone: "bad" }));
  }, [notify]);

  const register = useCallback((tip: TipEntry) => {
    setCurrent((c) => [...c.filter((x) => x.id !== tip.id), tip]);
    return () => setCurrent((c) => c.filter((x) => x.id !== tip.id));
  }, []);

  const value = useMemo<TipsState>(
    () => ({ dismissed, current, isDismissed: (id) => dismissed.some((x) => x.id === id), dismiss, restore, register }),
    [dismissed, current, dismiss, restore, register],
  );
  return <TipsContext.Provider value={value}>{children}</TipsContext.Provider>;
}

/** The tips state, or null outside a TipsProvider (tips then show without a close button). */
export function useTips(): TipsState | null {
  return useContext(TipsContext);
}

/** Register a tip while mounted and say whether it is dismissed. */
export function useTip(id: string, title: string): { dismissed: boolean; dismiss: (() => void) | null } {
  const tips = useTips();
  const register = tips?.register;
  useEffect(() => (register ? register({ id, title }) : undefined), [register, id, title]);
  if (!tips) return { dismissed: false, dismiss: null };
  return { dismissed: tips.isDismissed(id), dismiss: () => tips.dismiss(id, title) };
}
