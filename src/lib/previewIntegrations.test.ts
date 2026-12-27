import { describe, expect, it } from "vitest";
import { tools } from "../test/fixtures";
import { previewClient, previewConfig, previewEnvironment, previewIntegrationTarget } from "./previewIntegrations";
import type { IntegrationEndpoint } from "./api";

const ep: IntegrationEndpoint = {
  engine: "lmstudio", base_url: "https://localhost.example.org:8443/v1", model: "user's model",
  context: 4096, max_output: 1234, api_key: null, thinking: "off",
};

describe("Browser integration preview", () => {
  it("keeps network routes distinct from loopback and refuses credentials", () => {
    const target = previewIntegrationTarget(ep);
    expect(target).toMatchObject({ loopback: false, docker: ep.base_url, max_input: 2862, max_output: 1234 });
    expect(() => previewIntegrationTarget({ ...ep, base_url: "http://secret@localhost" })).toThrow(/credentials/);
    expect(() => previewIntegrationTarget({ ...ep, context: 512 })).toThrow(/output token/);
    expect(previewIntegrationTarget({ ...ep, base_url: "http://[::1]:1234" }).docker).toBe("http://host.docker.internal:1234/v1");
  });

  it("generates client-specific read-only examples without inspecting or writing files", () => {
    for (const t of tools) {
      const client = previewClient(t.id, ep, t.name);
      expect(client.tool).toBe(t.id);
      expect(client.files.length).toBeGreaterThan(0);
      expect(client.files[0].content).toContain("localhost.example.org");
      const [report] = previewConfig("fixture", client.files[0]);
      expect(report.blocked).toMatch(/desktop app/);
    }
  });

  it("keeps pasted environment values out of preview reports", () => {
    const client = previewClient("claude-code", ep, "Client");
    const report = previewEnvironment(client, client.files[1].content + "\nOTHER_SECRET=unrelated-value");
    expect(report.ignored).toBe(1);
    expect(report.entries.every(v => ["match", "present"].includes(v.state))).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/unrelated-value|OTHER_SECRET|example-key|user/);
  });
});
