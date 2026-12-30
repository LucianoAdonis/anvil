import { useMemo, useState } from "react";
import { ENGINE_NAMES, modelBytes, runnableFile } from "../../lib/api";
import { bytes } from "../../lib/format";
import { selectProfileIntent } from "../../lib/nav";
import { Badge, Button, Card, EmptyState, Section } from "../ui";
import { fileLinks, modelText } from "./view";
import type { LocalContext, Open } from "./local";
import "./dashboard.css";
import { t } from "../../lib/i18n";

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
  const complete = models.length - incomplete.length;
  const projectors = scan.filter((f) => f.mmproj).length;
  const extras = scan.filter((f) => f.extra_shard).length;
  const size = scan.reduce((n, f) => n + f.size, 0);
  const inventory = models.filter((f) => !unlinked || (available && runnableFile(f) && !linked.has(f)))
    .sort((a, b) => Number(runnableFile(a)) - Number(runnableFile(b)) || modelBytes(b) - modelBytes(a));
  return (
    <>
      {showFiles && (
        <Section title={t("Model library")} actions={open && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => open("models")}>{t("Open Models")}</Button>}>
          <Card as="article" aria-label={t("Model library summary")}>
            {!scan.length ? (
              files.ready ? (
                <EmptyState icon="models" compact title={t("No model files found")}
                  action={open && <Button size="sm" icon="download" onClick={() => open("discover")}>{t("Find a model")}</Button>}>
                  {t("Add model folders in Settings or find a GGUF on Discover.")}
                </EmptyState>
              ) : <span className="muted">{files.failed ? t("The scan is unavailable.") : t("Reading files…")}</span>
            ) : (
              <div className="stack">
                <div className="dash-context">
                  <strong>{complete === 1 ? t("1 complete GGUF set") : t("{n} complete GGUF sets", { n: complete })}</strong>
                  {!!incomplete.length && <Badge tone="warn">{t("{n} incomplete", { n: incomplete.length })}</Badge>}
                  <span>{t("{size} in scanned files", { size: bytes(size) })}</span>
                  <span className="small muted">{t("Includes {n} and {n2}.", { n: projectors === 1 ? t("1 projector") : t("{n} projectors", { n: projectors }), n2: extras === 1 ? t("1 extra part") : t("{n} extra parts", { n: extras }) })}</span>
                </div>
                <label className="small">
                  <input type="checkbox" disabled={!available} checked={unlinked}
                  onChange={(e) => { setUnlinked(e.target.checked); setFileLimit(4); }} />{" "}
                  {t("Complete sets without a saved profile path")}
                </label>
                <div className="small muted">
                  {unlinked ? t("Only exact file paths and scanned hard links count. Engine-specific IDs are excluded.") : t("Incomplete sets first, then largest. Counts check filenames and parts only. Review gaps or orphan parts in Models.")}
                </div>
                {!inventory.length && <span className="small">{!available && unlinked ? t("Profile links unavailable.") : t("No matching model sets.")}</span>}
                {inventory.slice(0, fileLimit).map((f, i) => (
                  <div className="dash-entry" key={f.path}>
                    <div>
                      <strong>{hidden ? t("File {i}", { i: i + 1 }) : f.file_name}</strong>
                      <div className="dash-context small">
                        <span>{bytes(modelBytes(f))}</span>
                        {(f.shards_expected ?? 1) > 1 && <Badge tone={runnableFile(f) ? "ok" : "warn"}>{t("{shards} of {shards_expected} parts", { shards: f.shards ?? 1, shards_expected: f.shards_expected ?? 1 })}</Badge>}
                        {available && linked.has(f) && <span>{t("Saved profile path")}</span>}
                      </div>
                    </div>
                    {open && <Button size="sm" disabled={!files.ready} onClick={() => open("models", "select:" + f.path)}>{t("Inspect file")}</Button>}
                  </div>
                ))}
                {inventory.length > fileLimit && <div><Button size="sm" onClick={() => setFileLimit(fileLimit + 10)}>{t("Show more files")}</Button></div>}
              </div>
            )}
          </Card>
        </Section>
      )}
      {showProfiles && (
        <Section title={t("Profile file checks")} hint={available && t("{n} of {n2} to check", { n: flagged.length, n2: links.length })}
          actions={open && <Button size="sm" variant="ghost" iconEnd="chevronRight" onClick={() => open("profiles")}>{t("Open Profiles")}</Button>}>
          <Card as="article" aria-label={t("Profile file checks")}>
            {!available ? <p className="muted">{t("Both a current library scan and current profiles are required.")}</p> : (
              <div className="stack">
                <p className="small muted">{t("Checks saved GGUF paths only. Files outside scanned folders or under another spelling may still exist.")}</p>
                {!links.length ? <span>{t("No saved GGUF paths to check.")}</span> : (
                  <label className="small">
                    <input type="checkbox" checked={problems}
                    onChange={(e) => { setProblems(e.target.checked); setLinkLimit(4); }} />{" "}
                    {t("Show only paths to check")}
                  </label>
                )}
                {!!links.length && !shown.length && <span className="small">{t("All saved paths matched complete model sets.")}</span>}
                {shown.slice(0, linkLimit).map(({ profile: p, status, file }, i) => (
                  <div key={i} className="dash-entry">
                    <div>
                      <strong>{hidden ? t("Profile {i}", { i: i + 1 }) : p.name}</strong> · {ENGINE_NAMES[p.engine]}
                      <div className="dash-context small">
                        <Badge tone={status === "Found" ? "ok" : "warn"}>{status}</Badge>
                        {!hidden && <span>{modelText(p.model)}</span>}
                        <span>{t("Context {context}", { context: p.context })}{" · "}{t("slots {parallel}", { parallel: p.parallel })}{" · "}{t("thinking {thinking}", { thinking: t(p.thinking) })}</span>
                      </div>
                    </div>
                    {open && (
                      <div className="row">
                        {file && !file.mmproj && !file.extra_shard && <Button size="sm" onClick={() => open("models", "select:" + file.path)}>{t("Inspect model")}</Button>}
                        <Button size="sm" onClick={() => open("profiles", selectProfileIntent(p.name))}>{t("Review profile")}</Button>
                      </div>
                    )}
                  </div>
                ))}
                {shown.length > linkLimit && <div><Button size="sm" onClick={() => setLinkLimit(linkLimit + 10)}>{t("Show more paths")}</Button></div>}
              </div>
            )}
          </Card>
        </Section>
      )}
    </>
  );
}
