import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "../test/deferred";

vi.mock("../lib/api", async (orig) => {
  const { mockApi } = await import("../test/mockApi");
  return { ...(await orig<typeof import("../lib/api")>()), api: mockApi() };
});

import { api, type Integration } from "../lib/api";
import * as f from "../test/fixtures";
import Integrations from "./Integrations";

const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const load = async () => {
  render(<Integrations />);
  await screen.findByLabelText("Token budget");
};
const open = async () => {
  click("Claude Code");
  return within(await screen.findByRole("dialog", { name: f.claudeCodeIntegration.title }));
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.enginesDetect).mockResolvedValue(f.engines);
  vi.mocked(api.integrationRender).mockResolvedValue(f.claudeCodeIntegration);
});

describe("Integration targets", () => {
  it("keeps a manually typed endpoint if detection finishes late", async () => {
    const request = deferred<typeof f.engines>();
    vi.mocked(api.enginesDetect).mockReturnValueOnce(request.promise);
    render(<Integrations />);
    change("Base URL", "http://127.0.0.1:10100/inference");
    change("Engine kind", "magnitude");
    change("Model", "writer");
    await screen.findByText("http://127.0.0.1:10100/inference/anthropic");
    await act(async () => request.resolve(f.engines));
    expect(screen.getByLabelText("Model")).toHaveValue("writer");
    expect(screen.getByLabelText("Engine")).toHaveValue("-1");
    expect(screen.getByText("http://127.0.0.1:10100/inference/v1")).toBeInTheDocument();
    expect(screen.getByText("http://host.docker.internal:10100/inference/v1")).toBeInTheDocument();
    expect(api.integrationRender).not.toHaveBeenCalled();
  });

  it("explains invalid targets before generation without leaking credentials into errors", async () => {
    await load();
    change("Base URL", "http://private-name:private-key@localhost:8080");
    await screen.findByText(/Remove credentials/);
    expect(screen.queryByText(/private-key/)).toBeNull();
    click("Claude Code");
    expect(screen.queryByRole("dialog")).toBeNull();
    change("Base URL", "https://localhost:8080/v1/chat/completions");
    await screen.findByText(/Remove the request path/);
    change("Base URL", "https://localhost:8080/v1");
    change("Model", "--write");
    await screen.findByText(/leading dash/);
    expect(api.integrationRender).not.toHaveBeenCalled();
  });

  it("reserves custom output, restores loaded context and prevents contradictory limits", async () => {
    await load();
    change("Context", "8192");
    change("Maximum output", "1536");
    await screen.findByText("6656 input + 1536 output tokens");
    expect(screen.getByText(/reports a context of 131072/)).toBeVisible();
    click("Use loaded context");
    await screen.findByText("122880 input + 8192 output tokens");
    expect(screen.getByLabelText("Maximum output")).toHaveValue(null);
    change("Maximum output", "131072");
    expect(screen.getByText(/below the context limit/)).toBeVisible();
    click("Claude Code");
    expect(api.integrationRender).not.toHaveBeenCalled();
    change("Maximum output", "126");
    await waitFor(() => expect(api.integrationRender).toHaveBeenCalledWith("claude-code", expect.objectContaining({ max_output: 126 })));
  });

  it("holds network settings until reviewed and resets that decision on destination edits", async () => {
    await load();
    change("Base URL", "http://localhost.example.org:1235");
    await screen.findByText(/without encryption/);
    click("Claude Code");
    expect(api.integrationRender).not.toHaveBeenCalled();
    const confirm = screen.getByLabelText(/I reviewed where/);
    fireEvent.click(confirm);
    await waitFor(() => expect(api.integrationRender).toHaveBeenCalledTimes(1));
    change("Base URL", "https://other.example.org");
    expect(await screen.findByLabelText(/I reviewed where/)).not.toBeChecked();
    expect(api.integrationRender).toHaveBeenCalledTimes(1);
    expect(api.enginesDetect).toHaveBeenCalledTimes(1);
  });

  it("defaults to local models before hosted options and preserves remote warnings after a manual switch", async () => {
    const lm = f.engines[0];
    const local = lm.models[0];
    vi.mocked(api.enginesDetect).mockResolvedValueOnce([{ ...lm, models: [
      { ...local, id: "hosted", remote: true }, local, { ...local, id: "model:cloud" },
    ] }]);
    await load();
    expect(screen.getByLabelText("Model")).toHaveValue(local.id);
    change("Model", "hosted");
    await screen.findByText(/hosted provider/);
    change("Engine", "-1");
    expect(screen.getByText(/hosted provider/)).toBeVisible();
    change("Model", "model:cloud");
    await screen.findByText(/hosted provider/);
    click("Claude Code");
    expect(api.integrationRender).not.toHaveBeenCalled();
  });

  it("keeps keys out of inspection, defaults and Strata, and clears them on close or target edits", async () => {
    await load();
    const key = "private-credential";
    const keyField = screen.getByLabelText("API key");
    expect(keyField).toHaveAttribute("type", "password");
    change("API key", key);
    const first = await open();
    expect(api.integrationRender).toHaveBeenLastCalledWith("claude-code", expect.objectContaining({ api_key: null }));
    fireEvent.click(first.getByRole("button", { name: "Change" }));
    expect(keyField).toHaveValue("");
    change("API key", key);
    fireEvent.click(screen.getByLabelText(/Include my key/));
    const next = await open();
    expect(next.getByText(/plain text. Check the destination/)).toBeVisible();
    expect(api.integrationRender).toHaveBeenLastCalledWith("claude-code", expect.objectContaining({ api_key: key }));
    fireEvent.click(next.getByRole("button", { name: /Show Strata/ }));
    await next.findByText(/Strata has no setup/);
    expect(api.integrationStrata).toHaveBeenCalledWith("claude-code", expect.objectContaining({ api_key: null }));
    expect(JSON.stringify(vi.mocked(api.integrationTarget).mock.calls)).not.toContain(key);
    fireEvent.click(next.getByRole("button", { name: "Close dialog" }));
    change("API key", key);
    change("Base URL", "http://localhost:9999");
    expect(keyField).toHaveValue("");
    expect(api.integrationWrite).not.toHaveBeenCalled();
  });

  it("does not show stale replies, even for repeated requests to the same tool", async () => {
    const stale = deferred<Integration>();
    vi.mocked(api.integrationRender).mockReturnValueOnce(stale.promise).mockRejectedValueOnce("Local generation failed");
    await load();
    click("Claude Code");
    change("Thinking", "on");
    await screen.findByText(/Local generation failed/);
    await act(async () => stale.resolve({ ...f.claudeCodeIntegration, title: "Obsolete" }));
    expect(screen.queryByText("Obsolete")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save to file" })).toBeNull();
    click("Retry");
    await screen.findByText(f.claudeCodeIntegration.title);
    expect(screen.queryByText(/Local generation failed/)).toBeNull();
    expect(api.integrationWrite).not.toHaveBeenCalled();
  });
});
