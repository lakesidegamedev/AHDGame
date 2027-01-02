"use client";

import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import Link from "next/link";
import { HeroImage } from "@/components/HeroImage";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { CABINET_HERO } from "@/app/whitehouse/cabinet/CabinetConstants";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { legislatureUrl } from "@/lib/urls";
import { useState } from "react";
import { CabinetAdminTab } from "./CabinetAdminTab";
import { CabinetTabNav, type CabinetTabKey } from "./CabinetTabNav";
import { AdministrationTable } from "./AdministrationTable";
import { usePresidentialCabinet } from "./usePresidentialCabinet";

/**
 * Presidential cabinet: President nominates, the Senate confirms. Country-generic
 * — the same flow serves the US and any other presidential system (e.g. NG).
 * Position seats, the nominee pool, nominations and firing are all scoped by
 * `countryId` through the /api/whitehouse/cabinet routes; the roster table and
 * its controls are shared with the White House overview.
 */
export default function PresidentialCabinetClient({ countryId }: { countryId: CountryId }) {
  const code = countryId.toLowerCase();
  // The legacy /congress redirect drops the view parameters.
  const senateLink =
    countryId === COUNTRY_CLIENT_CONFIGS.US.id
      ? `${legislatureUrl(countryId)}?chamber=senate&tab=bills&view=confirmations`
      : legislatureUrl(countryId);
  const cabinet = usePresidentialCabinet(countryId);
  const { data, loading, error, fetchData, activeNominations, filledCount } = cabinet;
  const [activeTab, setActiveTab] = useState<CabinetTabKey>("overview");

  if (loading && !data) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
          <div className="rounded-xl border border-card-border bg-card p-8 text-center">
            <p className="mb-4 text-muted">{error ?? "Failed to load cabinet data."}</p>
            <Button variant="primary" onClick={fetchData}>
              Retry
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const noSenateVote = data.senateConfirmsCabinet === false;
  const staffCount = data.positions.filter(
    (position) => position.member && position.appointedWithoutConfirmation
  ).length;
  const actingCount = data.positions.filter((position) => position.member?.acting).length;
  const confirmedCount = filledCount - staffCount - actingCount;

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl space-y-6 overflow-x-hidden px-4 py-6 sm:px-6 sm:py-8">
        <nav className="flex flex-wrap items-center gap-2 text-body">
          <Link
            href={`/country/${code}/executive`}
            className="text-muted transition-colors hover:text-foreground"
          >
            {countryId === COUNTRY_CLIENT_CONFIGS.US.id
              ? "Back to White House"
              : "Back to executive"}
          </Link>
          <span className="text-muted">-</span>
          <Link href={senateLink} className="text-muted transition-colors hover:text-foreground">
            {noSenateVote ? "Parliament" : "Senate confirmations"}
          </Link>
        </nav>

        <header className="relative mb-8 overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg">
          <div className="relative h-[175px] w-full sm:h-[220px]">
            <HeroImage
              src={CABINET_HERO.image}
              alt={CABINET_HERO.alt}
              fill
              className="object-cover object-center"
              sizes="(max-width: 1024px) 100vw, 1024px"
              priority
            />
            <div
              className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent"
              aria-hidden
            />
            <div className="absolute inset-0 flex flex-col justify-end px-5 pb-4 sm:px-6 sm:pb-5">
              <h1 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-heading">
                {CABINET_HERO.title}
              </h1>
              <p className="mt-1 text-body text-white/90 drop-shadow sm:text-body-lg">
                {CABINET_HERO.tagline}
              </p>
            </div>
          </div>
          <div className="flex items-center overflow-x-auto divide-x divide-card-border border-t border-card-border">
            <div className="flex min-w-[110px] flex-col px-5 py-3">
              <span className="text-body-sm font-medium text-muted">Positions</span>
              <span className="text-body-lg font-bold tabular-nums">
                {filledCount}
                <span className="text-body-sm font-normal text-muted">
                  {" "}
                  / {data.positions.length} filled
                </span>
              </span>
              <span className="whitespace-nowrap text-body-sm text-muted">
                {noSenateVote
                  ? `${staffCount} appointed`
                  : `${confirmedCount} confirmed · ${actingCount} acting · ${staffCount} staff`}
              </span>
            </div>
            <div className="flex min-w-[140px] flex-col px-5 py-3">
              <span className="text-body-sm font-medium text-muted">Pending votes</span>
              <span className="text-body-lg font-bold tabular-nums">
                {activeNominations.length}
              </span>
            </div>
          </div>
        </header>

        <CabinetTabNav active={activeTab} showAdmin={data.isAdmin} onChange={setActiveTab} />

        {activeTab === "admin" && data.isAdmin && (
          <CabinetAdminTab
            countryId={countryId}
            seats={data.positions.map((position) => ({
              id: position.id,
              name: position.name,
              memberName: position.member?.characterName ?? null,
              cooldownUntil: null,
            }))}
            onChanged={fetchData}
          />
        )}

        {activeTab === "overview" && (
          <>
            <section className="grid gap-3 md:grid-cols-3">
              <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
                <div className="text-body-sm font-semibold uppercase tracking-wider text-muted">
                  {noSenateVote ? "Direct appointment" : "Senate confirmation"}
                </div>
                <p className="mt-1.5 text-body-sm leading-relaxed text-muted">
                  {noSenateVote ? (
                    <>
                      This country&apos;s upper chamber is not an elected house, so the President
                      appoints ministers directly. Appointees take office at the next turn.
                    </>
                  ) : (
                    <>
                      Principal officers lead executive departments and follow the Vice President
                      in the line of succession.
                      {countryHasFeature("usUi", countryId) && data.isPresident && (
                        <>
                          {" "}
                          Non-player senators back their own party&apos;s nominees and may cross
                          over for another party.
                        </>
                      )}
                    </>
                  )}
                </p>
              </div>
              {!noSenateVote &&
                data.positions.some((position) => position.appointedWithoutConfirmation) && (
                <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
                  <div className="text-body-sm font-semibold uppercase tracking-wider text-muted">
                    Direct staff seats
                  </div>
                  <p className="mt-1.5 text-body-sm leading-relaxed text-muted">
                    White House staff seats, such as the Chief of Staff, are appointed by the
                    President alone and take office at the next turn.
                  </p>
                </div>
              )}
              {data.actingEnabled && (
                <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
                  <div className="text-body-sm font-semibold uppercase tracking-wider text-muted">
                    Acting appointments
                  </div>
                  <p className="mt-1.5 text-body-sm leading-relaxed text-muted">
                    One caretaker per vacant seat per term without a Senate vote
                    {data.actingTenureTurns
                      ? `, lasting up to ${data.actingTenureTurns} turns`
                      : ""}
                    .
                  </p>
                </div>
              )}
            </section>

            <AdministrationTable
              cabinet={cabinet}
              title="Principal officers"
              headerAction={
                <Link
                  href={senateLink}
                  className="rounded-md border border-card-border px-2.5 py-1 text-body-sm font-medium text-muted transition-colors hover:text-foreground"
                >
                  {noSenateVote ? "Open Parliament" : "Open Senate"}
                </Link>
              }
            />
          </>
        )}
      </div>
    </div>
  );
}
