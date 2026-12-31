import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("./api", async (orig) => {
  const { mockApi, mockAppuxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("./api")>()), api: mockApi(), appuxApi: mockAppuxApi() };
});

import { api, type Settings } from "./api";
import * as f from "../test/fixtures";
import {
  EXPERIENCE_CACHE_KEY, ExperienceProvider, ForNewcomers, Verdict, effectiveLevel, parseExperience, useExperience,
} from "./experience";
import { HelpTip } from "../components/help/HelpTip";
import { ExperiencePrompt } from "../components/help/ExperiencePrompt";
import { TipsProvider } from "./tips";
import TipsButton from "../components/TipsButton";
import { Tip } from "../components/Tip";

function stored(extra: Partial<Settings>) {
  vi.mocked(api.settingsGet).mockResolvedValue({ ...f.settings, ...extra });
}

/** Shows what the level lets through, by name. */
function Probe() {
  const x = useExperience();
  return (
    <div>
      <button type="button" onClick={() => void x.finishGuide(null, false)}>Finish without checks</button>
      <span data-testid="onboarded">{String(x.onboarded)}</span>
      <span data-testid="level">{x.ready ? x.level : "pending"}</span>
      <ForNewcomers basic><p>Definition of an engine</p></ForNewcomers>
      <ForNewcomers><p>How this page works</p></ForNewcomers>
      <Verdict><p>Fits, with room to spare</p></Verdict>
      <label>Context <HelpTip term="context" /></label>
      <span>Estimate basis <HelpTip title="Basis" always>From two same-machine runs.</HelpTip></span>
      <button type="button" onClick={() => void x.setLevel("expert")}>Make me an expert</button>
    </div>
  );
}

it("does not start the schedules when saving the welcome choice fails", async () => {
  stored({ onboarded: false });
  vi.mocked(api.settingsSave).mockRejectedValueOnce(new Error("read only"));
  renderProbe();
  await screen.findByText("new");
  await userEvent.click(screen.getByText("Finish without checks"));
  expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ update_checks: false }));
  expect(screen.getByTestId("onboarded")).toHaveTextContent("false");
});

function renderProbe() {
  return render(<ExperienceProvider><Probe /></ExperienceProvider>);
}

