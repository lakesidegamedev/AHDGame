import type { NewsPublisher } from "@/lib/db/types/newsPost";

export function newsPublisherHref(publisher: NewsPublisher): string {
  return publisher.kind === "party"
    ? `/country/${publisher.countryId.toLowerCase()}/parties/${publisher.sequentialId}`
    : `/corporation/${publisher.id}`;
}
