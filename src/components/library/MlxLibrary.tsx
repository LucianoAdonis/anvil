// MLX model folders in the library (<models>/mlx/<owner>/<name>), next to the GGUF files.
// Shown only when there is at least one. Run picks MLX-LM (anvil-core model_ops::plan_run).
import ModelIcon from "../ModelIcon";
import { t } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { engineOpsApi, type EngineLocalModel } from "../../lib/api";
import { bytes } from "../../lib/format";
import { Chip } from "../ui";
import RunModelButton from "../engines/RunModelButton";

export default function MlxLibrary() {
  const [models, setModels] = useState<EngineLocalModel[]>([]);
  useEffect(() => {
    let live = true;
    engineOpsApi.localModels("mlxlm").then((m) => { if (live) setModels(m); }).catch(() => {});
    return () => { live = false; };
  }, []);
  if (models.length === 0) return null;
  return (
    <section aria-label={t("MLX models")} style={{ marginTop: 20 }}>
      <div className="section-head">
        <h2>{t("MLX models")}</h2>
        <span className="hint">{models.length === 1 ? t("1 folder") : t("{models} folders", { models: models.length })}{" "}{t("for MLX-LM (Apple Silicon)")}</span>
      </div>
      <div className="model-list">
        {models.map((m) => (
          <div key={m.id} className="model-row" aria-label={m.name}>
            <span className="info">
              <ModelIcon name={m.name} />
              <span className="model-info-text">
                <span className="name">{m.name.split("/").pop()}</span>
                <span className="repo">{m.name}</span>
              </span>
            </span>
            {m.quantization && <Chip accent>{m.quantization}</Chip>}
            {m.size_bytes != null && <span className="size">{bytes(m.size_bytes)}</span>}
            <RunModelButton target={{ path: m.id, file_name: null, name: null }} label={m.name} />
          </div>
        ))}
      </div>
    </section>
  );
}
