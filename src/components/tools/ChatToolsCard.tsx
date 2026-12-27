// The Tools card in Chat's settings panel: turn tools on for this chat, pick which enabled MCP
// servers it may call and optionally a skill. Says plainly when the model does not call tools.
import type { ChatTools, Skill, SkillOffer, ToolNetwork, ToolSupport } from "../../lib/api";
import { Card, CardHeader, Icon, Toggle } from "../ui";
import { missingTools, skillServers } from "./Skills";

export interface EnabledServer {
  id: string;
  name: string;
  network: ToolNetwork;
  exceptions?: string[];
}

/** The servers a chat's run uses: the ones ticked, plus those its skill needs, all enabled. */
export function chatToolServers(tools: ChatTools | null | undefined, enabled: EnabledServer[], skills: Skill[]): string[] {
  if (!tools?.enabled) return [];
  const ids = enabled.map((e) => e.id);
  const out = tools.servers.filter((s) => ids.includes(s));
  const skill = skills.find((s) => s.id === tools.skill);
  if (skill) for (const s of skillServers(skill, ids)) if (!out.includes(s)) out.push(s);
  return out;
}

/**
 * Skills the model may load during a run: every skill the run's servers can carry out, except
 * the one already in the system prompt. Empty when the chat turned this off.
 */
export function skillOffers(tools: ChatTools | null | undefined, servers: string[], skills: Skill[]): SkillOffer[] {
  if (!tools?.enabled || tools.skills_on_demand === false || servers.length === 0) return [];
  return skills
    .filter((s) => s.id !== tools.skill && s.tools.length > 0 && missingTools(s, servers).length === 0)
    .map((s) => ({ id: s.id, name: s.name, description: s.description, prompt: s.prompt }));
}

export function ChatToolsCard({ tools, enabled, skills, support, onChange, onOpenTools }: {
  tools: ChatTools | null | undefined;
  enabled: EnabledServer[];
  skills: Skill[];
  support: ToolSupport | null;
  onChange: (t: ChatTools) => void;
  onOpenTools?: () => void;
}) {
  const t: ChatTools = tools ?? { enabled: false, servers: [], skill: null };
  const skill = skills.find((s) => s.id === t.skill) ?? null;
  const missing = skill ? missingTools(skill, enabled.map((e) => e.id)) : [];
  const using = chatToolServers(t, enabled, skills);
  return (
    <Card>
      <CardHeader title="Tools" />
      <div className="stack">
        <Toggle
          label="Use tools in this chat"
          hint="Local models can use read-only tools and your named exceptions automatically. Off-device models ask before every MCP call."
          checked={t.enabled}
          onChange={(e) => onChange({ ...t, enabled: e.target.checked })}
        />
        {t.enabled && (
          <>
            {enabled.length === 0 ? (
              <p className="small muted">
                No servers are enabled yet.{" "}
                {onOpenTools && <button type="button" className="link-button" onClick={onOpenTools}>Open Tools</button>}
              </p>
            ) : (
              <div className="chat-tools-pick" role="group" aria-label="Servers this chat may use">
                {enabled.map((s) => (
                  <label key={s.id}>
                    <input
                      type="checkbox"
                      checked={t.servers.includes(s.id)}
                      onChange={(e) => onChange({ ...t, servers: e.target.checked ? [...t.servers, s.id] : t.servers.filter((x) => x !== s.id) })}
                    />
                    {s.name}
                    {s.network !== "local" && <span className="muted small"> ({s.network})</span>}
                  </label>
                ))}
              </div>
            )}
            {enabled.filter(s => using.includes(s.id) && s.exceptions?.length).map(s => (
              <p className="small warn-text" key={s.id}>{s.name} can skip prompts for local models · {s.exceptions?.join(", ")}</p>
            ))}
            <label>Skill
              <select value={t.skill ?? ""} onChange={(e) => onChange({ ...t, skill: e.target.value || null })}>
                <option value="">None</option>
                {skills.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <span className="field-hint">{skill ? skill.description : "Adds a ready-made procedure to the system prompt."}</span>
            </label>
            <Toggle
              label="Send only the tools each step needs"
              hint="When many tool descriptions would fill over a quarter of the context, the model gets the few that match your message in full and loads others by name."
              checked={t.loadout !== false}
              onChange={(e) => onChange({ ...t, loadout: e.target.checked })}
            />
            <Toggle
              label="Load other skills when needed"
              hint="The model sees each skill's name and one line, and reads its steps only when it picks one."
              checked={t.skills_on_demand !== false}
              onChange={(e) => onChange({ ...t, skills_on_demand: e.target.checked })}
            />
            {missing.length > 0 && <p className="small warn-text"><Icon name="alert" size={12} /> {skill?.name} needs {missing.map((m) => m.split("|").join(" or ")).join(", ")}; enable it on the Tools page.</p>}
            <p className="small muted" style={{ margin: 0 }}>{using.length > 0 ? `This chat will start: ${using.join(", ")}.` : "No server picked: replies come without tools."}</p>
            {support && support.supported !== true && (
              <p className="small warn-text" role="status"><Icon name="alert" size={12} /> {support.note}</p>
            )}
            {support?.supported === true && <p className="small muted" style={{ margin: 0 }}><Icon name="check" size={12} /> {support.note}</p>}
          </>
        )}
      </div>
    </Card>
  );
}
