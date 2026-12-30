// A second look before a download that spills to RAM, cannot run here, or does not fit on the disk.
import { t } from "../../lib/i18n";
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
          <Button variant="ghost" onClick={onCancel}>{t("Cancel")}</Button>
          {s && onSmaller && (
            <Button variant="primary" icon="download" onClick={onSmaller}>
              {t("Download {label} instead", { label: s.label })}
            </Button>
          )}
          <Button variant={s && onSmaller ? "secondary" : "primary"} onClick={onConfirm}>{t("Download anyway")}</Button>
        </>
      }
    >
      <div className="stack">
        {warning.reasons.map((r) => (
          <p key={r} style={{ margin: 0 }}>{r}</p>
        ))}
        {s && (
          <p className="small muted" style={{ margin: 0 }}>
            {s.fit === "fits" ? t("{label} from the same repository is {size} and likely fits your GPU.", { label: s.label, size: bytes(s.bytes) }) : t("{label} from the same repository is {size} and may fit your GPU with little room for context.", { label: s.label, size: bytes(s.bytes) })}
          </p>
        )}
      </div>
    </Modal>
  );
}
