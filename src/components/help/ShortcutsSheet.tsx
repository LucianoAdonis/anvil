import { SHORTCUTS } from "../../lib/shortcuts";
import { Modal } from "../ui";

/** The keyboard cheat sheet ("?"). */
export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  const groups = ["General", "Go to", "Editing", "Chat"] as const;
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width={560}>
      <div className="shortcut-groups">
        {groups.map((g) => (
          <section key={g}>
            <h3 className="fieldset-title">{g}</h3>
            <dl className="shortcut-list">
              {SHORTCUTS.filter((s) => s.group === g).map((s) => (
                <div key={s.id} className="shortcut-row">
                  <dt className="kbd-row">{s.keys.map((k) => <kbd key={k}>{k}</kbd>)}</dt>
                  <dd>{s.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
