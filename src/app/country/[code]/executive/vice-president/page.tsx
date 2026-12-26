"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { CountryFlag } from "@/components/CountryFlag";
import { AdvisoryStrip, type CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";
import { OfficeholderPortrait } from "@/components/OfficeholderPortrait";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { Skeleton } from "@/components/ui/Skeleton";
import { type CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";
import { useVicePresidentOffice, type VpOfficeHolder } from "./useVicePresidentOffice";
import { VpActionPanel } from "./components/VpActionPanel";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";

function HolderRow({ label, holder }: { label: string; holder: VpOfficeHolder | null }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <OfficeholderPortrait
        compact
        role={label}
        holder={
          holder && {
            name: holder.characterName,
            avatarUrl: holder.avatarUrl,
            href: holder.isNPP
              ? holder.sequentialId != null
                ? `/politicians/npp/${holder.sequentialId}`
                : undefined
              : holder.characterId
                ? `/character/${holder.sequentialId ?? holder.characterId}`
                : undefined,
          }
        }
      />
      {holder?.partyName && holder.partyColor && (
        <PartyChip
          partyName={holder.partyName}
          partyColor={holder.partyColor}
          partyId={holder.party}
        />
      )}
    </div>
  );
}

export default function VicePresidentOfficePage() {
  const resolveCountryName = useCountryDisplayName();
  const params = useParams();
  const countryCode = (params.code as string).toLowerCase();
  const countryId = countryCode.toUpperCase() as CountryId;
  const countryName = resolveCountryName(countryId);

  const { data, loading, error, refetch } = useVicePresidentOffice(countryCode);

  if (loading) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6">
          <Skeleton className="h-[180px] w-full rounded-2xl" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
          <div className="rounded-xl border border-error/30 bg-error/10 p-6 text-center">
            <h2 className="text-heading font-semibold text-error">{error ?? "Failed to load"}</h2>
          </div>
        </div>
      </div>
    );
  }

  const advisories: CountryAdvisoryItem[] = [];
  if (!data.vicePresident) {
    advisories.push({
      id: "vp-vacant",
      tag: "Vacancy",
      tone: "warning",
      summary: "The Vice Presidency is currently vacant.",
    });
  } else if (data.isVicePresident && data.vpActionsRemaining > 0) {
    advisories.push({
      id: "vp-actions-ready",
      tag: "Ready",
      tone: "info",
      summary: `You have ${data.vpActionsRemaining} of ${data.actionCap} vice-presidential actions available this cycle.`,
    });
  }

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
        <header className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-card">
          <div className="p-6">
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
                href={`/country/${countryCode}/executive`}
                className="transition-colors hover:text-foreground"
              >
                Executive
              </Link>
              <span aria-hidden>/</span>
              <span className="font-medium text-foreground">Vice president</span>
            </nav>
            <div className="flex items-start justify-between gap-4">
              <h1 className="text-display font-bold text-foreground">Vice president</h1>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-card-border bg-card-muted px-2.5 py-1 font-mono text-body-sm font-medium tabular-nums text-foreground/80">
                {data.vpActionsRemaining}/{data.actionCap} Actions
              </span>
            </div>
            <div className="mt-4 space-y-2">
              <HolderRow label="Office holder" holder={data.vicePresident} />
              <HolderRow label="Serves under" holder={data.president} />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-px border-t border-card-border bg-card-border">
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Actions remaining</div>
              <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
                {data.vpActionsRemaining}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Action cap</div>
              <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
                {data.actionCap}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Office status</div>
              <div className="mt-0.5 text-body-lg font-semibold text-foreground">
                {data.vicePresident ? "Filled" : "Vacant"}
              </div>
            </div>
          </div>
        </header>

        {advisories.length > 0 && <AdvisoryStrip items={advisories} subtitle="" />}

        <VpActionPanel
          actions={data.actions}
          actionsRemaining={data.vpActionsRemaining}
          resetHint={data.resetHint}
          actionCap={data.actionCap}
          topUp={data.topUp}
          canAct={data.isVicePresident}
          hasPresident={!!data.president && !data.president.isNPP}
          countryCode={countryCode}
          onUpdate={refetch}
        />
      </div>
    </div>
  );
}
