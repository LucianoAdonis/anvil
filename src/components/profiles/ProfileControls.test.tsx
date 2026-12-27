import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockDefaultsApi, mockEffectiveApi, mockUxApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi(), uxApi: mockUxApi(), effectiveApi: mockEffectiveApi() };
});

import { api, defaultsApi, type Profile } from "../../lib/api";
import { library, profileEffect, profiles } from "../../test/fixtures";
import Profiles from "../../pages/Profiles";

async function open(profile: Partial<Profile> = {}) {
  vi.mocked(api.profilesList).mockResolvedValue([{ ...profiles[0], ...profile }]);
  render(<Profiles />);
  await userEvent.click(await screen.findByText(profiles[0].name));
}

describe("profile controls", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps zero and decimals in request sampling and supports clearing the overrides", async () => {
    await open({ top_k: 40, min_p: 0.1 });
    expect(screen.getByLabelText("Top K")).toHaveValue(40);
    await userEvent.clear(screen.getByLabelText("Top K"));
    fireEvent.change(screen.getByLabelText("Top P"), { target: { value: "0.925" } });
    fireEvent.change(screen.getByLabelText("Min P"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Repeat penalty"), { target: { value: "1.05" } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledOnce());
    const p = vi.mocked(api.profileSave).mock.calls[0][0];
    expect(p).toMatchObject({ top_p: 0.925, min_p: 0, repeat_penalty: 1.05, thinking: "off", parallel: 4 });
    expect(p).not.toHaveProperty("top_k");
  });

  it("edits the requested experts per token and keeps an unsupported override visible on engine switch", async () => {
    await open();
    await userEvent.type(screen.getByLabelText("Experts per token"), "8");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Engine" }), "llamacpp");
    expect(screen.getByLabelText("Experts per token")).toHaveAccessibleDescription(/does not apply/i);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Engine" }), "koboldcpp");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ experts: 8 })));
  });

  it("offers separate cache formats on llama.cpp, sends them to the Rust fit and shows the file breakdown", async () => {
    await open({ engine: "llamacpp", model: library[0].path, kv_cache: "bf16", kv_cache_v: "q5_1" });
    expect(screen.getByLabelText("KV cache")).toHaveValue("bf16");
    expect(screen.getByLabelText("Value cache")).toHaveValue("q5_1");
    // Let the debounced initial estimate finish before supplying the edited estimate.
    await screen.findByRole("region", { name: "What it changes" });
    expect(defaultsApi.effect).toHaveBeenLastCalledWith(expect.objectContaining({ kv_cache_v: "q5_1" }), library[0].path);
    vi.mocked(defaultsApi.effect).mockResolvedValueOnce({
      ...profileEffect,
      fit: { ...profileEffect.fit!, notes: ["Model weights include all 3 parts (33 GiB).", "Vision projector included (2 GiB)."] },
    });
    await userEvent.selectOptions(screen.getByLabelText("Value cache"), "q4_0");
    await userEvent.click(await screen.findByText("Memory breakdown"));
    expect(screen.getByText(/include all 3 parts/)).toBeVisible();
    expect(screen.getByText(/projector included/)).toBeVisible();
    expect(defaultsApi.effect).toHaveBeenLastCalledWith(expect.objectContaining({ kv_cache_v: "q4_0" }), library[0].path);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ kv_cache: "bf16", kv_cache_v: "q4_0" })));
  });

  it("can return the value cache to the key format without changing the key", async () => {
    await open({ engine: "llamacpp", kv_cache: "q5_1", kv_cache_v: "f16" });
    await userEvent.selectOptions(screen.getByLabelText("Value cache"), "");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledOnce());
    const p = vi.mocked(api.profileSave).mock.calls[0][0];
    expect(p.kv_cache).toBe("q5_1");
    expect(p).not.toHaveProperty("kv_cache_v");
  });
});
