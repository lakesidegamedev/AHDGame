"use client";

import { LegislatureCompositionSection } from "@/components/legislature/LegislatureCompositionSection";
import type { LegislatureCompositionData, LegislatureMember } from "@/components/legislature/types";
import type { CongressMembersResponse } from "@/lib/congress/types";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { LEADER_BADGE_SHORT, getSenateClassLabel } from "./CongressConstants";
import type { ChamberTab, SenateClassFilter, LeaderStrip } from "./CongressConstants";

function mapToCompositionData(
  data: CongressMembersResponse | null,
  countryId: CountryId
): LegislatureCompositionData {
  if (!data) {
    return { members: [], composition: [], totalSeats: 0, filledSeats: 0 };
  }

  const members: LegislatureMember[] = data.members.map((m) => ({
    id: m.id,
    characterId: m.characterId,
    sequentialId: m.sequentialId,
    characterName: m.characterName,
    avatarUrl: m.avatarUrl,
    borderKey: m.borderKey ?? null,
    tintColor: m.tintColor ?? null,
    region: m.state,
    party: m.party,
    partyName: m.partyName,
    partyColor: m.partyColor,
    countryId: m.countryId,
    seatsHeld: m.seatsHeld,
    isNPP: m.isNPP,
    isVacant: m.isVacant,
  }));

  const composition = data.composition.map((c) => ({
    party: c.party,
    partyName: c.partyName,
    partyColor: c.partyColor,
    economicPosition: c.economicPosition,
    seats: c.seats,
    countryId,
  }));

  return {
    members,
    composition,
    totalSeats: data.totalSeats,
    filledSeats:
      data.filledSeats ?? data.members.reduce((sum, member) => sum + member.seatsHeld, 0),
  };
}

function SenateClassFilterControls({
  senateClassFilter,
  setSenateClassFilter,
}: {
  senateClassFilter: SenateClassFilter;
  setSenateClassFilter: (v: SenateClassFilter) => void;
}) {
  return (
    <div className="flex items-center gap-3 overflow-x-auto border-b border-card-border">
      <span
        className="shrink-0 cursor-help whitespace-nowrap pb-2 text-body-sm text-muted"
        title="Senate classes determine election cycles. Class I, II, and III each have ~33 seats. About 1/3 of the Senate runs for reelection every 2 years. Senators serve 6-year terms."
      >
        Filter by class:
      </span>
      <div className="flex gap-0.5 text-body-sm">
        {([0, 1, 2, 3] as SenateClassFilter[]).map((cls) => {
          const tooltips: Record<number, string> = {
            0: "Show all senate members",
            1: "Class I: ~33 senators (elected in cycles 0, 3, 6...)",
            2: "Class II: ~33 senators (elected in cycles 1, 4, 7...)",
            3: "Class III: ~34 senators (elected in cycles 2, 5, 8...)",
          };
          const isSelected = senateClassFilter === cls;
          return (
            <button
              key={cls}
              type="button"
              aria-pressed={isSelected}
              title={tooltips[cls]}
              onClick={() => setSenateClassFilter(cls)}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                isSelected
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              {cls === 0 ? "All" : `Class ${getSenateClassLabel(cls)}`}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CongressCompositionTab({
  activeTab,
  senateData,
  houseData,
  senateClassFilter,
  setSenateClassFilter,
  leaders,
  countryId,
}: {
  activeTab: ChamberTab;
  senateData: CongressMembersResponse | null;
  houseData: CongressMembersResponse | null;
  senateClassFilter: SenateClassFilter;
  setSenateClassFilter: (v: SenateClassFilter) => void;
  leaders: LeaderStrip[];
  countryId: CountryId;
}) {
  const data = activeTab === "senate" ? senateData : houseData;
  const compositionData = mapToCompositionData(data, countryId);
  const chamberLeaders = (leaders ?? []).filter((l) => l.chamber === activeTab && l.characterId);
  const leaderBadges = new Map<string, string>(
    chamberLeaders.map((l) => [l.characterId!, LEADER_BADGE_SHORT[l.role] ?? l.label])
  );

  const chamberLabel =
    activeTab === "senate"
      ? COUNTRY_CLIENT_CONFIGS.US.legislature.upperChamber!.name
      : COUNTRY_CLIENT_CONFIGS.US.legislature.lowerChamber.name;

  // Senate class filter — uses the original CongressMember data for senateClass field
  const senateClassMap = new Map(
    (data?.members ?? []).filter((m) => m.senateClass).map((m) => [m.id, m.senateClass!])
  );

  const filterFn =
    activeTab === "senate" && senateClassFilter !== 0
      ? (member: LegislatureMember) => senateClassMap.get(member.id) === senateClassFilter
      : undefined;

  return (
    <LegislatureCompositionSection
      data={compositionData}
      chamberLabel={chamberLabel}
      chamberSubtitle={
        data?.apportionedSeats !== undefined && data.apportionedSeats !== data.totalSeats
          ? `${data.totalSeats} current seats · ${data.apportionedSeats} seats apportioned for future elections`
          : undefined
      }
      showSeatsColumn={activeTab === "house"}
      searchPlaceholder={`Search ${activeTab === "senate" ? "senators" : "representatives"}...`}
      regionLabel="State"
      defaultSort="region"
      countryId="US"
      extraControls={
        activeTab === "senate" ? (
          <SenateClassFilterControls
            senateClassFilter={senateClassFilter}
            setSenateClassFilter={setSenateClassFilter}
          />
        ) : undefined
      }
      filterFn={filterFn}
      leaderBadges={leaderBadges}
    />
  );
}
