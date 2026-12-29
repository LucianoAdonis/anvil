// Suggested replies above the message box: chips that fill the box (or send, per chat; a pencil
// on each chip then puts it in the box to edit first), a "Suggesting replies" row while the
// model is asked, and buttons for more, other replies, cancel and hide.
import { t } from "../../lib/i18n";
import { MAX_KEPT_SUGGESTIONS } from "../../lib/chatPresets";
import { Icon } from "../ui";

export function ReplySuggestions({ suggestions, loading, more = false, sends, onPick, onEdit, onCancel, onRefresh, onMore, onHide }: {
  suggestions: string[];
  loading: boolean;
  /** The running request adds to the chips shown ("More"), so they stay. */
  more?: boolean;
  /** Clicking sends the reply instead of putting it in the message box. */
  sends: boolean;
  onPick: (text: string) => void;
  /** Put a suggestion in the message box to edit before sending. */
  onEdit?: (text: string) => void;
  onCancel: () => void;
  onRefresh: () => void;
  /** Ask for more suggestions, different from the ones shown. */
  onMore?: () => void;
  onHide: () => void;
}) {
  if (!loading && suggestions.length === 0) return null;
  const status = loading && (
    <span className="reply-suggestions-status" role="status">
      <Icon name="sparkles" size={12} /> {more ? t("Suggesting more") : t("Suggesting replies")}
      <span className="typing" aria-hidden="true"><i /><i /><i /></span>
      <button type="button" className="link-button" onClick={onCancel}>{t("Cancel")}</button>
    </span>
  );
  if (loading && !more) return <div className="reply-suggestions" role="group" aria-label={t("Suggested replies")}>{status}</div>;
  return (
    <div className="reply-suggestions" role="group" aria-label={t("Suggested replies")}>
      <Icon name="sparkles" size={12} className="reply-suggestions-icon" />
      {suggestions.map((s) => (
        <span key={s} className={`reply-chip-wrap${sends && onEdit ? " editable" : ""}`}>
          <button type="button" className="reply-chip" title={sends ? t("Send this reply") : t("Put this reply in the message box")} onClick={() => onPick(s)}>
            {s}
          </button>
          {sends && onEdit && (
            <button type="button" className="reply-chip-edit" aria-label={t("Edit before sending: {s}", { s })} title={t("Edit before sending")} onClick={() => onEdit(s)}>
              <Icon name="pencil" size={11} />
            </button>
          )}
        </span>
      ))}
      {status}
      {!loading && (
        <>
          {onMore && suggestions.length < MAX_KEPT_SUGGESTIONS && (
            <button type="button" className="reply-chip-tool reply-chip-more" aria-label={t("Suggest more replies")} title={t("Suggest more, different from these")} onClick={onMore}>
              <Icon name="plus" size={12} /><span>{t("More")}</span>
            </button>
          )}
          <button type="button" className="reply-chip-tool" aria-label={t("Suggest other replies")} title={t("Replace with other replies")} onClick={onRefresh}><Icon name="refresh" size={12} /></button>
          <button type="button" className="reply-chip-tool" aria-label={t("Hide suggested replies")} title={t("Hide")} onClick={onHide}><Icon name="x" size={12} /></button>
        </>
      )}
    </div>
  );
}
