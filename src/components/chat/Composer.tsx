// The message box: grows with its text, takes files by drag and drop, paste or the picker, and
// stays at the bottom of the thread.
import { rich, t } from "../../lib/i18n";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import type { ChatAttachment } from "../../lib/api";
import { embeddedImage } from "./LocalAttachment";
import { ATTACH_ACCEPT } from "../../lib/attachments";
import { pageCount, pagesLabel } from "../../lib/documents";
import { Button, Icon } from "../ui";

/** "12 pages" for a PDF or slides, else nothing. */
function pageLabel(a: ChatAttachment): string | null {
  return a.kind === "text" && pageCount(a.data) > 0 ? pagesLabel(a.data) : null;
}

export function Composer({ value, onChange, attachments, onRemoveAttachment, onFiles, onSend, onStop, canSend, busy, placeholder, notice, source, locked, editing, onCancelEdit, onArrowUp, inputRef }: {
  value: string;
  onChange: (v: string) => void;
  attachments: ChatAttachment[];
  onRemoveAttachment: (i: number) => void;
  onFiles: (files: File[]) => void;
  onSend: () => void;
  onStop: () => void;
  canSend: boolean;
  busy: boolean;
  placeholder: string;
  notice?: ReactNode;
  /** The folder this chat asks about (SourceFolder.tsx). */
  source?: ReactNode;
  /** The message is being prepared: its text must not change. */
  locked?: boolean;
  editing: boolean;
  onCancelEdit: () => void;
  onArrowUp: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);

  // Grow with the text, up to the CSS max height.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value, inputRef]);

  return (
    <div className="composer">
      {editing && (
        <div className="composer-editing">
          <Icon name="pencil" size={13} />{" "}{t("Editing a message: sending replaces it and every message after it.")}
          <button type="button" className="link-button" onClick={onCancelEdit}>{t("Cancel")}</button>
        </div>
      )}
      {source}
      {notice}
      {attachments.length > 0 && (
        <ul className="attachments" aria-label={t("Attachments")}>
          {attachments.map((a, i) => (
            <li key={`${a.name}-${i}`} className={`attachment ${a.kind}`}>
              {embeddedImage(a) ? <img src={a.data} alt="" /> : <Icon name="file" size={14} />}
              <span className="truncate">{a.name}</span>
              {pageLabel(a) && <span className="subtle attachment-pages">{pageLabel(a)}</span>}
              <button type="button" aria-label={t("Remove {name}", { name: a.name })} onClick={() => onRemoveAttachment(i)}><Icon name="x" size={12} /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-box">
        <Button variant="ghost" size="sm" icon="paperclip" aria-label={t("Attach images, PDFs, documents or text files")} title={t("Attach images, PDFs, documents or text files")} onClick={() => fileRef.current?.click()} />
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          accept={ATTACH_ACCEPT}
          data-testid="attach-input"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) onFiles(files);
          }}
        />
        <textarea
          ref={inputRef}
          aria-label={t("Message")}
          rows={1}
          readOnly={locked}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData?.files ?? []);
            if (files.length > 0) {
              e.preventDefault();
              onFiles(files);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSend) onSend();
            } else if (e.key === "ArrowUp" && value === "" && attachments.length === 0) {
              e.preventDefault();
              onArrowUp();
            } else if (e.key === "Escape" && editing) {
              e.preventDefault();
              e.stopPropagation();
              onCancelEdit();
            }
          }}
        />
        {busy && <Button type="button" variant="danger" icon="stop" onClick={onStop} title={t("Stop (Esc)")}>{t("Stop")}</Button>}
        <Button type="button" variant="primary" icon="send" onClick={onSend} disabled={!canSend}>{editing ? t("Resend") : t("Send")}</Button>
      </div>
      <div className="composer-hint">
        <span>{rich("{enter} to send", { enter: <kbd>Enter</kbd> })}</span>
        <span>{rich("{shift} + {enter} for a new line", { shift: <kbd>Shift</kbd>, enter: <kbd>Enter</kbd> })}</span>
        <span className="hide-narrow">{rich("{esc} stops a reply", { esc: <kbd>Esc</kbd> })}</span>
      </div>
    </div>
  );
}
