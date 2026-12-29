import { useState } from "react";
import type { OtherBenchmark } from "../../lib/otherBenchmarks";
import { Icon, Modal } from "../ui";
import ToolServerIcon from "./ToolServerIcon";

// The small picture beside each entry of Other benchmarks: a real screenshot where one may be
// shipped (provenance: docs/OTHER-BENCHMARKS.md), else a card for its GitHub page or website.
// Everything is drawn from the app itself, so opening the page contacts no one.
const files = import.meta.glob("../../assets/previews/*.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

export function previewUrl(id: string): string | null {
  return files[`../../assets/previews/${id}.webp`] ?? null;
}

export const repoUrl = (repo: string) => `https://github.com/${repo}`;

export function BenchmarkPreview({ tool }: { tool: OtherBenchmark }) {
  const [open, setOpen] = useState(false);
  const shot = tool.shot ? previewUrl(tool.id) : null;
  if (shot) {
    return (
      <>
        <button type="button" className="bench-preview bench-shot" aria-label={`Enlarge the ${tool.name} screenshot`} onClick={() => setOpen(true)}>
          <img src={shot} alt="" loading="lazy" draggable={false} />
        </button>
        {open && (
          <Modal title={tool.name} width={900} onClose={() => setOpen(false)}>
            <img className="bench-shot-full" src={shot} alt={tool.shot} />
            <p className="small muted">{tool.shot}</p>
          </Modal>
        )}
      </>
    );
  }
  const [owner, name] = tool.repo?.split("/") ?? [];
  const host = new URL(tool.url).hostname.replace(/^www\./, "");
  return (
    <a className="bench-preview bench-card" href={tool.repo ? repoUrl(tool.repo) : tool.url} target="_blank" rel="noreferrer"
      aria-label={tool.repo ? `${tool.name} on GitHub: ${tool.repo}` : `${tool.name} website: ${host}`}>
      {tool.repo ? <ToolServerIcon id="github" name="GitHub" size={20} /> : <Icon name="globe" size={18} />}
      {tool.repo
        ? <span className="bench-card-name"><span>{owner}/</span><strong>{name}</strong></span>
        : <span className="bench-card-name"><strong>{host}</strong></span>}
    </a>
  );
}
