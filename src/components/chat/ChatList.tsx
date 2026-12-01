// The chat list: search, new chat, pinned chats, folders and loose chats, each with a menu
// (rename, pin, move, export, delete) and a delete button on hover. Titles that are really a
// model path (older builds) show as the model's short name.
import { useState, type RefObject } from "react";
import type { ChatFolder, ChatSummary } from "../../lib/api";
import { shortWhen } from "../../lib/chatPrompt";
import { displayTitle, modelLabel } from "../../lib/chatView";
import { Button, Icon, Menu, type MenuEntry } from "../ui";

export interface ChatListActions {
  open: (id: string) => void;
  newChat: (folderId: string | null) => void;
  rename: (id: string, title: string) => void;
  togglePin: (s: ChatSummary) => void;
  move: (s: ChatSummary) => void;
  exportOne: (id: string, format: "markdown" | "json") => void;
  remove: (s: ChatSummary) => void;
  /** Delete every chat in a folder (the folder itself stays). */
  removeFolderChats: (f: ChatFolder) => void;
  newFolder: () => void;
  editFolder: (f: ChatFolder) => void;
  exportAll: (format: "markdown" | "json") => void;
  importFile: () => void;
  openLibrary: () => void;
}

function Item({ s, active, busy, actions }: { s: ChatSummary; active: boolean; busy: boolean; actions: ChatListActions }) {
  const shown = displayTitle(s.title);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(shown);
  const items: MenuEntry[] = [
    { label: "Rename", icon: "pencil", onSelect: () => { setTitle(shown); setEditing(true); } },
    { label: s.pinned ? "Unpin" : "Pin to top", icon: "pin", onSelect: () => actions.togglePin(s) },
    { label: "Move to folder", icon: "folder", onSelect: () => actions.move(s) },
    { label: "Export as Markdown", icon: "download", onSelect: () => actions.exportOne(s.id, "markdown") },
    { label: "Export as JSON", icon: "download", onSelect: () => actions.exportOne(s.id, "json") },
    { label: "Delete", icon: "trash", danger: true, onSelect: () => actions.remove(s) },
  ];
  if (editing) {
    const commit = () => {
      setEditing(false);
      if (title.trim() && title.trim() !== s.title) actions.rename(s.id, title.trim());
    };
    return (
      <li className="chat-item editing">
        <input
          aria-label="Chat title"
          value={title}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") { e.stopPropagation(); setEditing(false); }
          }}
        />
      </li>
    );
  }
  return (
    <li className={`chat-item${active ? " active" : ""}`}>
      <button type="button" className="chat-item-main" aria-current={active ? "true" : undefined} onClick={() => actions.open(s.id)} onDoubleClick={() => { setTitle(shown); setEditing(true); }} title={shown}>
        <span className="chat-item-title">
          {s.pinned && <Icon name="pin" size={12} className="pin-mark" />}
          <span className="truncate">{shown}</span>
          {busy && <span className="typing small" aria-label="Replying"><i /><i /><i /></span>}
        </span>
        {s.snippet ? <span className="chat-item-meta snippet">{s.snippet}</span> : <span className="chat-item-meta">{shortWhen(s.updated_at)}{s.model ? ` · ${modelLabel(s.model)}` : ""}</span>}
      </button>
      <button type="button" className="chat-item-delete" aria-label={`Delete ${shown}`} title="Delete chat" onClick={() => actions.remove(s)} disabled={busy}>
        <Icon name="trash" size={13} />
      </button>
      <Menu label={`Actions for ${shown}`} items={items} />
    </li>
  );
}

export function ChatList({ chats, folders, query, onQuery, currentId, streamingId, actions, searchRef }: {
  chats: ChatSummary[];
  folders: ChatFolder[];
  query: string;
  onQuery: (q: string) => void;
  currentId: string | null;
  streamingId: string | null;
  actions: ChatListActions;
  searchRef?: RefObject<HTMLInputElement | null>;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const searching = query.trim() !== "";
  const pinned = chats.filter((c) => c.pinned);
  const loose = chats.filter((c) => !c.pinned && (!c.folder_id || !folders.some((f) => f.id === c.folder_id)));
  const item = (s: ChatSummary) => <Item key={s.id} s={s} active={s.id === currentId} busy={s.id === streamingId} actions={actions} />;
  const listMenu: MenuEntry[] = [
    { label: "New folder", icon: "folder", onSelect: actions.newFolder },
    { label: "Folders and memories", icon: "layers", onSelect: actions.openLibrary },
    { label: "Import chats", icon: "download", onSelect: actions.importFile },
    { label: "Export all as Markdown", icon: "file", onSelect: () => actions.exportAll("markdown") },
    { label: "Export all as JSON", icon: "file", onSelect: () => actions.exportAll("json") },
  ];

  return (
    <nav className="chat-list" aria-label="Chats">
      <div className="chat-list-head">
        <Button variant="primary" icon="plus" onClick={() => actions.newChat(null)} block title="New chat (Ctrl+Shift+O)">New chat</Button>
        <Menu label="Chat list options" items={listMenu} />
      </div>
      <label className="chat-search">
        <Icon name="search" size={14} />
        <input ref={searchRef} type="search" aria-label="Search chats" placeholder="Search chats" value={query} onChange={(e) => onQuery(e.target.value)} />
      </label>
      <div className="chat-list-scroll">
        {searching ? (
          <>
            <div className="chat-group-label">Results</div>
            {chats.length === 0 ? <p className="small subtle chat-list-empty">No chat mentions "{query.trim()}".</p> : <ul>{chats.map(item)}</ul>}
          </>
        ) : (
          <>
            {pinned.length > 0 && (
              <>
                <div className="chat-group-label">Pinned</div>
                <ul>{pinned.map(item)}</ul>
              </>
            )}
            {folders.map((f) => {
              const inside = chats.filter((c) => !c.pinned && c.folder_id === f.id);
              const all = chats.filter((c) => c.folder_id === f.id).length;
              const open = !collapsed[f.id];
              return (
                <div key={f.id} className="chat-folder">
                  <div className="chat-folder-head">
                    <button type="button" className="chat-folder-toggle" aria-expanded={open} onClick={() => setCollapsed((c) => ({ ...c, [f.id]: open }))}>
                      <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
                      <Icon name="folder" size={14} />
                      <span className="truncate">{f.name}</span>
                      <span className="count">{inside.length}</span>
                    </button>
                    <Button variant="ghost" size="sm" icon="plus" aria-label={`New chat in ${f.name}`} onClick={() => actions.newChat(f.id)} />
                    <Menu
                      label={`Folder actions for ${f.name}`}
                      icon="more"
                      items={[
                        { label: "Folder settings", icon: "settings", onSelect: () => actions.editFolder(f) },
                        { label: "New chat here", icon: "plus", onSelect: () => actions.newChat(f.id) },
                        { label: `Delete all ${all} chat${all === 1 ? "" : "s"} in folder`, icon: "trash", danger: true, disabled: all === 0, onSelect: () => actions.removeFolderChats(f) },
                      ]}
                    />
                  </div>
                  {open && (inside.length > 0 ? <ul>{inside.map(item)}</ul> : <p className="small subtle chat-list-empty">No chats yet.</p>)}
                </div>
              );
            })}
            <div className="chat-group-label">{folders.length > 0 ? "Other chats" : "Chats"}</div>
            {loose.length === 0 ? <p className="small subtle chat-list-empty">Chats you send are kept here, on this PC.</p> : <ul>{loose.map(item)}</ul>}
          </>
        )}
      </div>
    </nav>
  );
}
