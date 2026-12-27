import type { Metadata } from "next";
import { PlayerTimelineClient } from "@/components/timeline/PlayerTimelineClient";

export const metadata: Metadata = {
  title: "Timeline | A House Divided",
  description: "Review your character milestones, offices, elections, and career history.",
};

// Render only the client shell so per-user milestones load via cookie-scoped
// `/api/timeline` with `cache: no-store`, avoiding any edge cache leakage.
export default function TimelinePage() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6" data-replay-block>
      <PlayerTimelineClient />
    </div>
  );
}
