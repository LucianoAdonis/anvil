import { expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "./api";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

it("opens blog articles on the current and original Anvil hosts only", async () => {
  for (const url of [
    "https://anvil.neorgon.org/es/blog/anvil-0-13-1/",
    "https://anvil.neorgon.com/blog/english-only/",
  ]) {
    await api.openFeedLink(url);
    expect(openUrl).toHaveBeenLastCalledWith(url);
  }
  for (const url of [
    "https://anvil.neorgon.org.example/blog/post/",
    "https://anvil.neorgon.com@other.example/blog/post/",
    "http://anvil.neorgon.org/blog/post/",
    "https://anvil.neorgon.org/download/",
    "https://anvil.neorgon.org/blog/../",
  ]) {
    await expect(api.openFeedLink(url)).rejects.toThrow("Invalid feed link");
  }
  expect(openUrl).toHaveBeenCalledTimes(2);
});
