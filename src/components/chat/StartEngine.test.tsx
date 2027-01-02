import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi() };
});

import { api } from "../../lib/api";
import * as f from "../../test/fixtures";
import { StartEngine } from "./StartEngine";

describe("Chat with no engine running", () => {
  beforeEach(() => vi.clearAllMocks());

  it("offers the library's models with Run when there are no profiles", async () => {
    vi.mocked(api.profilesList).mockResolvedValue([]);
    render(<StartEngine onStarted={async () => true} />);
    const list = await screen.findByRole("list", { name: "Models in your library" });
    expect(list.querySelector(".model-icon")).toHaveAttribute("data-family", "qwen");
    const first = f.library.find((x) => !x.mmproj && !x.extra_shard)!;
    expect(within(list).getByRole("button", { name: `Run ${first.file_name}` })).toBeInTheDocument();
    expect(screen.queryByText(/no profiles yet/i)).toBeNull();
  });

  it("sends a newcomer with no models to Discover", async () => {
    vi.mocked(api.profilesList).mockResolvedValue([]);
    vi.mocked(api.libraryScan).mockResolvedValue([]);
    render(<StartEngine onStarted={async () => true} />);
    expect(await screen.findByRole("button", { name: "Find a model" })).toBeInTheDocument();
  });
});
