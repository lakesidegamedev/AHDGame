"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { partyApiUrl } from "@/lib/urls";
import { CaucusAffiliationBadge } from "@/components/party/CaucusAffiliationBadge";
import type { CaucusAffiliation } from "@/lib/caucus/affiliations";
import { EmptyState } from "@/components/ui/EmptyState";
import type { PartyData } from "../../../../../../lib/parties/dto/partyView";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { PARTY_SECTION_HEADING_CLASS } from "@/components/party/partyPageStyles";
import { NppAbbr } from "@/components/elections/NppAbbr";
import { partyMemberOfficeLabels } from "./partyMemberRole";
import { stateRoleLabel } from "@/lib/parties/rules/stateRoles";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { formatLeanValue } from "@/lib/utils/demographics";

function memberRoleLabel(
  party: PartyData,
  m: PartyData["members"][number],
  isCampaigner: boolean
): string | null {
  if (m.isNPP) return null;
  const labels = partyMemberOfficeLabels(party, m.id);
  if (labels.length) return labels.join(", ");
  if (m.stateRoles?.length)
    return m.stateRoles
      .map((r) => stateRoleLabel(r, displayCanadianRegionCode(r.stateId)))
      .join(", ");
  return isCampaigner ? "Campaigner" : null;
}

type RosterFilter = "all" | "player" | "npp";
type RosterSort = "default" | "economic" | "social" | "caucus";
const EMPTY_AFFILIATIONS: Record<string, CaucusAffiliation> = {};

