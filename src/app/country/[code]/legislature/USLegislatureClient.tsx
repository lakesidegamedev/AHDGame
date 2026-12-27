"use client";

import { Suspense } from "react";
import { USCongressPage } from "@/app/congress/CongressClient";
import type { ChamberTab, LeaderStrip } from "@/app/congress/components/CongressConstants";
import type { CongressMembersResponse } from "@/lib/congress/types";
import { LegislatureSkeleton } from "./LegislatureSkeleton";

interface USLegislatureClientProps {
  initialChamber: ChamberTab;
  initialActiveChamberData: CongressMembersResponse | null;
  initialLeaders: LeaderStrip[] | null;
}

export function USLegislatureClient({
  initialChamber,
  initialActiveChamberData,
  initialLeaders,
}: USLegislatureClientProps) {
  return (
    <div className="min-h-[720px]">
      <Suspense fallback={<LegislatureSkeleton />}>
        <USCongressPage
          countryId="US"
          initialChamber={initialChamber}
          initialSenateData={initialChamber === "senate" ? initialActiveChamberData : null}
          initialHouseData={initialChamber === "house" ? initialActiveChamberData : null}
          initialLeaders={initialLeaders}
        />
      </Suspense>
    </div>
  );
}
