"use client";

import { useCallback, useEffect, useState } from "react";
import {
  askJson,
  type AskConversationSummary,
  type AskUsage,
} from "@/components/askDrawer/askDrawerApi";
import { Icon, ICONS, QUIET_BUTTON } from "@/components/askDrawer/AskTurnView";

// Past chats with Andy: search, open, rename, pin and delete. The drawer shows
// it in place of the chat; the full page keeps it open at the side.

/** Thread list sections, the same ones the Ask site uses. */
export function threadGroup(ts: number | undefined, now = new Date()): string {
  if (!ts) return "Older";
  const d = new Date(ts);
  if (d.toDateString() === now.toDateString()) return "Today";
  if (new Date(now.getTime() - 86_400_000).toDateString() === d.toDateString()) return "Yesterday";
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  return days < 7 ? "Previous 7 days" : "Older";
}

export function groupThreads(
  convs: AskConversationSummary[],
  searching: boolean,
  now = new Date()
): Array<{ label: string; items: AskConversationSummary[] }> {
  const groups: Array<{ label: string; items: AskConversationSummary[] }> = [];
  for (const c of convs) {
    const label = searching
      ? "Matches"
      : c.pinned
        ? "Pinned"
        : threadGroup(c.updated ?? c.created, now);
    const group = groups.find((g) => g.label === label);
    if (group) group.items.push(c);
    else groups.push({ label, items: [c] });
  }
  return groups;
}

/** Hover-revealed on desktop; always shown on touch screens, which cannot hover. */
const TOUCH_VISIBLE =
  "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus:opacity-100";

export function AskThreadList({
  activeId,
  refreshKey,
  onOpen,
  onDeletedActive,
  onUsage,
}: {
  activeId: string | null;
  /** Changes when a new answer lands, so the list picks up the new chat. */
  refreshKey: string | number;
  onOpen: (id: string) => void;
  onDeletedActive: () => void;
  onUsage: (usage: AskUsage) => void;
}) {
  const [convs, setConvs] = useState<AskConversationSummary[] | null>(null);
  const [search, setSearch] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const load = useCallback(
    (term: string) => {
      const query = term ? `?q=${encodeURIComponent(term)}` : "";
      askJson<{ conversations?: AskConversationSummary[]; usage?: AskUsage }>(
        `conversations${query}`
      )
        .then((d) => {
          setConvs(d.conversations ?? []);
          if (d.usage) onUsage(d.usage);
        })
        .catch(() => setConvs((all) => all ?? []));
    },
    [onUsage]
  );

  useEffect(() => {
    const t = window.setTimeout(() => load(search.trim()), search ? 220 : 0);
    return () => window.clearTimeout(t);
  }, [search, load, refreshKey]);

  const finishRename = (save: boolean) => {
    if (!renaming) return;
    const { id } = renaming;
    const title = renaming.text.trim().slice(0, 120);
    setRenaming(null);
    if (!save || !title) return;
    setConvs((all) => (all ?? []).map((c) => (c.id === id ? { ...c, title } : c)));
    askJson("conversation/rename", { id, title }).catch(() => load(search.trim()));
  };

  const togglePin = (c: AskConversationSummary) => {
    askJson("conversation/pin", { id: c.id, pinned: !c.pinned })
      .then(() => load(search.trim()))
      .catch(() => undefined);
  };

  const remove = (c: AskConversationSummary) => {
    // On touch screens the delete button is always showing, so it takes two taps.
    if (confirmDelete !== c.id) {
      setConfirmDelete(c.id);
      return;
    }
    setConfirmDelete(null);
    askJson("conversation/delete", { id: c.id })
      .then(() => {
        if (c.id === activeId) onDeletedActive();
        load(search.trim());
      })
      .catch(() => undefined);
  };

  return (
    <div className="flex-1">
      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search chats"
        aria-label="Search chats"
        className="mb-3 w-full rounded-lg border border-card-border bg-background px-3 py-1.5 text-body-lg text-foreground placeholder:text-muted focus:border-primary focus:outline-none sm:text-body-sm"
      />
      {convs?.length === 0 && (
        <p className="py-8 text-center text-body-sm text-muted">
          {search ? "No chats match." : "No chats yet. Your questions show up here."}
        </p>
      )}
      {groupThreads(convs ?? [], !!search.trim()).map((group) => (
        <section key={group.label} className="mb-4">
          <h4 className="mb-1 px-2 text-body-sm font-medium text-muted">{group.label}</h4>
          {group.items.map((c) => (
            <div
              key={c.id}
              className={`group flex items-center gap-0.5 rounded-md pl-2 hover:bg-card-elevated/60 ${c.id === activeId ? "bg-card-elevated/60" : ""}`}
            >
              {renaming?.id === c.id ? (
                <input
                  autoFocus
                  value={renaming.text}
                  maxLength={120}
                  aria-label="Chat name"
                  onChange={(e) => setRenaming({ id: c.id, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") finishRename(true);
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      finishRename(false);
                    }
                  }}
                  onBlur={() => finishRename(true)}
                  className="my-1 min-w-0 flex-1 rounded-md border border-primary bg-background px-2 py-1 text-body-lg text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:text-body-sm"
                />
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onOpen(c.id)}
                    className="min-w-0 flex-1 rounded-md py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:py-1.5"
                    title={c.title || "Untitled"}
                  >
                    <span className="block truncate text-body text-foreground sm:text-body-sm">
                      {c.title || "Untitled"}
                    </span>
                    {search.trim() && c.snippet && (
                      <span className="block truncate text-body-sm text-muted">{c.snippet}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDelete(null);
                      setRenaming({ id: c.id, text: c.title || "" });
                    }}
                    className={`${QUIET_BUTTON} ${TOUCH_VISIBLE}`}
                    aria-label="Rename chat"
                    title="Rename"
                  >
                    <Icon d={ICONS.pencil} className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => togglePin(c)}
                    className={`${QUIET_BUTTON} ${c.pinned ? "text-foreground" : TOUCH_VISIBLE}`}
                    aria-label={c.pinned ? "Unpin chat" : "Pin chat"}
                    aria-pressed={!!c.pinned}
                    title={c.pinned ? "Unpin" : "Pin"}
                  >
                    <Icon d={ICONS.pin} className="h-3.5 w-3.5" />
                  </button>
                  {confirmDelete === c.id ? (
                    <button
                      type="button"
                      onClick={() => remove(c)}
                      onBlur={() => setConfirmDelete(null)}
                      autoFocus
                      className="rounded-md bg-error px-2 py-1 text-body-sm font-semibold text-primary-foreground"
                      aria-label="Confirm delete chat"
                    >
                      Delete
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => remove(c)}
                      className={`${QUIET_BUTTON} ${TOUCH_VISIBLE}`}
                      aria-label="Delete chat"
                      title="Delete"
                    >
                      <Icon d={ICONS.trash} className="h-3.5 w-3.5" />
                    </button>
                  )}
                </>
              )}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
