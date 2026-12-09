"use client";

import { EventsPanel } from "./EventsPanel";
import PlayerEventCard from "./PlayerEventCard";
import DebateCard from "./DebateCard";
import CrisisActionCard from "./CrisisActionCard";

export default function ActionEvents({ debateImage }: { debateImage: string }) {
  return (
    <EventsPanel>
      <PlayerEventCard />
      <DebateCard imageUrl={debateImage} />
      <CrisisActionCard />
    </EventsPanel>
  );
}
