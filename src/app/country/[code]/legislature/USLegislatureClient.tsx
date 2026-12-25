"use client";

import { Suspense } from "react";
import dynamic from "next/dynamic";
import { LegislatureSkeleton } from "./LegislatureSkeleton";

const USCongressPage = dynamic(
  () => import("@/app/congress/CongressClient").then((module) => module.USCongressPage),
  { ssr: false, loading: () => <LegislatureSkeleton /> }
);

export function USLegislatureClient() {
  return (
    <div className="min-h-[720px]">
      <Suspense fallback={<LegislatureSkeleton />}>
        <USCongressPage countryId="US" />
      </Suspense>
    </div>
  );
}
