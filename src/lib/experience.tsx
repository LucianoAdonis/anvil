// Experience level: how much Anvil explains. One app-wide source of truth.
//
// Asked once, by the first-run guide (installs that finished the guide before levels existed get
// one small prompt instead), saved in settings (`experience`) and changeable in Settings. Until
// it is answered, a fresh install behaves as "new" and an install that already finished the
// guide behaves as "some".
//
//   new     everything: definitions of basic terms, explainers, help tips, tips and advice.
//   some    no definitions of basic terms (engine, model, GGUF, quantization, context, VRAM);
//           other explanations, help tips and suggestions stay.
//   expert  no explainers, help tips, generic advice or tips button; advanced options and
//           command previews open; numbers without the verdict sentence next to them.
//
// Warnings about this machine's actual state (storage, VRAM nearly full, a crash, a port in
// use) show at every level: never wrap those.
//
// The level is cached in localStorage so the first frame already matches it (an expert never
// sees a flash of beginner content); settings stay the source of truth.
import { msg, t } from "./i18n";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type Experience, type Settings } from "./api";
import { useToast } from "../components/ui/Toast";
import { errorText } from "./format";

export type { Experience };

export const EXPERIENCE_CACHE_KEY = "anvil.experience";

/** The three answers, worded for people who run models locally. */
export const EXPERIENCE_CHOICES: { id: Experience; label: string; short: string; effect: string }[] = [
  { id: "new", label: msg("New to local models"), short: msg("New"), effect: msg("Explains the words and suggests a first engine and model.") },
  { id: "some", label: msg("I use LM Studio or Ollama"), short: msg("Some"), effect: msg("Skips the basics. Keeps suggestions, tips and the ? notes.") },
  { id: "expert", label: msg("I run llama.cpp myself"), short: msg("Expert"), effect: msg("No explanations or tips. Advanced options and commands open, numbers without verdicts.") },
];

/** "new", "some" or "expert"; anything else is null (not answered). */
export function parseExperience(value: unknown): Experience | null {
  return value === "new" || value === "some" || value === "expert" ? value : null;
}

/** The level in effect: the answer, else "new" before the first-run guide and "some" after it
 * (installs that finished the guide before levels existed). */
export function effectiveLevel(chosen: Experience | null | undefined, onboarded: boolean): Experience {
  return chosen ?? (onboarded ? "some" : "new");
}

function readCache(): Experience | null {
  try {
    return parseExperience(window.localStorage.getItem(EXPERIENCE_CACHE_KEY));
  } catch {
    return null;
  }
}

function writeCache(level: Experience) {
  try {
    window.localStorage.setItem(EXPERIENCE_CACHE_KEY, level);
  } catch {
    // Storage can be off; settings still hold the level.
  }
}

/**
 * Save the level and/or the guide state, keeping every other setting. Choosing expert also
 * turns on "Show advanced options by default" (once, when the level changes to expert), so
 * profiles open with raw arguments and the command preview; turning it off later sticks.
 */
export async function saveExperience(patch: { experience?: Experience; onboarded?: boolean; update_checks?: boolean }): Promise<void> {
  const s = await api.settingsGet();
  const next: Settings = { ...s, ...patch };
  if (patch.experience === "expert" && s.experience !== "expert") next.show_advanced = true;
  await api.settingsSave(next);
}

export interface ExperienceState {
  /** The level in effect. */
  level: Experience;
  /** What the user answered; null until they do. */
  chosen: Experience | null;
  /** The first-run guide was finished or skipped. */
  onboarded: boolean;
  /** The level is known (settings answered, or the cached level painted the first frame).
   * Until then explanations stay hidden, so experts never see them flash. */
  ready: boolean;
  /** Definitions of basic terms (engine, model, GGUF, quantization, context, VRAM): "new" only. */
  showBasics: boolean;
  /** Other explanations, long page descriptions and generic advice: "new" and "some". */
  showGuidance: boolean;
  /** The "?" notes next to settings: hidden for experts. */
  showHelpTips: boolean;
  isExpert: boolean;
  /** An install that finished the guide before levels existed: ask once. */
  shouldAsk: boolean;
  /** Apply a level everywhere at once and save it. */
  setLevel: (level: Experience) => Promise<void>;
  /** The guide was finished or skipped, with the level it asked when there is one. */
  finishGuide: (level?: Experience | null, updateChecks?: boolean) => Promise<void>;
  /** Hide the one-time prompt for this session without answering (the guide just closed). */
  deferAsk: () => void;
}

