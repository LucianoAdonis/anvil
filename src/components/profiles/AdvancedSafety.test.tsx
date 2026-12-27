import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/api", async (orig) => {
  const { mockApi, mockDefaultsApi, mockEffectiveApi, mockUxApi } = await import("../../test/mockApi");
  return { ...(await orig<typeof import("../../lib/api")>()), api: mockApi(), defaultsApi: mockDefaultsApi(), uxApi: mockUxApi(), effectiveApi: mockEffectiveApi() };
});

import { api, defaultsApi, uxApi, type Profile } from "../../lib/api";
import { profiles, argsPreview } from "../../test/fixtures";
import { deferred } from "../../test/deferred";
import Profiles from "../../pages/Profiles";

const button = (name: string) => screen.getByRole("button", { name });
const input = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

async function open(profile: Partial<Profile>) {
  vi.mocked(api.profilesList).mockResolvedValueOnce([{ ...profiles[0], name: "fixture", ...profile }]);
  render(<Profiles />);
  await userEvent.click(await screen.findByText("fixture"));
}

describe("advanced profile editing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(uxApi.commandPreview).mockResolvedValue(argsPreview);
  });

  it("keeps literal numeric and boolean text and compound TOML values across unrelated edits", async () => {
    const extra = { code: "00042", mode: "false", offsets: [2, 4], group: { key: "value" }, threads: 8 };
    await open({ extra });
    expect(screen.getByLabelText("Extra flags 1 format")).toHaveValue("text");
    expect(screen.getByLabelText("Extra flags 3 value")).toHaveAttribute("readonly");
    input("Extra flags 5 value", "6");
    await userEvent.click(button("Save"));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ extra: { ...extra, threads: 6 } })));
  });

  it("allows literal false as an argument instead of omitting a boolean switch", async () => {
    await open({ extra: { mode: false } });
    await userEvent.selectOptions(screen.getByLabelText("Extra flags 1 format"), "text");
    await waitFor(() => expect(uxApi.commandPreview).toHaveBeenLastCalledWith(expect.objectContaining({ extra: { mode: "false" } }), null));
    await userEvent.click(button("Save"));
    expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({ extra: { mode: "false" } }));
  });

  it("locates duplicate and unnamed rows without including their values, then allows correction", async () => {
    await open({ extra: { cache: true }, env: { GPU: "1" } });
    await userEvent.click(button("Add extra flag"));
    input("Extra flags 2 name", " --cache ");
    await userEvent.click(button("Add environment variable"));
    input("Environment variables 2 value", "private-value");
    expect(screen.getByText(/Extra flags rows 1 and 2/)).toBeVisible();
    expect(screen.getByText(/Environment variables row 2 needs a name/)).toBeVisible();
    input("Environment variables 2 name", " GPU ");
    expect(screen.getByText(/Environment variables rows 1 and 2/)).toBeVisible();
    expect(screen.getByLabelText("Command preview")).not.toHaveTextContent("private-value");
    await userEvent.click(button("Start"));
    await userEvent.click(button("Save"));
    expect(api.profileSave).not.toHaveBeenCalled();
    expect(api.engineStart).not.toHaveBeenCalled();
    expect(api.profileValidate).not.toHaveBeenCalled();
    input("Extra flags 2 name", "verbose");
    input("Environment variables 2 name", "MODE");
    await userEvent.click(button("Save"));
    await waitFor(() => expect(api.profileSave).toHaveBeenCalledWith(expect.objectContaining({
      extra: { cache: true, verbose: "" }, env: { GPU: "1", MODE: "private-value" },
    })));
  });

  it("withdraws a stale command immediately and prevents copying a malformed command", async () => {
    await open({ args: ["--mlock"] });
    await waitFor(() => expect(button("Copy")).toBeEnabled());
    vi.mocked(uxApi.commandPreview).mockResolvedValue({ ...argsPreview, parse_error: "unclosed double quote" });
    input("Raw arguments", '--alias "dangling');
    expect(screen.getByLabelText("Command preview")).not.toHaveTextContent("llama-server");
    expect(button("Copy")).toBeDisabled();
    await screen.findByText(/unclosed double quote/);
    expect(button("Copy")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Copy for another shell" })).toBeNull();
    expect(screen.getByLabelText("Command preview")).not.toHaveTextContent("llama-server");
  });

  it("prevents an old clipboard completion from claiming the current text was copied", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockReturnValueOnce(pending.promise);
    await open({ env: { GPU: "0" } });
    await waitFor(() => expect(button("Copy")).toBeEnabled());
    await user.click(button("Copy"));
    expect(write).toHaveBeenCalledOnce();
    input("Environment variables 1 value", "1");
    await waitFor(() => expect(button("Copy")).toBeEnabled());
    await act(async () => pending.resolve());
    expect(button("Copy")).toBeEnabled();
    write.mockRestore();
  });

  it("keeps the collapsed launch preview in sync with all advanced edits including Rust-parsed arguments", async () => {
    await open({ extra: { threads: 4 }, env: { GPU: "0" }, args: ["--old"] });
    input("Extra flags 1 value", "8");
    input("Environment variables 1 value", "1");
    input("Raw arguments", "--mlock");
    await userEvent.click(screen.getByRole("switch", { name: "Show advanced options" }));
    await waitFor(() => expect(vi.mocked(defaultsApi.effect).mock.calls.slice(-1)[0]?.[0]).toMatchObject({
      name: "fixture", args: argsPreview.parsed, extra: { threads: 8 }, env: { GPU: "1" },
    }));
  });
});
