import { PlayerTimelineClient } from "@/components/timeline/PlayerTimelineClient";

// Render only the client shell so per-user milestones load via cookie-scoped
// `/api/timeline` with `cache: no-store`, avoiding any edge cache leakage.
export default function TimelinePage() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6" data-replay-block>
      <PlayerTimelineClient />
    </main>
  );
}
