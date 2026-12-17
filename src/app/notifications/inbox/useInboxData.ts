"use client";

import { readJsonResponse } from "@/lib/client/readJsonResponse";
import { useState, useEffect, useCallback } from "react";
import {
  needsInboxAction,
  notificationToInboxItem,
  mailThreadToInboxItem,
  type InboxItem,
  type SerializedNotification,
} from "@/lib/inbox/inboxItem";
import { groupMailIntoThreads, type SerializedMail } from "@/lib/inbox/mailThreads";

import { INBOX_NOTIFICATION_LIMIT } from "@/lib/inbox/limits";
export { INBOX_NOTIFICATION_LIMIT };

export interface InboxCounts {
  all: number;
  notifs: number;
  mail: number;
  action: number;
}

export interface UseInboxDataResult {
  items: InboxItem[];
  loading: boolean;
  error: string | null;
  refetch: () => void;
  counts: InboxCounts;
}

export function useInboxData(): UseInboxDataResult {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const refetch = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    let busy = false;
    async function load(quiet = false) {
      if (busy) return;
      busy = true;
      if (!quiet) setLoading(true);
      if (!quiet) setError(null);

      try {
        const [notifsRes, inboxRes, sentRes] = await Promise.all([
          fetch(`/api/notifications?limit=${INBOX_NOTIFICATION_LIMIT}&include=pendingVotes`, {
            signal,
          }),
          fetch("/api/mail?limit=50", { signal }),
          fetch("/api/mail/sent?limit=50", { signal }),
        ]);

        if (signal.aborted) return;

        if (!notifsRes.ok || !inboxRes.ok || !sentRes.ok) {
          if (quiet) return;
          setError("Failed to load inbox data");
          setLoading(false);
          return;
        }

        const [notifsData, inboxData, sentData] = await Promise.all([
          readJsonResponse(notifsRes) as Promise<{ notifications: SerializedNotification[] }>,
          readJsonResponse(inboxRes) as Promise<{
            mails: SerializedMail[];
            selfCharacterId?: string;
          }>,
          readJsonResponse(sentRes) as Promise<{ mails: SerializedMail[] }>,
        ]);

        if (signal.aborted) return;
        const now = Date.now();
        // Supplied by /api/mail: seeing which side of a thread the viewer is on
        // used to cost a whole extra /api/auth/me bootstrap per inbox view.
        const selfCharacterId: string = inboxData.selfCharacterId ?? "";

        const notifItems = (notifsData.notifications ?? []).map((n) =>
          notificationToInboxItem(n, now)
        );

        const threads = groupMailIntoThreads(
          inboxData.mails ?? [],
          sentData.mails ?? [],
          selfCharacterId
        );
        const mailItems = threads.map((t) => mailThreadToInboxItem(t, now));

        // Merge and sort by recency — use the source ISO timestamps for comparison.
        // For notifs, source timestamp is createdAt; for mail threads, latestAt.
        // We attach the ISO string temporarily via a parallel array, then discard it.
        const notifWithTs = notifItems.map((item, i) => ({
          item,
          ts: notifsData.notifications[i]?.createdAt ?? "",
        }));
        const mailWithTs = mailItems.map((item, i) => ({
          item,
          ts: threads[i]?.latestAt ?? "",
        }));

        const merged = [...notifWithTs, ...mailWithTs].sort((a, b) => b.ts.localeCompare(a.ts));

        setError(null);
        setItems(merged.map((x) => x.item));
        setLoading(false);
      } catch (err) {
        if (signal.aborted || quiet) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Unknown error");
        setLoading(false);
      } finally {
        busy = false;
      }
    }

    const refresh = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    void load();
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [tick]);

  const counts: InboxCounts = {
    all: items.filter((i) => i.unread).length,
    notifs: items.filter((i) => i.kind === "notif" && i.unread).length,
    mail: items.filter((i) => i.kind === "mail" && i.unread).length,
    action: items.filter((i) => needsInboxAction(i)).length,
  };

  return { items, loading, error, refetch, counts };
}
