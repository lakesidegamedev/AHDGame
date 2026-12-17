import type { InboxCategory } from "./categories";

function isNotificationId(value: string | null): value is string {
  return (
    value !== null &&
    value.length === 24 &&
    Array.from(value).every((c) => "0123456789abcdef".includes(c))
  );
}

export function billFromInbox(
  href: string,
  id: string,
  segment: string,
  category: InboxCategory | "all"
) {
  if (!href.startsWith("/congress/bills/") || !isNotificationId(id)) return href;
  const query = new URLSearchParams({ inbox: id, segment, category });
  return href + "?" + query;
}

export function inboxReturn(params: Pick<URLSearchParams, "get"> | null) {
  const id = params?.get("inbox") ?? null;
  if (!isNotificationId(id)) return null;
  const segment = params?.get("segment");
  const category = params?.get("category");
  const query = new URLSearchParams({ fromBill: id });
  if (segment === "all" || segment === "notifs" || segment === "action")
    query.set("segment", segment);
  if (category && ["legislation", "party", "system"].includes(category))
    query.set("category", category);
  return "/notifications?" + query;
}
