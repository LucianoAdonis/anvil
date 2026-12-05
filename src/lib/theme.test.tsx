import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("./api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi() };
});

import { api } from "./api";
import { chooseTheme, getTheme, initTheme, nextTheme, parseTheme, setTheme, useTheme } from "./theme";
import { Menu } from "../components/ui";

// A controllable prefers-color-scheme query.
let osDark = false;
const mqListeners = new Set<() => void>();
function setOs(dark: boolean) {
  osDark = dark;
  act(() => mqListeners.forEach((l) => l()));
}

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = vi.fn().mockImplementation(() => ({
    get matches() { return osDark; },
    addEventListener: (_: string, l: () => void) => mqListeners.add(l),
    removeEventListener: (_: string, l: () => void) => mqListeners.delete(l),
  })) as unknown as typeof window.matchMedia;
  initTheme(); // once per file: the OS listener it adds stays for every test
  setTheme("system");
  osDark = false;
});

const root = () => document.documentElement.dataset;

function Probe() {
  const { choice, resolved } = useTheme();
  return <p>{choice}/{resolved}</p>;
}

describe("theme store", () => {
  it("keeps System as the choice and paints the OS theme", () => {
    osDark = true;
    setTheme("system");
    expect(getTheme()).toBe("system");
    expect(root().themeChoice).toBe("system");
    expect(root().theme).toBe("dark");
  });

  it("follows OS changes live while the choice is System, and only then", () => {
    render(<Probe />);
    expect(screen.getByText("system/light")).toBeInTheDocument();
    setOs(true);
    expect(screen.getByText("system/dark")).toBeInTheDocument();
    expect(root().theme).toBe("dark");
    act(() => setTheme("light"));
    setOs(false);
    setOs(true);
    expect(screen.getByText("light/light")).toBeInTheDocument();
    expect(root().theme).toBe("light");
  });

  it("treats unknown or missing values as System", () => {
    expect(parseTheme("")).toBe("system");
    expect(parseTheme(undefined)).toBe("system");
    expect(parseTheme("sepia")).toBe("system");
    expect(parseTheme("dark")).toBe("dark");
  });

  it("cycles system, light, dark for the keyboard shortcut", () => {
    expect([nextTheme("system"), nextTheme("light"), nextTheme("dark")]).toEqual(["light", "dark", "system"]);
  });

  it("saves the choice in settings and caches it for the first frame", async () => {
    await chooseTheme("dark");
    expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ theme: "dark" }));
    expect(localStorage.getItem("anvil.theme")).toBe("dark");
  });
});

describe("single-choice menu", () => {
  it("marks the current entry and does not change it by opening", async () => {
    const pick = vi.fn();
    render(
      <Menu
        label="Theme"
        buttonLabel="System"
        triggerLabel="Theme: System"
        items={[
          { label: "System", checked: true, onSelect: pick },
          { label: "Light", checked: false, onSelect: pick },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Theme: System" }));
    expect(pick).not.toHaveBeenCalled();
    expect(screen.getByRole("menuitemradio", { name: "System" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemradio", { name: "Light" })).toHaveAttribute("aria-checked", "false");
  });
});
