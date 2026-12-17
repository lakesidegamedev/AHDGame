// src/lib/inbox/inboxItem.ts
import type { NotificationType } from "@/lib/db/types/notifications";
import { categoryOf, type InboxCategory } from "./categories";
import { isActionRequired } from "./priority";
import {
  notificationLabel,
  notificationMeta,
  notificationUrgency,
  type InboxUrgency,
} from "./presentation";
import { resolveSourceLink, type InboxSource } from "./sourceLink";
import type { MailThread } from "./mailThreads";

export type SerializedNotification = {
  _id: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  pendingVote?: boolean;
  metadata?: Record<string, unknown>;
  createdAt: string;
  turn?: string;
};

export type InboxItem = {
  id: string;
  kind: "notif" | "mail";
  category: InboxCategory;
  type?: NotificationType;
  label: string;
  urgency: InboxUrgency;
  unread: boolean;
  action: boolean;
  pendingVote?: boolean;
  createdAt: string;
  time: string;
  turn?: string;
  title: string;
  body: string;
  meta?: [string, string][];
  source?: InboxSource;
  counterpartName?: string;
  messages?: MailThread["messages"];
  counterpartId?: string;
};

export function needsInboxAction(item: InboxItem, unread = item.unread) {
  return item.pendingVote ?? (item.action && unread);
}

export function relativeTime(iso: string, now: number): string {
  const diff = Math.max(0, now - Date.parse(iso));
  const m = Math.floor(diff / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function notificationToInboxItem(n: SerializedNotification, now: number): InboxItem {
  const metadataTurn = n.metadata?.turn ?? n.metadata?.alertTurn;
  const turn =
    typeof metadataTurn === "string" || typeof metadataTurn === "number"
      ? String(metadataTurn)
      : n.turn;
  const unread = !n.read;
  const action = n.pendingVote ?? isActionRequired({ kind: "notif", unread, type: n.type });
  // An alert with no recipient character belongs to the account, so every
  // character's inbox lists the same one; say so instead of looking duplicated.
  const recipient = n.metadata?.recipientCharacterId;
  const accountWide = recipient === undefined || recipient === null || recipient === "";
  return {
    id: n._id,
    kind: "notif",
    category: categoryOf(n.type),
    type: n.type,
    label: accountWide
      ? `${notificationLabel(n.type)} · Shared by all your characters`
      : notificationLabel(n.type),
    urgency: notificationUrgency(n.type, action, n.metadata),
    unread,
    action,
    ...(n.pendingVote !== undefined ? { pendingVote: n.pendingVote } : {}),
    createdAt: n.createdAt,
    time: relativeTime(n.createdAt, now),
    turn,
    title: n.title,
    body: n.message,
    meta: notificationMeta(n.metadata, turn),
    source: resolveSourceLink(n.type, n.metadata) ?? undefined,
  };
}

export function mailThreadToInboxItem(t: MailThread, now: number): InboxItem {
  return {
    id: t.id,
    kind: "mail",
    category: "party",
    label: "Direct mail",
    urgency: t.unread ? "decision" : "social",
    unread: t.unread,
    action: isActionRequired({ kind: "mail", unread: t.unread }),
    createdAt: t.latestAt,
    time: relativeTime(t.latestAt, now),
    title: t.subject,
    body: t.messages[t.messages.length - 1]?.body ?? "",
    counterpartName: t.counterpartName,
    counterpartId: t.counterpartId,
    messages: t.messages,
  };
}
