// Links to benchmarks made by other people: GPU, memory, CPU, disk, stability and local AI.
// Links only. Anvil never downloads, runs or reads results from any of them.
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { useExperience } from "../lib/experience";
import { benchmarksFor, OTHER_BENCHMARKS_CHECKED, TEST_OS_LABEL, type OtherBenchmark, type TestOs } from "../lib/otherBenchmarks";
import { Card, Chip, PageHeader, Section, SegmentedControl, Skeleton } from "../components/ui";

type Filter = TestOs | "all";

function BenchmarkRow({ tool }: { tool: OtherBenchmark }) {
  return (
    <Card className="tool-card skill-row" aria-label={tool.name} role="group">
      <div className="tool-card-name other-bench-name">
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
      </div>
    </Card>
  );
}

export default function OtherBenchmarks() {
  const { showGuidance } = useExperience();
  // null until this computer's system is known, so the list does not jump.
  const [filter, setFilter] = useState<Filter | null>(null);

  useEffect(() => {
    let live = true;
    api.appInfo()
      .then((info) => { if (live) setFilter((f) => f ?? (info.os in TEST_OS_LABEL ? info.os : "all")); })
      .catch(() => { if (live) setFilter((f) => f ?? "all"); });
    return () => { live = false; };
  }, []);

  const groups = useMemo(() => (filter ? benchmarksFor(filter) : []), [filter]);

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
          <SegmentedControl<Filter>
            label="System"
            value={filter}
            onChange={setFilter}
            options={[
              ...(Object.keys(TEST_OS_LABEL) as TestOs[]).map((id) => ({ id, label: TEST_OS_LABEL[id] })),
              { id: "all", label: "All" },
            ]}
          />
          <div className="other-bench-groups">
            {groups.map((g) => (
              <Section key={g.id} title={g.title} hint={g.why}>
                <div className="tools-grid skills-list">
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