export function MembersPanel({
  party,
  isAuthenticated = false,
  canViewCaucus = false,
}: {
  party: PartyData;
  isAuthenticated?: boolean;
  canViewCaucus?: boolean;
}) {
  const translate = useTranslations("parties.memberRoster");
  const scope = `${party.countryId}:${party.id}`;
  const [loaded, setLoaded] = useState<{
    scope: string;
    affiliations: Record<string, CaucusAffiliation>;
    ok: boolean;
  }>({ scope: "", affiliations: {}, ok: false });
  const affiliations = loaded.scope === scope ? loaded.affiliations : EMPTY_AFFILIATIONS;
  const canSortCaucus = isAuthenticated && loaded.scope === scope && loaded.ok;
  useEffect(() => {
    if (!isAuthenticated) return;
    const controller = new AbortController();
    void fetch(`${partyApiUrl(party.countryId, party.id)}/caucus-affiliations`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { affiliations: Record<string, CaucusAffiliation> } | null) => {
        if (!controller.signal.aborted)
          setLoaded({ scope, affiliations: data?.affiliations ?? {}, ok: data !== null });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ scope, affiliations: {}, ok: false });
      });
    return () => controller.abort();
  }, [party.countryId, party.id, isAuthenticated, scope]);
  const [filter, setFilter] = useState<RosterFilter>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<RosterSort>("default");
  const effectiveSort = sort === "caucus" && !canSortCaucus ? "default" : sort;

  const filteredMembers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = party.members.filter((m) => {
      if (filter === "player" && m.isNPP) return false;
      if (filter === "npp" && !m.isNPP) return false;
      if (q && !m.name.toLowerCase().includes(q)) return false;
      return true;
    });
    if (effectiveSort === "default") return filtered;
    return filtered.sort((a, b) => {
      if (effectiveSort === "caucus") {
        const name = (m: PartyData["members"][number]) =>
          affiliations[`${m.isNPP ? "npp" : "character"}:${m.id}`]?.name;
        const left = name(a),
          right = name(b);
        if (!left || !right) return left ? -1 : right ? 1 : 0;
        return left.localeCompare(right);
      }
      const axis = effectiveSort === "economic" ? "economicPosition" : "socialPosition";
      const left = a[axis],
        right = b[axis];
      const leftKnown = typeof left === "number" && Number.isFinite(left);
      const rightKnown = typeof right === "number" && Number.isFinite(right);
      if (!leftKnown || !rightKnown) return leftKnown ? -1 : rightKnown ? 1 : 0;
      return left - right;
    });
  }, [party.members, filter, search, effectiveSort, affiliations]);

  const playerCount = party.members.filter((m) => !m.isNPP).length;
  const nppCount = party.members.length - playerCount;

  return (
    <section aria-labelledby="party-members-title">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="party-members-title" className={PARTY_SECTION_HEADING_CLASS}>
            Party members
          </h2>
          <span className="text-body-sm text-muted">
            {filteredMembers.length} of {party.members.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            placeholder="Search by name…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="rounded-md border border-card-border bg-background px-3 py-1.5 text-body"
          />
          <label className="flex items-center gap-2 text-body-sm text-muted">
            {translate("sortLabel")}
            <select
              value={effectiveSort}
              onChange={(event) => setSort(event.target.value as RosterSort)}
              className="rounded-md border border-card-border bg-background px-3 py-1.5 text-body"
            >
              <option value="default">{translate("sortDefault")}</option>
              <option value="economic">{translate("sortEconomic")}</option>
              <option value="social">{translate("sortSocial")}</option>
              {canSortCaucus && <option value="caucus">{translate("sortCaucus")}</option>}
            </select>
          </label>
          <div className={`${PILL_TRACK} text-body`} role="tablist" aria-label="Filter roster">
            <FilterButton
              label="All"
              count={party.members.length}
              active={filter === "all"}
              onClick={() => setFilter("all")}
            />
            <FilterButton
              label="Players"
              count={playerCount}
              active={filter === "player"}
              onClick={() => setFilter("player")}
            />
            <FilterButton
              label="NPPs"
              count={nppCount}
              active={filter === "npp"}
              onClick={() => setFilter("npp")}
            />
          </div>
        </div>
      </div>

      {filteredMembers.length === 0 ? (
        <div className="border-y border-card-border py-6">
          <EmptyState
            title={party.members.length === 0 ? "No members yet" : "No matching members"}
            description={
              party.members.length === 0
                ? "Members will appear here once they join this party."
                : "Try clearing the search or selecting a different filter."
            }
          />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-body">
            <thead>
              <tr className="border-y border-card-border text-left text-body-sm text-muted">
                <th className="py-2.5 pr-6 font-medium">Name</th>
                <th className="px-6 py-2.5 font-medium">Home state</th>
                <th className="px-6 py-2.5 font-medium">Office</th>
                <th className="px-6 py-2.5 font-medium">Role</th>
                <th className="px-6 py-2.5 font-medium">{translate("economic")}</th>
                <th className="px-6 py-2.5 font-medium">{translate("social")}</th>
                <th className="py-2.5 pl-6 text-right font-medium">Party influence</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border border-b border-card-border">
              {filteredMembers.map((m) => {
                const isCampaigner = !m.isNPP && party.campaigners.some((c) => c.id === m.id);
                const role = memberRoleLabel(party, m, isCampaigner);
                const affiliation = isAuthenticated
                  ? affiliations[`${m.isNPP ? "npp" : "character"}:${m.id}`]
                  : undefined;
                return (
                  <tr
                    key={m.isNPP ? `npp-${m.id}` : m.id}
                    className="transition-colors hover:bg-card-elevated/50"
                  >
                    <td className="py-3 pr-6">
                      <div className="flex items-baseline gap-2">
                        <Link
                          href={
                            m.isNPP
                              ? `/politicians/npp/${m.sequentialId ?? m.id}`
                              : `/character/${m.sequentialId ?? m.id}`
                          }
                          className="font-medium text-foreground hover:underline"
                        >
                          {m.name}
                        </Link>
                        {affiliation && (
                          <CaucusAffiliationBadge
                            affiliation={affiliation}
                            countryId={party.countryId}
                            partyId={party.id}
                            canViewCaucus={canViewCaucus}
                          />
                        )}
                        {m.isNPP && (
                          <span className="text-body-sm text-muted">
                            <NppAbbr />
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-3 text-muted">
                      {displayCanadianRegionCode(m.homeState)}
                    </td>
                    <td className="px-6 py-3">
                      {m.currentOffice ? (
                        <span className="text-foreground">
                          {getOfficeLabel(m.currentOffice, party.countryId)}
                        </span>
                      ) : (
                        <span className="text-muted/50">—</span>
                      )}
                    </td>
                    <td className="px-6 py-3">
                      {role ? (
                        <span className="font-semibold text-foreground">{role}</span>
                      ) : (
                        <span className="text-muted">Member</span>
                      )}
                    </td>
                    <td className="px-6 py-3 tabular-nums">
                      {typeof m.economicPosition === "number" && Number.isFinite(m.economicPosition)
                        ? formatLeanValue(m.economicPosition)
                        : "—"}
                    </td>
                    <td className="px-6 py-3 tabular-nums">
                      {typeof m.socialPosition === "number" && Number.isFinite(m.socialPosition)
                        ? formatLeanValue(m.socialPosition)
                        : "—"}
                    </td>
                    <td className="py-3 pl-6 text-right tabular-nums">
                      {m.isNPP ? (
                        <span className="text-muted/50">—</span>
                      ) : (
                        <span className="font-medium">{(m.partyInfluence ?? 0).toFixed(1)}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FilterButton({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`px-3 py-1.5 ${pillClass(active)}`}
    >
      {label}
      <span className="ml-1.5 text-body-sm tabular-nums text-muted">{count}</span>
    </button>
  );
}
