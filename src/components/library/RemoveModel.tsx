// Delete a model to free space: every file that goes (all parts, the projector when nothing
// else uses it, the other names the library made for it), what really comes back on the disk,
// and what stops working (engines that saw it, profiles that use it). Nothing goes to the
// Trash: a Trash that keeps a 20 GB model frees nothing.
import { useEffect, useState } from "react";
import { api, type LibraryFile, type RemoveOutcome, type RemovePlan } from "../../lib/api";
import { bytes, errorText } from "../../lib/format";
import { Button, Modal, Notice } from "../ui";

/** The sentence under the title: what is deleted and what comes back. Pure. */
export function removeSummary(p: RemovePlan): string {
  const files = p.items.length === 1 ? "1 file" : `${p.items.length} files`;
  if (p.unseen_links) return `Deletes ${files}. The space may not come back: another name of this file lives outside the folders Anvil scans.`;
  return `Deletes ${files} and frees ${bytes(p.freed_bytes)}. This cannot be undone.`;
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
      title={`Delete ${file.file_name}?`}
      onClose={busy ? () => {} : onClose}
      width={600}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="danger" icon="trash" disabled={!plan} loading={busy} onClick={() => void remove()}>
            {plan && !plan.unseen_links ? `Delete and free ${bytes(plan.freed_bytes)}` : "Delete"}
          </Button>
        </>
      }
    >
      <div className="stack small">
        {!plan && !error && <p className="muted" style={{ margin: 0 }}>Checking what this deletes...</p>}
        {plan && (
          <>
            <p style={{ margin: 0 }}>{removeSummary(plan)}</p>
            <ul className="mono" style={{ margin: 0, paddingLeft: 18, overflowWrap: "anywhere" }}>
              {plan.items.map((i) => (
                <li key={i.path}>
                  {i.path} <span className="muted">{i.link ? "(another name of the file above)" : bytes(i.size)}</span>
                </li>
              ))}
            </ul>
            {plan.kept_projectors.length > 0 && <p className="muted" style={{ margin: 0 }}>The vision projector stays: other models in that folder use it.</p>}
            {plan.engines.length > 0 && <Notice tone="warn">{plan.engines.join(" and ")} also had this model in its own folder; it will not see it any more.</Notice>}
            {plan.profiles.length > 0 && (
              <Notice tone="warn">
                {plan.profiles.length === 1 ? `Profile ${plan.profiles[0]} uses` : `Profiles ${plan.profiles.join(", ")} use`} this model and will not start until pointed at another file.
              </Notice>
            )}
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}
