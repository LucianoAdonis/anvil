import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockDefaultsApi, mockEffectiveApi, mockUxApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi(), uxApi: mockUxApi(), effectiveApi: mockEffectiveApi() };
});

import { api, defaultsApi, type Profile } from "../../lib/api";
import { library, profiles } from "../../test/fixtures";
import Profiles from "../../pages/Profiles";

const [model, projector] = library;
const old = "/previous/" + model.file_name;
const usePath = (path: string) => screen.getByRole("button", { name: "Use path " + path });

async function open(changes: Partial<Profile>, files = library) {
  vi.mocked(api.profilesList).mockResolvedValueOnce([{ ...profiles[0], engine: "llamacpp", name: "fixture", ...changes }]);
  vi.mocked(api.libraryScan).mockResolvedValueOnce(files);
  render(<Profiles />);
  await userEvent.click(await screen.findByText("fixture"));
}

describe("relinking a profile to library files", () => {
  beforeEach(() => vi.clearAllMocks());

  it("estimates the actual path before an explicit choice among matches and lets the user undo", async () => {
    const second = { ...model, path: "/backup/" + model.file_name };
    await open({ engine: "koboldcpp", model: old }, [...library, second]);
    expect(screen.getByText(/outside the library can still work/i)).toBeVisible();
    await waitFor(() => expect(defaultsApi.effect).toHaveBeenLastCalledWith(expect.anything(), old));
    expect(usePath(model.path)).toBeVisible();
    await userEvent.click(usePath(second.path));
    expect(screen.getByLabelText("Model")).toHaveValue(second.path);
    await userEvent.click(screen.getByRole("button", { name: "Undo path change" }));
    expect(screen.getByLabelText("Model")).toHaveValue(old);
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();
  });

  it("recognizes linked paths and Windows separators, case and drive letters", async () => {
    const alias = "D:/weights/" + model.file_name;
    await open({ model: alias.toLowerCase().split("/").join("\\") }, [{ ...model, also_at: [alias] }]);
    expect(screen.queryByRole("region", { name: "Review model paths" })).toBeNull();
  });

  it("offers a complete first part instead of later shards or incomplete copies", async () => {
    const part = { ...model, file_name: "a-00001-of-00002.gguf", path: "/a/a-00001-of-00002.gguf", shards: 2, shards_expected: 2 };
    const last = { ...part, file_name: "a-00002-of-00002.gguf", path: "/a/a-00002-of-00002.gguf", extra_shard: true };
    const gap = { ...part, path: "/b/a-00001-of-00002.gguf", shards: 1 };
    await open({ model: last.path }, [part, last, gap]);
    expect(screen.getByText(/first part of a split model/i)).toBeVisible();
    expect(screen.getAllByRole("button", { name: /^Use path/ })).toHaveLength(1);
    await userEvent.click(usePath(part.path));
    expect(screen.getByLabelText("Model")).toHaveValue(part.path);
  });

  it("repairs explicit draft and projector references independently and saves only the chosen change", async () => {
    const current = { ...model, path: "/model/new.gguf", file_name: "new.gguf" };
    const mmproj = "/old/" + projector.file_name;
    await open({ model: current.path, draft_model: old, mmproj }, [model, projector, current]);
    expect(usePath(model.path)).toBeVisible();
    await userEvent.click(usePath(projector.path));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({
      model: current.path, draft_model: old, mmproj: projector.path,
    })));
  });

  it("refreshes the scan in place and clears a resolved issue without editing the profile", async () => {
    await open({ model: old }, []);
    vi.mocked(api.libraryScan).mockResolvedValueOnce([{ ...model, path: old }]);
    await userEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Review model paths" })).toBeNull());
    expect(screen.queryByText(/unsaved change/)).toBeNull();
    expect(api.profileSave).not.toHaveBeenCalled();
  });

  it("avoids GGUF suggestions and file estimates for llama-swap config files", async () => {
    await open({ model: "/configs/router.yaml", engine: "llamaswap" });
    expect(screen.getByLabelText("Model")).toHaveAccessibleDescription(/configuration file/i);
    expect(screen.queryByLabelText("Installed models")).toBeNull();
    expect(screen.queryByRole("region", { name: "Review model paths" })).toBeNull();
    await waitFor(() => expect(defaultsApi.effect).toHaveBeenLastCalledWith(expect.anything(), null));
  });
});
