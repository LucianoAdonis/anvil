import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockEffectiveApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), effectiveApi: mockEffectiveApi() };
});

import { api, effectiveApi, type Applied } from "../../lib/api";
import * as f from "../../test/fixtures";
import { EXPERIENCE_CACHE_KEY, ExperienceProvider } from "../../lib/experience";
import AppliedSettings from "./AppliedSettings";

const llama = f.engineRuns[0];
const external = f.engineRuns[2];

describe("AppliedSettings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("marks a mismatch while collapsed and lists every setting when opened", async () => {
    const { container } = render(<AppliedSettings run={llama} />);
    expect(effectiveApi.read).toHaveBeenCalledWith({ engine: "llamacpp", base_url: "http://127.0.0.1:8081", key: "qwen36-llama", model: "qwen3.6-35b-a3b" });
    const details = container.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(await screen.findByText("1 mismatch")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    await userEvent.click(screen.getByText(/what the engine applied/i));
    const table = await screen.findByRole("table", { name: "settings applied by qwen36-llama" });
    const batch = within(table).getByText("Batch").closest("tr") as HTMLElement;
    expect(within(batch).getByText("mismatch")).toBeInTheDocument();
    expect(within(batch).getByText("Asked for 4096; llama.cpp reports 2048")).toBeInTheDocument();
    const context = within(table).getByText("Context per slot").closest("tr") as HTMLElement;
    expect(within(context).getByText("Auto")).toBeInTheDocument();
    expect(within(context).getByText("131072")).toBeInTheDocument();
    expect(within(context).getByText("match")).toBeInTheDocument();
    expect(within(table).getByText("GPU memory").closest("tr")).toHaveTextContent(/about 25\.5 GiB.*26\.2 GiB/);
    expect(screen.getByText("Read from /props, /slots, load log.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /read again/i }));
    await waitFor(() => expect(effectiveApi.read).toHaveBeenCalledTimes(2));
  });

  it("opens by default for experts", async () => {
    window.localStorage.setItem(EXPERIENCE_CACHE_KEY, "expert");
    vi.mocked(api.settingsGet).mockResolvedValue({ ...f.settings, onboarded: true, experience: "expert" });
    render(<ExperienceProvider><AppliedSettings run={llama} /></ExperienceProvider>);
    expect(await screen.findByRole("table", { name: "settings applied by qwen36-llama" })).toBeInTheDocument();
  });

  it("shows only what a server started elsewhere reports", async () => {
    window.localStorage.setItem(EXPERIENCE_CACHE_KEY, "expert");
    vi.mocked(api.settingsGet).mockResolvedValue({ ...f.settings, onboarded: true, experience: "expert" });
    render(<ExperienceProvider><AppliedSettings run={external} /></ExperienceProvider>);
    const table = await screen.findByRole("table", { name: `settings applied by ${external.key}` });
    expect(effectiveApi.read).toHaveBeenCalledWith(expect.objectContaining({ engine: "lmstudio", key: null }));
    expect(within(table).queryByText("Profile")).not.toBeInTheDocument();
    expect(within(table).getByText("32768")).toBeInTheDocument();
    expect(screen.getByText(/no profile to compare with/i)).toBeInTheDocument();
    expect(screen.queryByText(/mismatch/)).not.toBeInTheDocument();
  });

  it("offers Reload with this profile for an LM Studio run whose settings differ", async () => {
    const lms = { ...llama, key: "qwen36-lmstudio", engine: "lmstudio" as const, base_url: "http://127.0.0.1:1235", pid: null, command: ["POST", "http://127.0.0.1:1235/api/v1/models/load"] };
    const differs: Applied = {
      engine: "lmstudio", profile: "qwen36-lmstudio", sources: ["/api/v1/models"], not_applied: [], summary: "Context: asked for 65536; LM Studio reports 32768.",
      rows: [{ setting: "Context", asked: "65536", actual: "32768", status: "differs", note: "Asked for 65536; LM Studio reports 32768" }],
    };
    vi.mocked(effectiveApi.read).mockResolvedValueOnce(differs).mockResolvedValueOnce({ ...differs, summary: null, rows: [{ ...differs.rows[0], actual: "65536", status: "applied", note: null }] });
    window.localStorage.setItem(EXPERIENCE_CACHE_KEY, "expert");
    vi.mocked(api.settingsGet).mockResolvedValue({ ...f.settings, onboarded: true, experience: "expert" });
    render(<ExperienceProvider><AppliedSettings run={lms} /></ExperienceProvider>);
    await userEvent.click(await screen.findByRole("button", { name: /reload with this profile/i }));
    expect(effectiveApi.reload).toHaveBeenCalledWith({ key: "qwen36-lmstudio", profile: null });
    expect(await screen.findByRole("status")).toHaveTextContent(/loaded it again with this profile/);
    await waitFor(() => expect(effectiveApi.read).toHaveBeenCalledTimes(2));
  });

  it("offers no reload for llama.cpp or a server started elsewhere", async () => {
    window.localStorage.setItem(EXPERIENCE_CACHE_KEY, "expert");
    vi.mocked(api.settingsGet).mockResolvedValue({ ...f.settings, onboarded: true, experience: "expert" });
    render(<ExperienceProvider><AppliedSettings run={llama} /></ExperienceProvider>);
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: /reload with this profile/i })).not.toBeInTheDocument();
  });

  it("says so when the engine cannot be read", async () => {
    vi.mocked(effectiveApi.read).mockRejectedValueOnce("connection refused");
    window.localStorage.setItem(EXPERIENCE_CACHE_KEY, "expert");
    vi.mocked(api.settingsGet).mockResolvedValue({ ...f.settings, onboarded: true, experience: "expert" });
    render(<ExperienceProvider><AppliedSettings run={llama} /></ExperienceProvider>);
    expect(await screen.findByText(/could not read the settings from llama\.cpp: connection refused/i)).toBeInTheDocument();
  });
});
