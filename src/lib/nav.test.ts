import { describe, expect, it } from "vitest";
import { modelIntent, parseModelIntent } from "./nav";

describe("model intents", () => {
  it("round-trips an engine and model", () => {
    const pick = { engine_url: "http://127.0.0.1:1234", model: "qwen3-8b" };
    expect(parseModelIntent(modelIntent(pick))).toEqual(pick);
  });

  it("ignores other intents and broken payloads", () => {
    expect(parseModelIntent(null)).toBeNull();
    expect(parseModelIntent("select:fast")).toBeNull();
    expect(parseModelIntent("model:{not json")).toBeNull();
    expect(parseModelIntent('model:{"engine_url":"x"}')).toBeNull();
  });
});