describe("experience level", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stored({});
  });

  it("reads the stored answer and falls back by guide state", () => {
    expect(parseExperience("expert")).toBe("expert");
    expect(parseExperience("guru")).toBeNull();
    expect(parseExperience(null)).toBeNull();
    expect(effectiveLevel(null, false)).toBe("new");
    expect(effectiveLevel(null, true)).toBe("some");
    expect(effectiveLevel("expert", false)).toBe("expert");
  });

  it("treats a fresh install as new until the guide asks", async () => {
    stored({ onboarded: false });
    renderProbe();
    expect(await screen.findByTestId("level")).toHaveTextContent("new");
    expect(screen.getByText("Definition of an engine")).toBeInTheDocument();
    expect(screen.getByText("How this page works")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /what is context length/i })).toBeInTheDocument();
  });

  it("treats an install that finished the guide before levels as some: no basics, guidance stays", async () => {
    stored({ onboarded: true });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId("level")).toHaveTextContent("some"));
    expect(screen.queryByText("Definition of an engine")).not.toBeInTheDocument();
    expect(screen.getByText("How this page works")).toBeInTheDocument();
    expect(screen.getByText("Fits, with room to spare")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /what is context length/i })).toBeInTheDocument();
  });

  it("shows experts data, not explanations: help tips, explainers and verdicts are gone", async () => {
    stored({ onboarded: true, experience: "expert" });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId("level")).toHaveTextContent("expert"));
    expect(screen.queryByText("Definition of an engine")).not.toBeInTheDocument();
    expect(screen.queryByText("How this page works")).not.toBeInTheDocument();
    expect(screen.queryByText("Fits, with room to spare")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /what is context length/i })).not.toBeInTheDocument();
    // A tip that holds data (where an estimate comes from) stays.
    expect(screen.getByRole("button", { name: /what is basis/i })).toBeInTheDocument();
  });

  it("applies a new level at once and saves it, turning advanced options on for experts", async () => {
    stored({ onboarded: true, experience: "new", show_advanced: false });
    renderProbe();
    expect(await screen.findByText("Definition of an engine")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Make me an expert" }));
    expect(screen.getByTestId("level")).toHaveTextContent("expert");
    expect(screen.queryByText("Definition of an engine")).not.toBeInTheDocument();
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ experience: "expert", show_advanced: true, onboarded: true })));
    expect(window.localStorage.getItem(EXPERIENCE_CACHE_KEY)).toBe("expert");
  });

  it("paints the cached level first, so experts never see beginner content flash", async () => {
    window.localStorage.setItem(EXPERIENCE_CACHE_KEY, "expert");
    let answer: (s: Settings) => void = () => {};
    vi.mocked(api.settingsGet).mockReturnValue(new Promise<Settings>((r) => { answer = r; }));
    renderProbe();
    expect(screen.getByTestId("level")).toHaveTextContent("expert");
    expect(screen.queryByText("How this page works")).not.toBeInTheDocument();
    // Settings stay the source of truth.
    await act(async () => answer({ ...f.settings, onboarded: true, experience: "some" }));
    expect(screen.getByTestId("level")).toHaveTextContent("some");
    expect(screen.getByText("How this page works")).toBeInTheDocument();
  });

  it("explains nothing until the level is known when nothing is cached", async () => {
    let answer: (s: Settings) => void = () => {};
    vi.mocked(api.settingsGet).mockReturnValue(new Promise<Settings>((r) => { answer = r; }));
    renderProbe();
    expect(screen.getByTestId("level")).toHaveTextContent("pending");
    expect(screen.queryByText("How this page works")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /what is context length/i })).not.toBeInTheDocument();
    await act(async () => answer({ ...f.settings, onboarded: false }));
    expect(screen.getByText("Definition of an engine")).toBeInTheDocument();
  });

  it("shows everything outside a provider (pages rendered alone)", () => {
    render(<Probe />);
    expect(screen.getByTestId("level")).toHaveTextContent("new");
    expect(screen.getByText("Definition of an engine")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /what is context length/i })).toBeInTheDocument();
  });

  it("hides the tips lightbulb and generic tips for experts, never advice about this machine", async () => {
    stored({ onboarded: true, experience: "expert" });
    render(
      <ExperienceProvider>
        <TipsProvider>
          <Tip id="storage:keep-models-on-c" title="Keep models on C:">Keep models on C: it is the fastest drive.</Tip>
          <Tip id="builds:note" title="How Your build reads these numbers" generic>Community figures, not promises.</Tip>
          <TipsButton />
        </TipsProvider>
      </ExperienceProvider>,
    );
    await waitFor(() => expect(screen.queryByText(/not promises/)).not.toBeInTheDocument());
    expect(screen.getByText(/fastest drive/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^tips/i })).not.toBeInTheDocument();
  });
});

describe("one-time question for installs from before levels", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks once and applies the answer", async () => {
    stored({ onboarded: true });
    render(<ExperienceProvider><ExperiencePrompt /><Probe /></ExperienceProvider>);
    const ask = await screen.findByRole("region", { name: /how much should anvil explain/i });
    expect(ask).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "I run llama.cpp myself" }));
    expect(screen.queryByRole("region", { name: /how much should anvil explain/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("level")).toHaveTextContent("expert");
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ experience: "expert" })));
  });

  it("keeps some when closed, and saves it so it is not asked again", async () => {
    stored({ onboarded: true });
    render(<ExperienceProvider><ExperiencePrompt /><Probe /></ExperienceProvider>);
    await userEvent.click(await screen.findByRole("button", { name: /close and keep i use lm studio or ollama/i }));
    expect(screen.queryByRole("region", { name: /how much should anvil explain/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("level")).toHaveTextContent("some");
    await waitFor(() => expect(api.settingsSave).toHaveBeenCalledWith(expect.objectContaining({ experience: "some" })));
  });

  it("never asks a fresh install (the guide does) or someone who already answered", async () => {
    stored({ onboarded: false });
    const { unmount } = render(<ExperienceProvider><ExperiencePrompt /><Probe /></ExperienceProvider>);
    await waitFor(() => expect(screen.getByTestId("level")).toHaveTextContent("new"));
    expect(screen.queryByRole("region", { name: /how much should anvil explain/i })).not.toBeInTheDocument();
    unmount();
    stored({ onboarded: true, experience: "some" });
    render(<ExperienceProvider><ExperiencePrompt /><Probe /></ExperienceProvider>);
    await waitFor(() => expect(screen.getByTestId("level")).toHaveTextContent("some"));
    expect(screen.queryByRole("region", { name: /how much should anvil explain/i })).not.toBeInTheDocument();
  });
});
