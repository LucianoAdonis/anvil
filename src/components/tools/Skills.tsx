// Skills: reusable prompts with the tools they need, one Markdown file each in
// <Anvil home>/skills/. Shown on the Tools page; Chat can pick one per chat.
import { FromData, fromData } from "../../lib/fromData";
import { useState } from "react";
import { toolsApi, type Skill } from "../../lib/api";
import { errorText } from "../../lib/format";
import { Badge, Button, Card, Modal, Notice, TextArea, TextInput } from "../ui";
import { rich, t } from "../../lib/i18n";

/** Requirements (`a|b` = either) that no enabled server satisfies. */
export function missingTools(skill: Skill, enabled: string[]): string[] {
  return skill.tools.filter((req) => !req.split("|").some((alt) => enabled.includes(alt.trim())));
}

/** The servers to use for a skill: the first enabled alternative of each requirement. */
export function skillServers(skill: Skill, enabled: string[]): string[] {
  const out: string[] = [];
  for (const req of skill.tools) {
    const alt = req.split("|").map((a) => a.trim()).find((a) => enabled.includes(a));
    if (alt && !out.includes(alt)) out.push(alt);
  }
  return out;
}

function SkillEditor({ onSaved, onClose }: { onSaved: (s: Skill) => void; onClose: () => void }) {
  const [s, setS] = useState<Skill>({ id: "", name: "", description: "", tools: [], prompt: "" });
  const [tools, setTools] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      title={t("New skill")}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button
            variant="primary"
            icon="check"
            disabled={!s.name.trim() || !s.prompt.trim()}
            onClick={async () => {
              try {
                onSaved(await toolsApi.skillSave({ ...s, tools: tools.split(",").map((item) => item.trim()).filter(Boolean) }));
              } catch (e) {
                setError(errorText(e));
              }
            }}
          >
            {t("Save skill")}
          </Button>
        </>
      }
    >
      <div className="stack">
        <TextInput label={t("Name")} value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} />
        <TextInput label={t("Description")} value={s.description} onChange={(e) => setS({ ...s, description: e.target.value })} />
        <TextInput label={t("Tools it needs")} hint={t("Server ids from the catalog, comma separated; a|b means either one.")} value={tools} onChange={(e) => setTools(e.target.value)} placeholder={t("duckduckgo|searxng, fetch")} />
        <TextArea label={t("Prompt")} rows={8} value={s.prompt} onChange={(e) => setS({ ...s, prompt: e.target.value })} />
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}

export function SkillsSection({ skills, broken, dir, enabled, onChange }: {
  skills: Skill[];
  broken: string[];
  dir: string;
  enabled: string[];
  onChange: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="stack">
      <div className="row">
        <span className="small muted">{rich("Stored as Markdown files in {dir}; edit them in any editor.", { dir: <code className="mono">{dir}</code> })}</span>
        <span className="spacer" />
        <Button size="sm" icon="plus" onClick={() => setEditing(true)}>{t("New skill")}</Button>
      </div>
      {broken.length > 0 && <Notice tone="warn">{t("Skipped: {broken}", { broken: broken.join("; ") })}</Notice>}
      <div className="tools-grid skills-list">
        {skills.map((s) => {
          const missing = missingTools(s, enabled);
          return (
            // A row: name and state | what it does | the tools it needs | actions; the prompt opens under it.
            <Card key={s.id} className="tool-card skill-row" aria-label={t("Skill {name}", { name: fromData(s.name) })}>
              <div className="tool-card-name">
                <h3>{fromData(s.name)}</h3>
                {missing.length === 0 ? <Badge tone="ok" dot>{t("ready")}</Badge> : <Badge tone="warn" dot>{t("needs tools")}</Badge>}
              </div>
              <p className="small tool-card-summary"><FromData text={s.description} /></p>
              <div className="tool-card-badges">
                {s.tools.map((item) => (
                  <Badge key={item} tone={missing.includes(item) ? "warn" : "neutral"} title={missing.includes(item) ? t("Enable one of these servers") : t("Enabled")}>{item.split("|").join(` ${t("or")} `)}</Badge>
                ))}
              </div>
              <details className="tool-card-note">
                <summary className="small">{t("Prompt")}</summary>
                <pre className="console">{s.prompt}</pre>
              </details>
              <div className="tool-card-actions">
                <Button size="sm" icon={copied === s.id ? "check" : "copy"} onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(s.prompt);
                    setCopied(s.id);
                    setTimeout(() => setCopied(null), 1500);
                  } catch { /* clipboard unavailable */ }
                }}>{copied === s.id ? t("Copied") : t("Copy prompt")}</Button>
                <Button size="sm" variant="ghost" icon="trash" aria-label={t("Delete skill {name}", { name: fromData(s.name) })} onClick={() => toolsApi.skillDelete(s.id).then(onChange).catch(() => {})} />
              </div>
            </Card>
          );
        })}
      </div>
      {editing && <SkillEditor onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChange(); }} />}
    </div>
  );
}
