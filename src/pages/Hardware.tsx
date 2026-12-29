import { useState, useEffect, useRef, useCallback } from "react";
import { api, storageApi } from "../lib/api";
import type { HardwareAdvice, HardwareInfo, StorageDrive } from "../lib/api";
import { errorText } from "../lib/format";
import { gib } from "../lib/rig";
import { useExperience } from "../lib/experience";
import { useGoTo } from "../lib/nav";
import { Badge, Button, Card, EmptyState, Notice, PageHeader, ProgressBar, Section, Skeleton, Stat } from "../components/ui";
import StorageSection from "../components/storage/StorageSection";
import HardwareChecks from "../components/hardware/HardwareChecks";
import GpuLimitCard from "../components/hardware/GpuLimitCard";
import UpgradeAdvisor from "../components/hardware/UpgradeAdvisor";
import PcView from "../components/hardware/PcView";

const VENDOR: Record<string, string> = { nvidia: "NVIDIA", amd: "AMD", intel: "Intel", apple: "Apple", none: "Unknown" };

export default function Hardware() {
  const [info, setInfo] = useState<HardwareInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [advice, setAdvice] = useState<HardwareAdvice | null>(null);
  const [adviceError, setAdviceError] = useState<string | null>(null);
  const [adviceLoading, setAdviceLoading] = useState(true);
  const [drives, setDrives] = useState<StorageDrive[]>([]);
  const { showGuidance } = useExperience();
  const goTo = useGoTo();

  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    const current = () => request.current === id;
    setLoading(true);
    setError(null);
    setAdviceLoading(true);
    setAdviceError(null);
    api.hardwareAdvice()
      .then((data) => { if (current()) setAdvice(data); })
      .catch((e) => { if (current()) { setAdvice(null); setAdviceError(errorText(e)); } })
      .finally(() => { if (current()) setAdviceLoading(false); });
    // Drives for the PC view. The Storage section reads the same cached view.
    Promise.resolve()
      .then(() => storageApi.overview(false))
      .then((v) => { if (current()) setDrives(v?.drives ?? []); })
      .catch(() => { if (current()) setDrives([]); });
    try {
      const data = await api.hardware();
      if (current()) setInfo(data);
    } catch (e) {
      if (current()) setError(errorText(e));
    } finally {
      if (current()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="page">
      <PageHeader
        title="Hardware"
        description={showGuidance ? "What Anvil sees on this machine. Model fit estimates and engine recommendations use these numbers." : undefined}
        actions={<>
          <Button variant="ghost" onClick={() => goTo("other-benchmarks")}>Other benchmarks</Button>
          <Button icon="refresh" loading={loading} onClick={load}>Refresh</Button>
        </>}
      />

      {loading && !info && (
        <div className="stack">
          <Notice>
            <span role="status">Reading this machine...</span>
          </Notice>
          <div className="grid-tiles">
            {[0, 1, 2].map((i) => <Skeleton key={i} height={88} />)}
          </div>
        </div>
      )}

      {error && <Notice tone="error">{error}{info && " Previous hardware details are still shown."}</Notice>}

      {info && (
        <>
          <div className="grid-tiles">
            <Stat label="CPU" text value={info.cpu_brand} hint={`${info.cpu_cores} cores, ${info.cpu_threads} threads`} />
            <Stat label="Memory" value={gib(info.ram_total_bytes)} unit="GiB" hint={`${gib(info.ram_available_bytes)} GiB available`}>
              <ProgressBar label="Memory in use" value={info.ram_total_bytes - info.ram_available_bytes} max={info.ram_total_bytes} />
            </Stat>
            <Stat label="Operating system" text value={info.os} hint={info.os_version ?? undefined} />
          </div>

          <Section title="GPUs" hint={info.gpus.length ? undefined : "None detected"}>
            {info.gpus.length === 0 ? (
              <EmptyState icon="hardware" title="No GPU detected">
                Models run on the CPU. Smaller quants and shorter contexts help.
              </EmptyState>
            ) : (
              <div className="grid-cards">
                {info.gpus.map((gpu, idx) => {
                  const duplicate = info.gpus.some((other, i) => i !== idx && other.name === gpu.name);
                  const label = duplicate ? `${gpu.name} (adapter ${idx + 1})` : gpu.name;
                  const shared = gpu.unified || gpu.vendor === "apple";
                  const capacity = gpu.vram_total_mb > 0 ? (gpu.vram_total_mb / 1024).toFixed(1) : null;
                  const used = !shared && capacity && gpu.vram_used_mb != null && gpu.vram_used_mb <= gpu.vram_total_mb ? gpu.vram_used_mb : null;
                  return (
                    <Card key={idx} className="gpu-card">
                      <div className="card-head">
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <h3>{label}</h3>
                          <div className="small muted">{gpu.driver ? `Driver ${gpu.driver}` : "Driver unknown"}</div>
                        </div>
                        <Badge>{VENDOR[gpu.vendor] ?? gpu.vendor}</Badge>
                      </div>
                      <div className="stack" style={{ gap: 6 }}>
                        <div className="row" style={{ justifyContent: "space-between" }}>
                          <span className="list-label">{shared ? "Shared RAM budget" : "VRAM"}</span>
                          <span className="small muted">
                            {used != null ? <><span className="fig">{(used / 1024).toFixed(1)}</span> GiB used of <span className="fig">{capacity}</span> GiB</>
                              : capacity ? <><span className="fig">{capacity}</span> GiB</> : "Capacity unavailable"}
                          </span>
                        </div>
                        {used != null && <ProgressBar label={`${label} memory in use`} value={used} max={gpu.vram_total_mb} size="lg" tone={used / gpu.vram_total_mb > 0.9 ? "warn" : undefined} />}
                      </div>
                      <div className="kv-grid">
                        <div className="kv"><div className="k">{shared ? "Memory" : "Free"}</div><div className="v">{shared ? "Shared" : used == null ? "n/a" : `${((gpu.vram_total_mb - used) / 1024).toFixed(1)} GiB`}</div></div>
                        <div className="kv"><div className="k">Load</div><div className="v">{gpu.utilization_pct != null ? `${Math.round(gpu.utilization_pct)}%` : "n/a"}</div></div>
                        <div className="kv"><div className="k">Temperature</div><div className="v">{gpu.temperature_c != null ? `${gpu.temperature_c} °C` : "n/a"}</div></div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </Section>

          <HardwareChecks />

          <GpuLimitCard />

          <UpgradeAdvisor advice={advice} error={adviceError} loading={adviceLoading} />

          <PcView hw={info} details={advice?.details ?? null} drives={drives} suggestions={advice?.suggestions ?? []} />

          <StorageSection />
        </>
      )}
    </div>
  );
}
