// Folders (default model, settings and system prompt for the chats inside) and memories
// (notes added to the system prompt), in one drawer. Everything is stored in the Anvil home.
import { useState } from "react";
import { chatApi, type ChatAvatars, type ChatFolder, type ChatLibrary, type ChatMemory, type ChatSettings, type Thinking } from "../../lib/api";
import { DEFAULT_AVATARS } from "../../lib/chatView";
import { AvatarEditor } from "./Avatar";
import { errorText } from "../../lib/format";
import { Button, Drawer, Icon, Modal, Notice, SegmentedControl, Toggle, useToast } from "../ui";

export type LibraryTab = "folders" | "memories" | "avatars";

/** The app-wide avatars, saved with an explicit button so a half-made choice is not stored. */
function AvatarsTab({ library, onChange }: { library: ChatLibrary; onChange: (lib: ChatLibrary) => void }) {
  const notify = useToast();
  const stored = library.avatars ?? DEFAULT_AVATARS;
  const [draft, setDraft] = useState<ChatAvatars>(stored);
  const [error, setError] = useState<string | null>(null);
  const changed = JSON.stringify(draft) !== JSON.stringify(stored);
  const save = () => {
    chatApi.avatarsSave(draft)
      .then((lib) => { setError(null); onChange(lib); notify({ tone: "ok", title: "Avatars saved" }); })
      .catch((e) => setError(errorText(e)));
  };
  return (
    <div className="library-section">
      <p className="small muted">How you and the assistant appear next to messages, in every chat. A chat can use its own in its settings (Appearance).</p>
      {error && <Notice tone="error">{error}</Notice>}
      <AvatarEditor label="Your avatar" role="user" value={draft.user} onChange={(user) => setDraft((d) => ({ ...d, user }))} />
      <AvatarEditor label="Assistant avatar" role="assistant" value={draft.assistant} onChange={(assistant) => setDraft((d) => ({ ...d, assistant }))} />
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <Button onClick={() => setDraft(DEFAULT_AVATARS)} disabled={JSON.stringify(draft) === JSON.stringify(DEFAULT_AVATARS)}>Reset to default</Button>
        <Button variant="primary" icon="check" onClick={save} disabled={!changed}>Save avatars</Button>
      </div>
    </div>
  );
}

function numberOrNull(v: string): number | null {
  const n = Number(v);
  return v.trim() === "" || !Number.isFinite(n) ? null : n;
}

