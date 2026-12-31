import { t } from "../../lib/i18n";
import { useState, type ReactNode } from "react";
import type { ChatAttachment } from "../../lib/api";
import { IMAGE_TYPES } from "../../lib/attachments";
import { placeLabel, sourcesOf } from "../../lib/sourceFolder";
import { Button, Icon, Modal } from "../ui";

/** Only the formats the file picker embeds. Never turn an imported path or URL into a request. */
export function embeddedImage(file: ChatAttachment) {
  return file.kind === "image" && IMAGE_TYPES.some(mime => file.data.startsWith(`data:${mime};base64,`));
}

/** The read-only field lets the user copy manually if the clipboard permission is denied. */
export function TextPreview({ title, text, label, copyLabel, onClose, children, action }: {
  title: string;
  text: string;
  label: string;
  copyLabel: string;
  onClose: () => void;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  async function copy() {
    setStatus("copying");
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <Modal title={title} onClose={onClose} width={700} className="chat-preview" footer={
      <>
        <Button icon="copy" onClick={() => void copy()} disabled={status === "copying"}>{copyLabel}</Button>
        {action}
      </>
    }>
      {children}
      <textarea readOnly aria-label={label} spellCheck={false} value={text} data-autofocus />
      {status === "copied" && <p role="status">{t("Copied to clipboard.")}</p>}
      {status === "failed" && <p role="alert">{t("Clipboard unavailable. Select the text above to copy it manually.")}</p>}
    </Modal>
  );
}

/** The parts of a folder one message was answered with: which files, where in them, and the text. */
function FolderParts({ file }: { file: ChatAttachment }) {
  const [preview, setPreview] = useState(false);
  const sources = sourcesOf(file.data);
  return (
    <>
      <details className="folder-parts">
        <summary>
          <Icon name="folder" size={13} />{" "}
          {sources.length === 0 ? t("{name}: only its list of files", { name: file.name }) : sources.length === 1 ? t("{name}: 1 file used", { name: file.name }) : t("{name}: {n} files used", { name: file.name, n: sources.length })}
        </summary>
        <ul>
          {sources.map((s) => <li key={s.path}><code>{s.path}</code> <span className="subtle">{s.places.map(placeLabel).join(", ")}</span></li>)}
        </ul>
        <button type="button" className="link-button" onClick={() => setPreview(true)}>{t("Show what the model got")}</button>
      </details>
      {preview && <TextPreview title={file.name} label={t("Parts of the folder sent with this message")} text={file.data} copyLabel={t("Copy text")} onClose={() => setPreview(false)} />}
    </>
  );
}

export function LocalAttachment({ file }: { file: ChatAttachment }) {
  return file.from_folder ? <FolderParts file={file} /> : <PlainAttachment file={file} />;
}

function PlainAttachment({ file }: { file: ChatAttachment }) {
  const [preview, setPreview] = useState(false);
  const [failed, setFailed] = useState(false);
  const image = file.kind === "image";
  if (image && (!embeddedImage(file) || failed)) return <span>{t("Image unavailable · {name}", { name: file.name })}</span>;
  return (
    <>
      <button type="button" className="attachment-preview" aria-label={t("Preview {name}", { name: file.name })} onClick={() => setPreview(true)}>
        {image ? <img src={file.data} alt={file.name} onError={() => setFailed(true)} /> : <><Icon name="file" size={13} /> {file.name}</>}
      </button>
      {preview && (image ? (
        <Modal title={file.name} onClose={() => setPreview(false)} width={900} className="chat-preview">
          <img className="attachment-large" src={file.data} alt={file.name} />
        </Modal>
      ) : (
        <TextPreview title={file.name} label={t("Attached text")} text={file.data} copyLabel={t("Copy file text")} onClose={() => setPreview(false)} />
      ))}
    </>
  );
}
