import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockDefaultsApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi() };
});

import { defaultsApi, type Profile } from "../../lib/api";
import * as f from "../../test/fixtures";
import { EffectPanel } from "./EffectPanel";

const llama: Profile = {
  name: "qwen-vision", engine: "llamacpp", model: "C:/Users/me/Anvil/models/unsloth/Qwen3.6-GGUF/Qwen3.6-UD-Q4_K_XL.gguf",
  context: "auto", parallel: "auto", gpu_layers: "auto", kv_cache: null, flash_attention: null, thinking: "off", port: null, temperature: null,
};

describe("EffectPanel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("says vision is on when the command passes a projector", async () => {
    vi.mocked(defaultsApi.effect).mockResolvedValueOnce({
      ...f.profileEffect,
      command: {
        program: "llama-server",
        args: [],
        env: [],
        line: "llama-server -m C:/Users/me/Anvil/models/unsloth/Qwen3.6-GGUF/Qwen3.6-UD-Q4_K_XL.gguf --host 127.0.0.1 --port 8080 --mmproj C:/Users/me/Anvil/models/unsloth/Qwen3.6-GGUF/mmproj-F16.gguf --jinja --reasoning-budget 0",
        warnings: [],
        errors: [],
        vision: "mmproj-F16.gguf",
      },
    });
    render(<EffectPanel profile={llama} modelPath={llama.model} />);
    const badge = await screen.findByText("vision on");
    expect(badge).toHaveAttribute("title", "Vision projector: mmproj-F16.gguf");
    expect(screen.getByLabelText("Launch command")).toHaveTextContent("--mmproj");
  });

  it("explains how LM Studio loads the model", async () => {
    render(<EffectPanel profile={{ ...llama, engine: "lmstudio", model: "qwen3.6-35b-a3b" }} modelPath={null} />);
    expect(await screen.findByText(/only lms load takes 4 parallel slots/)).toBeInTheDocument();
    expect(screen.queryByText("vision on")).not.toBeInTheDocument();
  });
});
