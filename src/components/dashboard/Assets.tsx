import { useMemo, useState } from "react";
import { ENGINE_NAMES, modelBytes, runnableFile } from "../../lib/api";
import { bytes } from "../../lib/format";
import { selectProfileIntent } from "../../lib/nav";
import { Badge, Button, Card, EmptyState, Section } from "../ui";
import { fileLinks, modelText } from "./view";
import type { LocalContext, Open } from "./local";
import "./dashboard.css";

type Props = { local: LocalContext; hidden: boolean; open: Open; showFiles: boolean; showProfiles: boolean };

export default function Assets({ local, hidden, open, showFiles, showProfiles }: Props) {
  const { profiles, files } = local;
  const [unlinked, setUnlinked] = useState(false);
  const [problems, setProblems] = useState(true);
  const [fileLimit, setFileLimit] = useState(4);
  const [linkLimit, setLinkLimit] = useState(4);
  const links = useMemo(() => fileLinks(files.rows ?? [], profiles.rows ?? []), [files.rows, profiles.rows]);
  const linked = new Set(links.map((l) => l.file));
  const available = files.ready && profiles.ready;
  const flagged = links.filter((l) => l.status !== "Found");
  const shown = problems ? flagged : links;
  const scan = files.rows ?? [];
  const models = scan.filter((f) => !f.extra_shard && !f.mmproj);
  const incomplete = models.filter((f) => !runnableFile(f));
  const count = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s");
  const size = scan.reduce((n, f) => n + f.size, 0);
  const inventory = models.filter((f) => !unlinked || (available && runnableFile(f) && !linked.has(f)))
    .sort((a, b) => Number(runnableFile(a)) - Number(runnableFile(b)) || modelBytes(b) - modelBytes(a));
  return (
    <>
      {showFiles && (
        <Section title="Model library" actions={open && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => open("models")}>Open Models</Button>}>
          <Card as="article" aria-label="Model library summary">
            {!scan.length ? (
              files.ready ? (
                <EmptyState icon="models" compact title="No model files found"
                  action={open && <Button size="sm" icon="download" onClick={() => open("discover")}>Find a model</Button>}>
                  Add model folders in Settings or find a GGUF on Discover.
                </EmptyState>
              ) : <span className="muted">{files.failed ? "The scan is unavailable." : "Reading files…"}</span>
            ) : (
              <div className="stack">
                <div className="dash-context">
                  <strong>{count(models.length - incomplete.length, "complete GGUF set")}</strong>
                  {!!incomplete.length && <Badge tone="warn">{incomplete.length} incomplete</Badge>}
                  <span>{bytes(size)} in scanned files</span>
                  <span className="small muted">Includes {count(scan.filter((f) => f.mmproj).length, "projector")} and {count(scan.filter((f) => f.extra_shard).length, "extra part")}.</span>
                </div>
                <label className="small"><input type="checkbox" disabled={!available} checked={unlinked}
                  onChange={(e) => { setUnlinked(e.target.checked); setFileLimit(4); }} /> Complete sets without a saved profile path</label>
                <div className="small muted">
                  {unlinked ? "Only exact file paths and scanned hard links count. Engine-specific IDs are excluded." :
                    "Incomplete sets first, then largest. Counts check filenames and parts only. Review gaps or orphan parts in Models."}
                </div>
                {!inventory.length && <span className="small">{!available && unlinked ? "Profile links unavailable." : "No matching model sets."}</span>}
                {inventory.slice(0, fileLimit).map((f, i) => (
                  <div className="dash-entry" key={f.path}>
                    <div>
                      <strong>{hidden ? "File " + (i + 1) : f.file_name}</strong>
                      <div className="dash-context small">
                        <span>{bytes(modelBytes(f))}</span>
                        {(f.shards_expected ?? 1) > 1 && <Badge tone={runnableFile(f) ? "ok" : "warn"}>{f.shards ?? 1} of {f.shards_expected} parts</Badge>}
                        {available && linked.has(f) && <span>Saved profile path</span>}
                      </div>
                    </div>
                    {open && <Button size="sm" disabled={!files.ready} onClick={() => open("models", "select:" + f.path)}>Inspect file</Button>}
                  </div>
                ))}
                {inventory.length > fileLimit && <div><Button size="sm" onClick={() => setFileLimit(fileLimit + 10)}>Show more files</Button></div>}
              </div>
            )}
          </Card>
        </Section>
      )}
      {showProfiles && (
        <Section title="Profile file checks" hint={available && flagged.length + " of " + links.length + " to check"}
          actions={open && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => open("profiles")}>Open Profiles</Button>}>
          <Card as="article" aria-label="Profile file checks">
            {!available ? <p className="muted">Both a current library scan and current profiles are required.</p> : (
              <div className="stack">
                <p className="small muted">Checks saved GGUF paths only. Files outside scanned folders or under another spelling may still exist.</p>
                {!links.length ? <span>No saved GGUF paths to check.</span> : (
                  <label className="small"><input type="checkbox" checked={problems}
                    onChange={(e) => { setProblems(e.target.checked); setLinkLimit(4); }} /> Show only paths to check</label>
                )}
                {!!links.length && !shown.length && <span className="small">All saved paths matched complete model sets.</span>}
                {shown.slice(0, linkLimit).map(({ profile: p, status, file }, i) => (
                  <div key={i} className="dash-entry">
                    <div>
                      <strong>{hidden ? "Profile " + (i + 1) : p.name}</strong> · {ENGINE_NAMES[p.engine]}
                      <div className="dash-context small">
                        <Badge tone={status === "Found" ? "ok" : "warn"}>{status}</Badge>
                        {!hidden && <span>{modelText(p.model)}</span>}
                        <span>Context {p.context} · slots {p.parallel} · thinking {p.thinking}</span>
                      </div>
                    </div>
                    {open && (
                      <div className="row">
                        {file && !file.mmproj && !file.extra_shard && <Button size="sm" onClick={() => open("models", "select:" + file.path)}>Inspect model</Button>}
                        <Button size="sm" onClick={() => open("profiles", selectProfileIntent(p.name))}>Review profile</Button>
                      </div>
                    )}
                  </div>
                ))}
                {shown.length > linkLimit && <div><Button size="sm" onClick={() => setLinkLimit(linkLimit + 10)}>Show more paths</Button></div>}
              </div>
            )}
          </Card>
        </Section>
      )}
    </>
  );
}
