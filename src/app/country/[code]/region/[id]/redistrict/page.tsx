"use client";
import { countryUrl, regionStateBillUrl, regionUrl } from "@/lib/urls";

import { CountryFlag } from "@/components/CountryFlag";
import { StateFlag } from "@/components/StateFlag";
import { AdvisoryStrip } from "@/components/country/AdvisoryStrip";
import { Skeleton } from "@/components/ui/Skeleton";
import { CardSkeleton } from "@/components/ui/loading-skeletons";
import { InlineError } from "@/components/ui/InlineError";
import { use, useEffect, useState } from "react";
import Link from "next/link";
import { canonicalRegionId, type CountryId } from "@/lib/constants/countriesCore";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import { DistrictMapEditor } from "@/components/redistricting/DistrictMapEditor";
import { DistrictCompositionSummary } from "@/components/redistricting/DistrictCompositionSummary";
import { RedistrictingGuide } from "@/components/redistricting/RedistrictingGuide";
import type { DistrictSquares } from "@/lib/db/types/congressionalDistrict";
import type { RedistrictCaps } from "@/lib/redistricting/caps";
import { apiErrorText } from "@/lib/errors/catalog";

interface EditorData {
  canRedraw: boolean;
  reason: string | null;
  districts: { index: number; squares: DistrictSquares }[];
  budget: DistrictSquares;
  caps: RedistrictCaps;
  isAdminOverride?: boolean;
  pendingBillId: string | null;
}

export default function RedistrictPage({
  params,
}: {
  params: Promise<{ code: string; id: string }>;
}) {
  const { code, id: rawRegionParam } = use(params);
  const resolveCountryName = useCountryDisplayName();
  const countryId = code.toUpperCase() as CountryId;
  const countryName = resolveCountryName(countryId);
  const id = canonicalRegionId(code.toUpperCase(), rawRegionParam);
  const [data, setData] = useState<EditorData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/country/${code.toLowerCase()}/region/${id.toLowerCase()}/redistrict`)
      .then((r) =>
        r.ok ? r.json() : r.json().then((d) => Promise.reject(apiErrorText(d, "Failed")))
      )
      .then(setData)
      .catch((e) => setError(typeof e === "string" ? e : "Failed to load"));
  }, [code, id]);

  return (
    <div className="min-h-screen bg-background p-6 pb-16">
      <div className="mx-auto max-w-7xl space-y-5">
        <div>
          <nav
            className="mb-2 flex flex-wrap items-center gap-1.5 text-body-sm text-muted"
            aria-label="Breadcrumb"
          >
            <Link
              href={countryUrl(countryId)}
              className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
            >
              <CountryFlag country={countryId} size="sm" />
              <span>{countryName}</span>
            </Link>
            <span aria-hidden>/</span>
            <Link
              href={regionUrl(code.toLowerCase(), id.toLowerCase())}
              className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
            >
              <StateFlag stateId={id} size="sm" />
              <span>{id.toUpperCase()}</span>
            </Link>
            <span aria-hidden>/</span>
            <span className="font-medium text-foreground">Redistrict</span>
          </nav>
          <h1 className="text-display font-bold">Redistrict {id.toUpperCase()}</h1>
        </div>
        {data && (
          <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border">
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Districts</div>
              <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
                {data.districts.length}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Editor status</div>
              <div className="mt-0.5 text-body-lg font-semibold text-foreground">
                {data.canRedraw ? "Open" : "Locked"}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Pending bill</div>
              <div className="mt-0.5 text-body-lg font-semibold text-foreground">
                {data.pendingBillId ? "Active" : "None"}
              </div>
            </div>
          </div>
        )}
        <RedistrictingGuide />
        <InlineError error={error} className="text-error" />
        {!data && !error && (
          <CardSkeleton className="space-y-3">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-64 w-full" />
          </CardSkeleton>
        )}
        {data?.pendingBillId && (
          <AdvisoryStrip
            title="Redistricting docket"
            subtitle=""
            items={[
              {
                id: "pending-redistrict-bill",
                tag: "Pending",
                tone: "info",
                summary: "A redistricting bill is currently before the legislature.",
                actionLabel: "View the bill",
                href: regionStateBillUrl(code, id, data.pendingBillId),
              },
            ]}
          />
        )}
        {data?.isAdminOverride ? (
          <div className="rounded-lg border border-error/30 bg-error/10 px-4 py-3 text-body text-error">
            Admin override applies the map directly.
          </div>
        ) : null}
        {data && !data.canRedraw && (
          <>
            <div className="rounded-lg border border-card-border bg-card px-4 py-3 text-body text-muted shadow-card">
              {data.reason ?? "You cannot redraw this map right now."}
              {data.pendingBillId && (
                <Link
                  className="ml-2 text-primary underline"
                  href={regionStateBillUrl(code, id, data.pendingBillId)}
                >
                  View the bill
                </Link>
              )}
            </div>
            {data.districts.length > 0 && (
              <DistrictCompositionSummary
                districts={data.districts.map((d) => d.squares)}
                caps={data.caps}
                title="Current map"
              />
            )}
          </>
        )}
        {data && data.canRedraw && (
          <DistrictMapEditor
            countryId={code}
            stateId={id}
            districts={data.districts}
            budget={data.budget}
            caps={data.caps}
            isAdminOverride={data.isAdminOverride}
          />
        )}
      </div>
    </div>
  );
}