export function FolderEditor({ folder, models, onSaved, onDeleted, onCancel }: {
  folder: ChatFolder;
  models: string[];
  onSaved: (lib: ChatLibrary) => void;
  onDeleted: (lib: ChatLibrary) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(folder.name);
  const [s, setS] = useState<ChatSettings>(folder.settings ?? {});
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const set = (patch: Partial<ChatSettings>) => setS((prev) => ({ ...prev, ...patch }));
  const save = () => {
    chatApi.folderSave({ ...folder, name, settings: s }).then(onSaved).catch((e) => setError(errorText(e)));
  };
  return (
    <form className="folder-editor" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {error && <Notice tone="error">{error}</Notice>}
      <label>Folder name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Work" data-autofocus />
      </label>
      <label>Default system prompt
        <textarea rows={4} value={s.system_prompt ?? ""} onChange={(e) => set({ system_prompt: e.target.value || null })} placeholder="Used by every chat in this folder unless the chat sets its own." />
      </label>
      <div className="form-row">
        <label>Default model
          <input list="folder-models" value={s.model ?? ""} onChange={(e) => set({ model: e.target.value || null })} placeholder="Whatever is loaded" />
          <datalist id="folder-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        </label>
        <label>Thinking
          <select value={s.thinking ?? ""} onChange={(e) => set({ thinking: (e.target.value || null) as Thinking | null })}>
            <option value="">off (default)</option>
            <option value="off">off</option>
            <option value="on">on</option>
            <option value="default">engine default</option>
          </select>
        </label>
      </div>
      <div className="form-row">
        <label>Temperature
          <input type="number" min={0} max={2} step={0.1} value={s.temperature ?? ""} onChange={(e) => set({ temperature: numberOrNull(e.target.value) })} placeholder="engine default" />
        </label>
        <label>Max tokens per reply
          <input type="number" min={16} step={256} value={s.max_tokens ?? ""} onChange={(e) => set({ max_tokens: numberOrNull(e.target.value) })} placeholder="4096" />
        </label>
      </div>
      <div className="row" style={{ justifyContent: "space-between" }}>
        {folder.id ? <Button variant="danger" icon="trash" onClick={() => setConfirm(true)}>Delete folder</Button> : <span />}
        <div className="row">
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" icon="check" disabled={!name.trim()}>Save folder</Button>
        </div>
      </div>
      {confirm && (
        <Modal
          title={`Delete the folder ${folder.name}?`}
          onClose={() => setConfirm(false)}
          footer={
            <>
              <Button onClick={() => setConfirm(false)}>Keep it</Button>
              <Button variant="danger" icon="trash" onClick={() => chatApi.folderDelete(folder.id).then(onDeleted).catch((e) => { setConfirm(false); setError(errorText(e)); })}>Delete folder</Button>
            </>
          }
        >
          <p>Its chats are kept and move to Other chats. Its memories are kept as global memories, switched off.</p>
        </Modal>
      )}
    </form>
  );
}

function MemoryRow({ m, folders, onChange }: { m: ChatMemory; folders: ChatFolder[]; onChange: (lib: ChatLibrary) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.text);
  const [error, setError] = useState<string | null>(null);
  const scope = m.folder_id ? folders.find((f) => f.id === m.folder_id)?.name ?? "folder" : "All chats";
  const save = (patch: Partial<ChatMemory>) => chatApi.memorySave({ ...m, ...patch }).then((lib) => { setEditing(false); onChange(lib); }).catch((e) => setError(errorText(e)));
  return (
    <li className={`memory${m.enabled ? "" : " off"}`}>
      {editing ? (
        <div className="memory-edit">
          <textarea aria-label="Memory text" rows={3} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="row">
            <Button size="sm" onClick={() => { setText(m.text); setEditing(false); }}>Cancel</Button>
            <Button size="sm" variant="primary" icon="check" onClick={() => void save({ text })} disabled={!text.trim()}>Save</Button>
          </div>
        </div>
      ) : (
        <>
          <Toggle label={<span className="memory-text">{m.text}</span>} hint={scope} checked={m.enabled} onChange={(e) => void save({ enabled: e.target.checked })} aria-label={`Use memory: ${m.text}`} />
          <div className="memory-actions">
            <Button variant="ghost" size="sm" icon="pencil" aria-label={`Edit memory: ${m.text}`} onClick={() => setEditing(true)} />
            <Button variant="ghost" size="sm" icon="trash" aria-label={`Delete memory: ${m.text}`} onClick={() => chatApi.memoryDelete(m.id).then(onChange).catch((e) => setError(errorText(e)))} />
          </div>
        </>
      )}
      {error && <p className="small error">{error}</p>}
    </li>
  );
}

export function LibraryPanel({ library, models, initialTab = "folders", initialFolder = null, onChange, onClose }: {
  library: ChatLibrary;
  models: string[];
  initialTab?: LibraryTab;
  initialFolder?: ChatFolder | null;
  onChange: (lib: ChatLibrary) => void;
  onClose: () => void;
}) {
  const notify = useToast();
  const [tab, setTab] = useState<LibraryTab>(initialTab);
  const [editing, setEditing] = useState<ChatFolder | null>(initialFolder);
  const [newText, setNewText] = useState("");
  const [newScope, setNewScope] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  const addMemory = () => {
    const text = newText.trim();
    if (!text) return;
    chatApi.memorySave({ id: "", text, folder_id: newScope || null, enabled: true, created_at: "", updated_at: "" })
      .then((lib) => { setNewText(""); setError(null); onChange(lib); })
      .catch((e) => setError(errorText(e)));
  };
  const exportMemories = () => {
    chatApi.exportChats(null, "memories")
      .then((o) => notify({ tone: "ok", title: "Memories exported", text: o.path }))
      .catch((e) => notify({ tone: "bad", title: "Export failed", text: errorText(e) }));
  };

  return (
    <Drawer title="Folders and memories" subtitle="Folders, memories and avatars. Kept on this PC, in the Anvil folder." onClose={onClose} width={520}>
      <SegmentedControl
        label="Library view"
        value={tab}
        onChange={(t) => { setTab(t); setEditing(null); }}
        options={[
          { id: "folders", label: "Folders", icon: "folder", count: library.folders.length },
          { id: "memories", label: "Memories", icon: "memory", count: library.memories.length },
          { id: "avatars", label: "Avatars", icon: "user" },
        ]}
      />
      {tab === "avatars" && <AvatarsTab library={library} onChange={onChange} />}
      {tab === "folders" && (
        <div className="library-section">
          <p className="small muted">A folder groups chats and gives them a default system prompt, model and settings. A chat can still override each one.</p>
          {editing ? (
            <FolderEditor
              key={editing.id || "new"}
              folder={editing}
              models={models}
              onCancel={() => setEditing(null)}
              onSaved={(lib) => { setEditing(null); onChange(lib); }}
              onDeleted={(lib) => { setEditing(null); onChange(lib); }}
            />
          ) : (
            <>
              <ul className="folder-cards">
                {library.folders.map((f) => (
                  <li key={f.id}>
                    <button type="button" className="folder-card" onClick={() => setEditing(f)}>
                      <Icon name="folder" size={16} />
                      <span className="folder-card-body">
                        <strong>{f.name}</strong>
                        <span className="small muted truncate">{[f.settings.model, f.settings.system_prompt ? "own prompt" : null, f.settings.thinking ? `thinking ${f.settings.thinking}` : null].filter(Boolean).join(" · ") || "no defaults"}</span>
                      </span>
                      <Icon name="chevronRight" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
              {library.folders.length === 0 && <p className="small subtle">No folders yet.</p>}
              <Button icon="plus" onClick={() => setEditing({ id: "", name: "", settings: {}, created_at: "" })}>New folder</Button>
            </>
          )}
        </div>
      )}
      {tab === "memories" && (
        <div className="library-section">
          <p className="small muted">Memories are notes about you or your work. Switched on, they are added to the system prompt of every chat they apply to (chats can turn memories off in their settings).</p>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="memory-new">
            <textarea aria-label="New memory" rows={2} value={newText} onChange={(e) => setNewText(e.target.value)} placeholder="For example: I use Windows 11 and PowerShell." />
            <div className="row">
              <label className="inline">Applies to
                <select aria-label="Memory applies to" value={newScope} onChange={(e) => setNewScope(e.target.value)}>
                  <option value="">All chats</option>
                  {library.folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
              <Button variant="primary" icon="plus" onClick={addMemory} disabled={!newText.trim()}>Add memory</Button>
            </div>
          </div>
          <ul className="memories">
            {library.memories.map((m) => <MemoryRow key={`${m.id}-${m.updated_at}`} m={m} folders={library.folders} onChange={onChange} />)}
          </ul>
          {library.memories.length === 0 && <p className="small subtle">No memories yet.</p>}
          <Button icon="download" onClick={exportMemories} disabled={library.memories.length === 0}>Export memories as Markdown</Button>
        </div>
      )}
    </Drawer>
  );
}
