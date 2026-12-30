// Delete a model to free space: every file that goes (all parts, the projector when nothing
// else uses it, the other names the library made for it), what really comes back on the disk,
// and what stops working (engines that saw it, profiles that use it). Nothing goes to the
// Trash: a Trash that keeps a 20 GB model frees nothing.
import { t } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { api, type LibraryFile, type RemoveOutcome, type RemovePlan } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Button, Modal, Notice } from "../ui";

/** The sentence under the title: what is deleted and what comes back. Pure. */
export function removeSummary(p: RemovePlan): string {
  const files = p.items.length === 1 ? t("1 file") : t("{items} files", { items: p.items.length });
  if (p.unseen_links) return t("Deletes {files}. The space may not come back: another name of this file lives outside the folders Anvil scans.", { files });
  return t("Deletes {files} and frees {freed_bytes}. This cannot be undone.", { files, freed_bytes: bytes(p.freed_bytes) });
}

export default function RemoveModel({ file, onClose, onRemoved }: { file: LibraryFile; onClose: () => void; onRemoved: (o: RemoveOutcome) => void }) {
  const [plan, setPlan] = useState<RemovePlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => api.libraryRemovePlan(file.path))
      .then((p) => { if (live) setPlan(p); })
      .catch((e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [file.path]);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      onRemoved(await api.libraryRemove(file.path));
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t("Delete {file_name}?", { file_name: file.file_name })}
      onClose={busy ? () => {} : onClose}
      width={600}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t("Cancel")}</Button>
          <Button variant="danger" icon="trash" disabled={!plan} loading={busy} onClick={() => void remove()}>
            {plan && !plan.unseen_links ? t("Delete and free {freed_bytes}", { freed_bytes: bytes(plan.freed_bytes) }) : t("Delete")}
          </Button>
        </>
      }
    >
      <div className="stack small">
        {!plan && !error && <p className="muted" style={{ margin: 0 }}>{t("Checking what this deletes...")}</p>}
        {plan && (
          <>
            <p style={{ margin: 0 }}>{removeSummary(plan)}</p>
            <ul className="mono" style={{ margin: 0, paddingLeft: 18, overflowWrap: "anywhere" }}>
              {plan.items.map((i) => (
                <li key={i.path}>
                  {i.path} <span className="muted">{i.link ? t("(another name of the file above)") : bytes(i.size)}</span>
                </li>
              ))}
            </ul>
            {plan.kept_projectors.length > 0 && <p className="muted" style={{ margin: 0 }}>{t("The vision projector stays: other models in that folder use it.")}</p>}
            {plan.engines.length > 0 && <Notice tone="warn">{t("{engines} also had this model in its own folder; it will not see it any more.", { engines: plan.engines.join(", ") })}</Notice>}
            {plan.profiles.length > 0 && (
              <Notice tone="warn">
                {plan.profiles.length === 1 ? t("Profile {profiles} uses this model and will not start until pointed at another file.", { profiles: plan.profiles[0] }) : t("Profiles {profiles} use this model and will not start until pointed at another file.", { profiles: plan.profiles.join(", ") })}
              </Notice>
            )}
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}