function stateFor(level: Experience, ready: boolean, rest: Pick<ExperienceState, "chosen" | "onboarded" | "shouldAsk" | "setLevel" | "finishGuide" | "deferAsk">): ExperienceState {
  return {
    ...rest,
    level,
    ready,
    showBasics: ready && level === "new",
    showGuidance: ready && level !== "expert",
    showHelpTips: ready && level !== "expert",
    isExpert: level === "expert",
  };
}

function completeGuide(level?: Experience | null, updateChecks?: boolean) {
  return saveExperience({
    onboarded: true,
    ...(level ? { experience: level } : {}),
    ...(updateChecks === undefined ? {} : { update_checks: updateChecks }),
  });
}

// Without a provider (page tests render pages alone) everything shows, as for a newcomer, and
// saving still goes to settings.
const OUTSIDE: ExperienceState = stateFor("new", true, {
  chosen: null,
  onboarded: false,
  shouldAsk: false,
  setLevel: (level) => saveExperience({ experience: level }).catch(() => {}),
  finishGuide: (level, checks) => completeGuide(level, checks).catch(() => {}),
  deferAsk: () => {},
});

const ExperienceContext = createContext<ExperienceState>(OUTSIDE);

export function ExperienceProvider({ children }: { children: ReactNode }) {
  const [cached] = useState<Experience | null>(readCache);
  const [loaded, setLoaded] = useState<{ chosen: Experience | null; onboarded: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const notify = useToast();

  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => api.settingsGet())
      .then((s) => {
        if (cancelled) return;
        const chosen = parseExperience(s?.experience);
        const onboarded = !!s?.onboarded;
        // A level picked before settings answered wins over the stored one.
        setLoaded((prev) => (prev ? { chosen: prev.chosen ?? chosen, onboarded: prev.onboarded || onboarded } : { chosen, onboarded }));
        writeCache(effectiveLevel(chosen, onboarded));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => { cancelled = true; };
  }, []);

  const setLevel = useCallback(async (level: Experience) => {
    setLoaded((prev) => ({ chosen: level, onboarded: prev?.onboarded ?? false }));
    writeCache(level);
    try {
      await saveExperience({ experience: level });
    } catch (e) {
      // It still applies for this session; say it was not kept.
      notify({ title: t("Could not save the experience level"), text: t("It applies until Anvil closes. {why}", { why: errorText(e) }), tone: "bad" });
    }
  }, [notify]);

  const finishGuide = useCallback(async (level?: Experience | null, updateChecks?: boolean) => {
    setDeferred(true);
    try {
      await completeGuide(level, updateChecks);
      setLoaded((prev) => ({ chosen: level ?? prev?.chosen ?? null, onboarded: true }));
      if (level) writeCache(level);
    } catch (e) {
      // Closing still works; the guide may show again next time, and this says why.
      notify({ title: t("Could not save that the guide was finished"), text: t("It may open again next time. {why}", { why: errorText(e) }), tone: "bad" });
    }
  }, [notify]);

  const deferAsk = useCallback(() => setDeferred(true), []);

  const value = useMemo(() => {
    // Before settings answer: the cached level, else nothing is explained yet.
    const level = loaded ? effectiveLevel(loaded.chosen, loaded.onboarded) : cached ?? "some";
    const ready = !!loaded || failed || cached != null;
    return stateFor(level, ready, {
      chosen: loaded?.chosen ?? null,
      onboarded: loaded?.onboarded ?? false,
      shouldAsk: !!loaded && loaded.onboarded && loaded.chosen == null && !deferred,
      setLevel,
      finishGuide,
      deferAsk,
    });
  }, [loaded, failed, cached, deferred, setLevel, finishGuide, deferAsk]);

  return <ExperienceContext.Provider value={value}>{children}</ExperienceContext.Provider>;
}

/** The experience level and what it shows. */
export function useExperience(): ExperienceState {
  return useContext(ExperienceContext);
}

/**
 * An explanation for people new to local models; experts never see it. `basic` marks a
 * definition of a basic term (engine, model, GGUF, quantization, context, VRAM, what a page is
 * for in general terms): newcomers only. Without it, "some" sees it too.
 * Never wrap a warning about this machine's state in it.
 */
export function ForNewcomers({ basic = false, children }: { basic?: boolean; children: ReactNode }) {
  const x = useExperience();
  return (basic ? x.showBasics : x.showGuidance) ? <>{children}</> : null;
}

/** A sentence that sums up numbers shown next to it ("Fits, with room to spare"). Experts read
 * the numbers, so the sentence is hidden for them. */
export function Verdict({ children }: { children: ReactNode }) {
  return useExperience().isExpert ? null : <>{children}</>;
}
