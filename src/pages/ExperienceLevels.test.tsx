// What each experience level sees on real pages, and the Settings control that changes it.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockEngineMoreApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), engineMoreApi: mockEngineMoreApi() };
});

import { api, type Experience, type Settings } from "../lib/api";
import * as f from "../test/fixtures";
import { ExperienceProvider, useExperience } from "../lib/experience";
import SettingsPage from "./Settings";
import Engines from "./Engines";
import Simulator from "./Simulator";

function stored(extra: Partial<Settings>) {
  vi.mocked(api.settingsGet).mockResolvedValue({ ...f.settings, onboarded: true, ...extra });
}

function Level() {
  const x = useExperience();
  return <span data-testid="level" hidden>{x.ready ? x.level : ""}</span>;
}

async function renderAt(level: Experience, page: React.ReactNode) {
  stored({ experience: level });
  render(<ExperienceProvider><Level />{page}</ExperienceProvider>);
  await waitFor(() => expect(screen.getByTestId("level")).toHaveTextContent(level));
}

describe("experience levels on pages", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the engine explainer to newcomers only", async () => {
    await renderAt("new", <Engines />);
    expect(await screen.findByRole("region", { name: /what is an engine/i })).toBeInTheDocument();
  });

  it.each(["some", "expert"] as const)("hides the engine explainer at %s", async (level) => {
    await renderAt(level, <Engines />);
    await screen.findByRole("article", { name: "LM Studio" });
    expect(screen.queryByRole("region", { name: /what is an engine/i })).not.toBeInTheDocument();
  });

  it("keeps the simulator's data for experts and drops the teaching parts", async () => {
    await renderAt("expert", <Simulator />);
    expect(screen.queryByText(/what a model should run at on different macs/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /what does tok\/s feel like/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /what does tok\/s feel like/i })).not.toBeInTheDocument();
    // Where an estimate comes from is data: every engine's note stays, in the method section.
    expect(screen.getByText(/^Baseline: every estimate is computed for llama\.cpp/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /how the estimate works/i })).toBeInTheDocument();
  });
});

describe("Settings: experience level", () => {
  beforeEach(() => vi.clearAllMocks());

  it("offers the three levels, each with what it changes", async () => {
    await renderAt("some", <SettingsPage />);
    const group = await screen.findByRole("group", { name: "Experience level" });
    expect(within(group).getByRole("button", { name: "I use LM Studio or Ollama" })).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getByRole("button", { name: "New to local models" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(/explains the words and suggests a first engine/i)).toBeInTheDocument();
    expect(screen.getByText(/no explanations or tips/i)).toBeInTheDocument();
  });

  it("applies a level at once, saves it, and opens advanced options for experts", async () => {
    await renderAt("some", <SettingsPage />);
    expect(await screen.findByRole("button", { name: /what is port\?/i })).toBeInTheDocument();
    const advanced = screen.getByRole("switch", { name: /show advanced options by default/i }) as HTMLInputElement;
    expect(advanced.checked).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "I run llama.cpp myself" }));
    // No reload: the ? notes go at once.
    expect(screen.queryByRole("button", { name: /what is port\?/i })).not.toBeInTheDocument();
    expect(advanced.checked).toBe(true);
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ experience: "expert", show_advanced: true })));
    // A later Save keeps the level and the guide state instead of the copy loaded with the page.
    vi.mocked(api.settingsSave).mockClear();
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ experience: "expert", onboarded: true, show_advanced: true })));
  });
});
