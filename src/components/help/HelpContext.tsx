import { createContext, useContext } from "react";

/** App-wide help actions. The shell provides them; outside it (page tests) they are absent. */
export interface HelpActions {
  /** Open the glossary drawer at an entry, or the Glossary page when no id is given. */
  openGlossary?: (id?: string) => void;
  openPalette?: () => void;
  openShortcuts?: () => void;
  openOnboarding?: () => void;
}

export const HelpContext = createContext<HelpActions>({});

export function useHelp(): HelpActions {
  return useContext(HelpContext);
}
