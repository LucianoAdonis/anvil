import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as f from "../../test/fixtures";
import { ChatToolsCard, skillOffers } from "./ChatToolsCard";

const skills = f.skillsView.skills;

describe("Chat tools: token efficiency", () => {
  it("offers only the skills the chat's servers can run, minus the picked one", () => {
    const on = { enabled: true, servers: ["filesystem"], skill: null };
    expect(skillOffers(on, ["filesystem"], skills).map((s) => s.id)).toEqual(["summarize-folder"]);
    expect(skillOffers(on, ["duckduckgo", "fetch", "filesystem"], skills).map((s) => s.id)).toEqual(["research-topic", "summarize-folder"]);
    expect(skillOffers({ ...on, skill: "summarize-folder" }, ["filesystem"], skills)).toEqual([]);
    expect(skillOffers({ ...on, skills_on_demand: false }, ["filesystem"], skills)).toEqual([]);
    expect(skillOffers({ ...on, enabled: false }, ["filesystem"], skills)).toEqual([]);
    expect(skillOffers(on, ["filesystem"], skills)[0]).toMatchObject({ name: "Summarize a folder", prompt: "Summarize the folder {folder}." });
  });

  it("has both switches on by default and stores turning them off", async () => {
    const onChange = vi.fn();
    render(<ChatToolsCard tools={{ enabled: true, servers: [], skill: null }} enabled={[{ id: "time", name: "Time", network: "local" }]} skills={skills} support={null} onChange={onChange} />);
    const loadout = screen.getByRole("switch", { name: /send only the tools each step needs/i });
    const onDemand = screen.getByRole("switch", { name: /load other skills when needed/i });
    expect(loadout).toBeChecked();
    expect(onDemand).toBeChecked();
    await userEvent.click(loadout);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ loadout: false }));
    await userEvent.click(onDemand);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ skills_on_demand: false }));
  });
});
