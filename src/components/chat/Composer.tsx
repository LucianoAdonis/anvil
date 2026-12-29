// The message box: grows with its text, takes files by drag and drop, paste or the picker, and
// stays at the bottom of the thread.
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

export function Composer({ value, onChange, attachments, onRemoveAttachment, onFiles, onSend, onStop, canSend, busy, placeholder, notice, editing, onCancelEdit, onArrowUp, inputRef }: {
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
          <Icon name="pencil" size={13} /> Editing a message: sending replaces it and every message after it.
          <button type="button" className="link-button" onClick={onCancelEdit}>Cancel</button>
        </div>
      )}
      {notice}
      {attachments.length > 0 && (
        <ul className="attachments" aria-label="Attachments">
          {attachments.map((a, i) => (
            <li key={`${a.name}-${i}`} className={`attachment ${a.kind}`}>
              {embeddedImage(a) ? <img src={a.data} alt="" /> : <Icon name="file" size={14} />}
              <span className="truncate">{a.name}</span>
              {pageLabel(a) && <span className="subtle attachment-pages">{pageLabel(a)}</span>}
              <button type="button" aria-label={`Remove ${a.name}`} onClick={() => onRemoveAttachment(i)}><Icon name="x" size={12} /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-box">
        <Button variant="ghost" size="sm" icon="paperclip" aria-label="Attach images, PDFs, documents or text files" title="Attach images, PDFs, documents or text files" onClick={() => fileRef.current?.click()} />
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
          aria-label="Message"
          rows={1}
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
        {busy && <Button type="button" variant="danger" icon="stop" onClick={onStop} title="Stop (Esc)">Stop</Button>}
        <Button type="button" variant="primary" icon="send" onClick={onSend} disabled={!canSend}>{editing ? "Resend" : "Send"}</Button>
      </div>
      <div className="composer-hint">
        <span><kbd>Enter</kbd> to send</span>
        <span><kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line</span>
        <span className="hide-narrow"><kbd>Esc</kbd> stops a reply</span>
      </div>
    </div>
  );
}
