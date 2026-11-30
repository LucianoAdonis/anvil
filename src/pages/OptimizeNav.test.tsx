import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/api", async (orig) => {
  const { mockApi, mockBenchApi, mockOptimizeApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi(), benchApi: mockBenchApi(), optimizeApi: mockOptimizeApi() };
});

import { api, optimizeApi } from "../lib/api";
import { setIntent } from "../lib/intents";
import { NavContext, optimizeIntent } from "../lib/nav";
import Optimize from "./Optimize";

describe("Optimize: arriving from another page", () => {
  beforeEach(() => vi.clearAllMocks());

  it("starts from the profile's engine and model and links back to it and to the profile it creates", async () => {
    setIntent("optimize", optimizeIntent({ engine: "llamacpp", model: "local-coder", goal: "coding-agent", context: 65536, profile: "my-coder" }));
    const goTo = vi.fn();
    render(
      <NavContext.Provider value={goTo}>
        <Optimize />
      </NavContext.Provider>,
    );
    await waitFor(() => expect(vi.mocked(optimizeApi.setup).mock.calls.at(-1)?.[0]).toMatchObject({ engine: "llamacpp", model: "local-coder", goal: "coding-agent", context: 65536 }));
    await userEvent.click(screen.getByRole("button", { name: "Back to my-coder" }));
    expect(goTo).toHaveBeenCalledWith("profiles", "select:my-coder");

    await screen.findByRole("table", { name: /recommended settings/i });
    await userEvent.click(screen.getByRole("button", { name: "Create profile" }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalled());
    const name = vi.mocked(api.profileSave).mock.calls[0][0].name;
    await userEvent.click(await screen.findByRole("button", { name: `Open ${name}` }));
    expect(goTo).toHaveBeenLastCalledWith("profiles", `select:${name}`);
  });
});
