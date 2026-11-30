// Theme: "system" follows the OS, "light" and "dark" force one. Applied through
// document.documentElement.dataset.theme, which styles.css reads.

export type ThemeChoice = "system" | "light" | "dark";
export const THEME_EVENT = "anvil:theme";

export function applyTheme(theme: string) {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  else delete root.dataset.theme;
}

/** Applies the theme and tells any open page (Settings) that it changed. */
export function announceTheme(theme: ThemeChoice) {
  applyTheme(theme);
  window.dispatchEvent(new CustomEvent<ThemeChoice>(THEME_EVENT, { detail: theme }));
}
