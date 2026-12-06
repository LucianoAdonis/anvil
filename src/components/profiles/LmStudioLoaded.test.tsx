import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockEffectiveApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), effectiveApi: mockEffectiveApi() };
});

import { effectiveApi, type Profile } from "../../lib/api";
import { LmStudioLoaded } from "./LmStudioLoaded";

const profile: Profile = {
  name: "qwen36-lmstudio", engine: "lmstudio", model: "qwen3.6-35b-a3b", context: 65536, parallel: "auto", gpu_layers: "auto",
  kv_cache: null, flash_attention: null, thinking: "off", port: null, temperature: null,
};

describe("LmStudioLoaded", () => {
  beforeEach(() => vi.clearAllMocks());

  it("says which loaded settings differ and reloads with the profile", async () => {
    render(<LmStudioLoaded profile={profile} />);
    expect(await screen.findByText(/loaded with other settings: Context: asked for 65536; LM Studio reports 32768/)).toBeInTheDocument();
    expect(effectiveApi.lmstudioLoaded).toHaveBeenCalledWith(profile);
    vi.mocked(effectiveApi.lmstudioLoaded).mockResolvedValueOnce({ base_url: "http://127.0.0.1:1235", differs: [] });
    await userEvent.click(screen.getByRole("button", { name: /reload with this profile/i }));
    expect(effectiveApi.reload).toHaveBeenCalledWith({ key: null, profile });
    expect(await screen.findByText(/Unloaded qwen3.6-35b-a3b from LM Studio and loaded it again/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reload with this profile/i })).not.toBeInTheDocument();
  });

  it("stays quiet when LM Studio holds no copy, or one that matches", async () => {
    vi.mocked(effectiveApi.lmstudioLoaded).mockResolvedValueOnce(null);
    const { container, rerender } = render(<LmStudioLoaded profile={profile} />);
    await waitFor(() => expect(effectiveApi.lmstudioLoaded).toHaveBeenCalledTimes(1));
    expect(container).toBeEmptyDOMElement();
    vi.mocked(effectiveApi.lmstudioLoaded).mockResolvedValueOnce({ base_url: "http://127.0.0.1:1235", differs: [] });
    rerender(<LmStudioLoaded profile={{ ...profile, context: 32768 }} />);
    await waitFor(() => expect(effectiveApi.lmstudioLoaded).toHaveBeenCalledTimes(2));
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps the offer and says why when the reload fails", async () => {
    vi.mocked(effectiveApi.reload).mockRejectedValueOnce("LM Studio did not unload qwen3.6-35b-a3b (500: busy)");
    render(<LmStudioLoaded profile={profile} />);
    await userEvent.click(await screen.findByRole("button", { name: /reload with this profile/i }));
    expect(await screen.findByText(/Reload failed: LM Studio did not unload/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reload with this profile/i })).toBeInTheDocument();
  });
});
