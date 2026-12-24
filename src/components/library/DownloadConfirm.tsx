// A second look before a download that spills to RAM, cannot run here, or does not fit on the disk.
import { bytes } from "../../lib/format";
import { Button, Modal } from "../ui";
import type { DownloadWarning } from "./downloadCheck";

export default function DownloadConfirm({ warning, onCancel, onConfirm, onSmaller }: { warning: DownloadWarning; onCancel: () => void; onConfirm: () => void; onSmaller?: () => void }) {
  const s = warning.smaller;
  return (
    <Modal
      title={warning.title}
      onClose={onCancel}
      width={540}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          {s && onSmaller && (
            <Button variant="primary" icon="download" onClick={onSmaller}>
              {`Download ${s.label} instead`}
            </Button>
          )}
          <Button variant={s && onSmaller ? "secondary" : "primary"} onClick={onConfirm}>Download anyway</Button>
        </>
      }
    >
      <div className="stack">
        {warning.reasons.map((r) => (
          <p key={r} style={{ margin: 0 }}>{r}</p>
        ))}
        {s && (
          <p className="small muted" style={{ margin: 0 }}>
            {s.label} from the same repository is {bytes(s.bytes)} and {s.fit === "fits" ? "likely fits your GPU" : "may fit your GPU with little room for context"}.
          </p>
        )}
      </div>
    </Modal>
  );
}
