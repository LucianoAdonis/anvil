// Suggested replies above the message box: chips that fill the box (or send, per chat), a
// "Suggesting replies" row while the model is asked, and buttons to cancel or ask again.
import { Icon } from "../ui";

export function ReplySuggestions({ suggestions, loading, sends, onPick, onCancel, onRefresh, onHide }: {
  suggestions: string[];
  loading: boolean;
  /** Clicking sends the reply instead of putting it in the message box. */
  sends: boolean;
  onPick: (text: string) => void;
  onCancel: () => void;
  onRefresh: () => void;
  onHide: () => void;
}) {
  if (!loading && suggestions.length === 0) return null;
  return (
    <div className="reply-suggestions" role="group" aria-label="Suggested replies">
      {loading ? (
        <span className="reply-suggestions-status" role="status">
          <Icon name="sparkles" size={12} /> Suggesting replies
          <span className="typing" aria-hidden="true"><i /><i /><i /></span>
          <button type="button" className="link-button" onClick={onCancel}>Cancel</button>
        </span>
      ) : (
        <>
          <Icon name="sparkles" size={12} className="reply-suggestions-icon" />
          {suggestions.map((s) => (
            <button key={s} type="button" className="reply-chip" title={sends ? "Send this reply" : "Put this reply in the message box"} onClick={() => onPick(s)}>
              {s}
            </button>
          ))}
          <button type="button" className="reply-chip-tool" aria-label="Suggest other replies" title="Suggest other replies" onClick={onRefresh}><Icon name="refresh" size={12} /></button>
          <button type="button" className="reply-chip-tool" aria-label="Hide suggested replies" title="Hide" onClick={onHide}><Icon name="x" size={12} /></button>
        </>
      )}
    </div>
  );
}
