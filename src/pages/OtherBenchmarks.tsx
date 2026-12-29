// Links to benchmarks made by other people: GPU, memory, CPU, disk, stability and local AI.
// Links only. Anvil never downloads, runs or reads results from any of them.
import { useEffect, useMemo, useState } from "react";
import { BenchmarkPreview, repoUrl } from "../components/tools/BenchmarkPreview";
import { api } from "../lib/api";
import { useExperience } from "../lib/experience";
import { INTENT_EVENT, takeIntent } from "../lib/intents";
import { benchmarksFor, countTools, OTHER_BENCHMARKS_CHECKED, TEST_OS_LABEL, toolFromIntent, type OtherBenchmark, type TestOs } from "../lib/otherBenchmarks";
import { Button, Card, Chip, EmptyState, PageHeader, Section, SegmentedControl, Skeleton } from "../components/ui";

type Filter = TestOs | "all";

function BenchmarkRow({ tool }: { tool: OtherBenchmark }) {
  return (
    <Card className="tool-card bench-row" aria-label={tool.name} role="group">
      <BenchmarkPreview tool={tool} />
      <div className="tool-card-name">
        <h3>{tool.name}</h3>
        <span className="small muted">{tool.maker}</span>
      </div>
      <div className="small tool-card-summary">
        {tool.summary}
        {tool.caution && <span className="other-bench-caution">{tool.caution}</span>}
      </div>
      <div className="tool-card-badges">
        {tool.os.map((os) => <Chip key={os}>{TEST_OS_LABEL[os]}</Chip>)}
        <Chip>{tool.cost}</Chip>
      </div>
      <div className="tool-card-actions">
        <a className="small" href={tool.url} target="_blank" rel="noreferrer" aria-label={`Open the ${tool.name} website`}>Website</a>
        {tool.shot && tool.repo && !tool.url.startsWith("https://github.com/") && (
          <a className="small" href={repoUrl(tool.repo)} target="_blank" rel="noreferrer" aria-label={`Open ${tool.name} on GitHub`}>GitHub</a>
        )}
      </div>
    </Card>
  );
}

export default function OtherBenchmarks() {
  const { showGuidance } = useExperience();
  // null until this computer's system is known, so the list does not jump.
  const [filter, setFilter] = useState<Filter | null>(null);
  const [query, setQuery] = useState("");

  // The command palette asks for one tool, which may be for another system.
  useEffect(() => {
    const apply = () => {
      const tool = toolFromIntent(takeIntent("other-benchmarks"));
      if (!tool) return;
      setFilter("all");
      setQuery(tool.name);
    };
    apply();
    window.addEventListener(INTENT_EVENT, apply);
    return () => window.removeEventListener(INTENT_EVENT, apply);
  }, []);

  useEffect(() => {
    let live = true;
    api.appInfo()
      .then((info) => { if (live) setFilter((f) => f ?? (info.os in TEST_OS_LABEL ? info.os : "all")); })
      .catch(() => { if (live) setFilter((f) => f ?? "all"); });
    return () => { live = false; };
  }, []);

  const groups = useMemo(() => (filter ? benchmarksFor(filter, query) : []), [filter, query]);
  const searching = query.trim() !== "";
  const found = countTools(groups);
  const elsewhere = searching && filter && filter !== "all" ? countTools(benchmarksFor("all", query)) - found : 0;

  return (
    <div className="page">
      <PageHeader
        title="Other benchmarks"
        description={showGuidance ? "Tests made by other people, for the parts of a computer Anvil does not measure and for a second opinion on the parts it does." : undefined}
      />
      <p className="small muted other-bench-note">
        Anvil has no ties to these projects. It only links to their own websites and does not install, run or read results from them.
        Links checked on {OTHER_BENCHMARKS_CHECKED}. Scores from different tools do not compare with each other.
      </p>
      {!filter ? <Skeleton height={240} /> : (
        <>
          <div className="glossary-tools bench-tools">
            <label className="glossary-search">
              <span className="sr-only">Search other benchmarks</span>
              <input type="search" value={query} placeholder="Search: RAM, SSD, stress test, temperature..." onChange={(e) => setQuery(e.target.value)} />
            </label>
            <SegmentedControl<Filter>
              label="System"
              value={filter}
              onChange={setFilter}
              options={[
                ...(Object.keys(TEST_OS_LABEL) as TestOs[]).map((id) => ({ id, label: TEST_OS_LABEL[id] })),
                { id: "all", label: "All" },
              ]}
            />
          </div>
          {searching && (
            <div className="row bench-found">
              <span className="small muted" role="status">{found} {found === 1 ? "match" : "matches"}{elsewhere > 0 ? `, ${elsewhere} more for other systems` : ""}</span>
              {elsewhere > 0 && <Button size="sm" variant="ghost" onClick={() => setFilter("all")}>Show all systems</Button>}
            </div>
          )}
          {searching && found === 0 && (
            <EmptyState icon="search" title="No tool matches">Try the part you want to test, such as GPU, memory or disk.</EmptyState>
          )}
          <div className="other-bench-groups">
            {groups.map((g) => (
              <Section key={g.id} title={g.title} hint={g.why}>
                <div className="tools-grid bench-list">
                  {g.tools.map((t) => <BenchmarkRow key={t.id} tool={t} />)}
                </div>
              </Section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
