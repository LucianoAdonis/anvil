import { t } from "../../lib/i18n";
import { SHORTCUTS } from "../../lib/shortcuts";
import { Modal } from "../ui";

/** The keyboard cheat sheet ("?"). */
export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  const groups = [t("General"), t("Go to"), t("Editing"), t("Chat")] as const;
  return (
    <Modal title={t("Keyboard shortcuts")} onClose={onClose} width={560}>
      <div className="shortcut-groups">
        {groups.map((g) => (
          <section key={g}>
            <h3 className="fieldset-title">{t(g)}</h3>
            <dl className="shortcut-list">
              {SHORTCUTS.filter((s) => s.group === g).map((s) => (
                <div key={s.id} className="shortcut-row">
                  <dt className="kbd-row">{s.keys.map((k) => <kbd key={k}>{k}</kbd>)}</dt>
                  <dd>{t(s.label)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
