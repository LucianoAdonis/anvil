import { useState, useEffect } from "react";
import { api, storageApi } from "../lib/api";
import type { HardwareAdvice, HardwareInfo, StorageDrive } from "../lib/api";
import { bytes, errorText } from "../lib/format";
import { useExperience } from "../lib/experience";
import { Badge, Button, Card, EmptyState, Icon, Notice, PageHeader, ProgressBar, Section, Skeleton, Stat } from "../components/ui";
import StorageSection from "../components/storage/StorageSection";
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

  const loadAdvice = async () => {
    setAdviceLoading(true);
    setAdviceError(null);
    try {
      setAdvice(await api.hardwareAdvice());
    } catch (e) {
      setAdviceError(errorText(e));
    } finally {
      setAdviceLoading(false);
    }
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    void loadAdvice();
    // Drives for the PC view; the Storage section below reads the same (cached) view.
    Promise.resolve()
      .then(() => storageApi.overview(false))
      .then((v) => setDrives(v?.drives ?? []))
      .catch(() => {});
    try {
      const data = await api.hardware();
      setInfo(data);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="page">
      <PageHeader
        eyebrow="System"
        title="Hardware"
        description={showGuidance ? "What Anvil sees on this machine. Model fit estimates and engine recommendations use these numbers." : undefined}
        actions={<Button icon="refresh" loading={loading} onClick={load}>Refresh</Button>}
      />

      {loading && !info && (
        <div className="stack">
          <Notice>
            <span role="status">Reading this machine...</span>
          </Notice>
          <div className="grid-tiles">
            {[0, 1, 2].map((i) => <Skeleton key={i} height={110} style={{ borderRadius: 13 }} />)}
          </div>
        </div>
      )}

      {error && <Notice tone="error">{error}</Notice>}

      {info && !error && (
        <>
          <div className="grid-tiles">
            <Stat label="CPU" icon="hardware" value={<span style={{ fontSize: 17, letterSpacing: "-0.01em" }}>{info.cpu_brand}</span>} hint={`${info.cpu_cores} cores, ${info.cpu_threads} threads`} />
            <Stat label="Memory" icon="memory" value={bytes(info.ram_total_bytes)} hint={`${bytes(info.ram_available_bytes)} available`}>
              <ProgressBar label="Memory in use" value={info.ram_total_bytes - info.ram_available_bytes} max={info.ram_total_bytes} />
            </Stat>
            <Stat label="Operating system" icon="monitor" value={info.os} hint={info.os_version ?? undefined} />
          </div>

          <Section title="GPUs" hint={info.gpus.length ? undefined : "None detected"}>
            {info.gpus.length === 0 ? (
              <EmptyState icon="hardware" title="No GPU detected">
                Models run on the CPU. Smaller quants and shorter contexts help.
              </EmptyState>
            ) : (
              <div className="grid-cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(420px, 1fr))" }}>
                {info.gpus.map((gpu, idx) => {
                  const usedPct = gpu.vram_used_mb != null ? gpu.vram_used_mb / gpu.vram_total_mb : null;
                  return (
                    <Card key={idx}>
                      <div className="card-head">
                        <span className="stat-icon" style={{ width: 36, height: 36, borderRadius: 10 }}><Icon name="hardware" size={19} /></span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <h3>{gpu.name}</h3>
                          <div className="small muted">{gpu.driver ? `Driver ${gpu.driver}` : "Driver unknown"}</div>
                        </div>
                        <Badge>{VENDOR[gpu.vendor] ?? gpu.vendor}</Badge>
                      </div>
                      <div className="stack" style={{ gap: 6 }}>
                        <div className="row" style={{ justifyContent: "space-between" }}>
                          <span className="small" style={{ fontWeight: 600 }}>VRAM</span>
                          <span className="small muted num">
                            {gpu.vram_used_mb != null ? `${gpu.vram_used_mb} MiB used of ${gpu.vram_total_mb} MiB` : `${gpu.vram_total_mb} MiB`}
                          </span>
                        </div>
                        <ProgressBar label={`${gpu.name} memory in use`} value={usedPct} size="lg" tone={usedPct != null && usedPct > 0.9 ? "warn" : undefined} />
                      </div>
                      <div className="kv-grid" style={{ marginTop: 14 }}>
                        <div className="kv"><div className="k">Total</div><div className="v">{(gpu.vram_total_mb / 1024).toFixed(1)} GB</div></div>
                        <div className="kv"><div className="k">Load</div><div className="v">{gpu.utilization_pct != null ? `${Math.round(gpu.utilization_pct)}%` : "n/a"}</div></div>
                        <div className="kv"><div className="k">Temperature</div><div className="v">{gpu.temperature_c != null ? `${gpu.temperature_c} °C` : "n/a"}</div></div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </Section>

          <GpuLimitCard />

          <UpgradeAdvisor advice={advice} error={adviceError} loading={adviceLoading} />

          <PcView hw={info} details={advice?.details ?? null} drives={drives} suggestions={advice?.suggestions ?? []} />

          <StorageSection />
        </>
      )}
    </div>
  );
}
