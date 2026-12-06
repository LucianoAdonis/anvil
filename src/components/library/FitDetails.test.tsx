import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import FitDetails from "./FitDetails";

describe("FitDetails", () => {
  it("shows the KV and recurrent breakdown and the notes for a hybrid model on a Mac", () => {
    render(
      <FitDetails
        estimate={{
          kv_cache_bytes: 5_368_709_120, total_bytes: 28_000_000_000, verdict: "partial_offload", gpu_fraction: 0.9,
          recurrent_state_bytes: 65_863_680, vram_bytes: 51_539_607_552,
          notes: ["Hybrid attention: only 10 of 40 layers keep a KV cache; the others hold a fixed state of 63 MiB per slot.", "Unified memory: 48 GiB of RAM counted as GPU memory"],
        }}
        info={{ version: 3, tensor_count: 1, architecture: "qwen35moe", name: null, file_type: null, block_count: 40, context_length: null, embedding_length: null, head_count: 16, head_count_kv: 2, key_length: 256, value_length: 256, expert_count: 256, metadata: {}, full_attention_interval: 4 }}
      />,
    );
    expect(screen.getByText(/KV cache 5\.0 GiB · recurrent state 62\.8 MiB · GPU memory 48\.0 GiB/)).toBeInTheDocument();
    expect(screen.getByText(/hybrid attention$/i)).toBeInTheDocument();
    expect(screen.getByText(/10 of 40 layers/)).toBeInTheDocument();
    expect(screen.getByText(/Unified memory/)).toBeInTheDocument();
  });

  it("stays quiet for an ordinary model", () => {
    render(<FitDetails estimate={{ kv_cache_bytes: 3_000_000_000, total_bytes: 24_000_000_000, verdict: "fits_vram", gpu_fraction: 1 }} info={null} />);
    expect(screen.getByText("KV cache 2.8 GiB")).toBeInTheDocument();
    expect(screen.queryByText(/hybrid attention/i)).not.toBeInTheDocument();
  });
});
