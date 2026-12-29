import { t } from "../../lib/i18n";
import { useState } from "react";
import type { ChatFolder, ChatSummary } from "../../lib/api";
import { modelLabel } from "../../lib/chatView";
import { Button, Select, TextInput } from "../ui";
import type { ChatIndex } from "./useChatIndex";
import type { ChatDrafts } from "./useChatDrafts";

const initial = { sort: "", folder: "", model: "", status: "", minimum: "" };

/** Apply local list choices to the summaries returned by the existing full-text search. */
export function useChatFilters(summaries: ChatSummary[], folders: ChatFolder[], drafts: ChatDrafts, index: ChatIndex) {
  const [filters, set] = useState(initial);
  const [expanded, setExpanded] = useState(false);
  const [archive, setArchive] = useState(false);
  const active = Object.values(filters).filter(Boolean).length;
  const archivedCount = summaries.filter(c => index.archived.has(c.id)).length;
  const inFolder = (id: string | null) => filters.folder === "_none" ? !folders.some(f => f.id === id) : !filters.folder || filters.folder === id;
  const showUnsent = (folder: string | null) => !archive && (!filters.status || filters.status === "draft")
    && !filters.model && Number(filters.minimum) <= 0 && inFolder(folder);
  const chats = summaries.filter(c => {
    if (index.archived.has(c.id) !== archive || !inFolder(c.folder_id)) return false;
    if (filters.model && modelLabel(c.model) !== filters.model) return false;
    if (filters.status === "pinned" && !c.pinned) return false;
    if (filters.status === "draft" && !drafts.has(c.id)) return false;
    if (filters.status === "bookmarks" && !index.bookmarks.get(c.id)?.size) return false;
    if (filters.status === "branch" && !index.parents.has(c.id)) return false;
    return !(filters.minimum && c.messages < Number(filters.minimum));
  });
  if (filters.sort === "oldest") chats.sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  if (filters.sort === "recent") chats.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  if (filters.sort === "length") chats.sort((a, b) => b.messages - a.messages);
  if (filters.sort === "title") chats.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  const models = [...new Set([...summaries.map(c => modelLabel(c.model)), filters.model].filter(Boolean))].sort();
  const controls = (
    <>
      <div className="row chat-filters-toggle">
        <Button variant="ghost" size="sm" icon="profiles" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {active ? t("Filters ({active})", { active }) : t("Filter chats")}
        </Button>
        {(archivedCount > 0 || archive) && <Button size="sm" variant="ghost" icon="folder" aria-pressed={archive} onClick={() => setArchive(!archive)}>
          {archive ? t("Back to chats") : t("Archive ({archivedCount})", { archivedCount })}
        </Button>}
      </div>
      {expanded && <div className="chat-filters">
        <Select label={t("Sort chats")} value={filters.sort} onChange={e => set({ ...filters, sort: e.target.value })}>
          <option value="">{t("Pinned first")}</option>
          <option value="recent">{t("Recently updated")}</option>
          <option value="oldest">{t("Oldest update")}</option>
          <option value="length">{t("Most messages")}</option>
          <option value="title">{t("Title")}</option>
        </Select>
        <Select label={t("Filter by folder")} value={filters.folder} onChange={e => set({ ...filters, folder: e.target.value })}>
          <option value="">{t("All folders")}</option>
          <option value="_none">{t("No folder")}</option>
          {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </Select>
        <Select label={t("Last model")} value={filters.model} onChange={e => set({ ...filters, model: e.target.value })}>
          <option value="">{t("All models")}</option>
          {models.map(m => <option key={m}>{m}</option>)}
        </Select>
        <Select label={t("Chat status")} value={filters.status} onChange={e => set({ ...filters, status: e.target.value })}>
          <option value="">{t("Any status")}</option>
          <option value="pinned">{t("Pinned")}</option>
          <option value="draft">{t("With a draft")}</option>
          <option value="bookmarks">{t("With bookmarks")}</option>
          <option value="branch">{t("Branches")}</option>
        </Select>
        <TextInput type="number" min="0" label={t("Minimum messages")} placeholder={t("Any length")} value={filters.minimum}
          onChange={e => set({ ...filters, minimum: e.target.value })} />
      </div>}
      {!!active && <Button size="sm" variant="ghost" icon="x" onClick={() => set(initial)}>{t("Clear chat filters")}</Button>}
    </>
  );
  return { chats, archive, active: !!active, controls, showUnsent };
}
