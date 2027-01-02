import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockUxApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), uxApi: mockUxApi() };
});

import { api, uxApi } from "../lib/api";
import * as f from "../test/fixtures";
import { joinArgs, parseExtraValue } from "../components/profiles/AdvancedEditor";
import Profiles from "./Profiles";

describe("Profiles, advanced options", () => {
  beforeEach(() => vi.clearAllMocks());

  it("hides advanced options until asked, then previews the exact command", async () => {
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    expect(screen.queryByLabelText(/^raw arguments/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/show advanced options/i));
    await userEvent.type(screen.getByLabelText(/^raw arguments/i), "--mlock");
    const pre = await screen.findByLabelText("Command preview");
    await waitFor(() => expect(pre).toHaveTextContent(/llama-server\.exe -m C:\/models\/q\.gguf/));
    expect(pre).toHaveTextContent("CUDA_VISIBLE_DEVICES=0");
    expect(uxApi.commandPreview).toHaveBeenLastCalledWith(expect.objectContaining({ name: "qwen36-lmstudio" }), "--mlock");
  });

  it("saves raw arguments as Rust split them, plus env and extra flags", async () => {
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    await userEvent.click(screen.getByLabelText(/show advanced options/i));
    await userEvent.type(screen.getByLabelText(/^raw arguments/i), "--mlock");
    const env = screen.getByRole("group", { name: "Environment variables" });
    await userEvent.click(within(env).getByRole("button", { name: /add environment variable/i }));
    await userEvent.type(screen.getByLabelText("Environment variables 1 name"), "CUDA_VISIBLE_DEVICES");
    await userEvent.type(screen.getByLabelText("Environment variables 1 value"), "1");
    const extra = screen.getByRole("group", { name: "Extra flags" });
    await userEvent.click(within(extra).getByRole("button", { name: /add extra flag/i }));
    await userEvent.type(screen.getByLabelText("Extra flags 1 name"), "--top-k");
    await userEvent.type(screen.getByLabelText("Extra flags 1 value"), "20");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    const saved = vi.mocked(api.profileSave).mock.calls[0][0];
    expect(saved.args).toEqual(f.argsPreview.parsed);
    expect(saved.env).toEqual({ CUDA_VISIBLE_DEVICES: "1" });
    expect(saved.extra).toEqual({ "--top-k": 20 });
  });

  it("refuses to save arguments that do not parse", async () => {
    vi.mocked(uxApi.commandPreview).mockResolvedValue({ ...f.argsPreview, parsed: [], parse_error: "unclosed double quote" });
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    await userEvent.click(screen.getByLabelText(/show advanced options/i));
    await userEvent.type(screen.getByLabelText(/^raw arguments/i), '--alias "open');
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    expect(await screen.findByText("Raw arguments: unclosed double quote")).toBeInTheDocument();
    expect(api.profileSave).not.toHaveBeenCalled();
  });

  it("keeps advanced fields of a profile saved without opening them", async () => {
    vi.mocked(api.profilesList).mockResolvedValue([{ ...f.profiles[0], args: ["--mlock"], env: { A: "1" }, extra: { "--top-k": 20 } }]);
    render(<Profiles />);
    await userEvent.click(await screen.findByText("qwen36-lmstudio"));
    // A profile with advanced fields opens with them showing.
    expect(screen.getByLabelText(/^raw arguments/i)).toHaveValue("--mlock");
    await userEvent.click(screen.getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    const saved = vi.mocked(api.profileSave).mock.calls[0][0];
    expect(saved).toMatchObject({ args: ["--mlock"], env: { A: "1" }, extra: { "--top-k": 20 } });
  });

  it("helpers quote and parse like the profile file", () => {
    expect(joinArgs(["--alias", "my model", "C:\\m\\a.gguf"])).toBe('--alias "my model" C:\\m\\a.gguf');
    expect(joinArgs(["C:\\my models\\a.gguf", "C:\\my dir\\"])).toBe('"C:\\my models\\a.gguf" "C:\\my dir\\\\"');
    expect(joinArgs(["C:\\models\\", "--next"])).toBe('"C:\\models\\\\" --next');
    expect(joinArgs(['a"b"c'])).toBe('"a\\"b\\"c"');
    expect(parseExtraValue("true")).toBe(true);
    expect(parseExtraValue("0.5")).toBe(0.5);
    expect(parseExtraValue("chatml")).toBe("chatml");
  });
});
