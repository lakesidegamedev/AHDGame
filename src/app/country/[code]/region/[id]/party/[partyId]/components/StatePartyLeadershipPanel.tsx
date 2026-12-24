"use client";
import { WikiHelpLink } from "@/components/wiki/WikiHelpLink";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useState } from "react";
import Link from "next/link";
import { CountryFlag } from "@/components/CountryFlag";
import { PartyLogo } from "@/components/PartyLogo";
import { OfficeholderPortrait } from "@/components/OfficeholderPortrait";
import { CampaignerPicker } from "@/components/party/CampaignerPicker";
import { StatePartyLeadershipManager } from "@/components/StatePartyLeadershipManager";
import { DEFAULT_LEGACY_COUNTRY_ID } from "@/lib/constants/countryClientConfig";
import { regionPartyApiUrl } from "@/lib/urls";
import { getMessageStyle } from "@/lib/utils/formattersCore";
import { partyUrl } from "@/lib/urls";
import type { StatePartyData, UserData, LeaderInfo, Position } from "./types";
import { APPOINT_LABELS } from "./helpers";
import { apiErrorText } from "@/lib/errors/catalog";

// ─── Admin Appointment Panel ──────────────────────────────────────────────────

function AdminAppointmentPanel({
  stateId,
  partyId,
  members,
  chair,
  viceChair,
  treasurer,
  onUpdate,
}: {
  stateId: string;
  partyId: string;
  members: { id: string; name: string }[];
  chair: LeaderInfo | null;
  viceChair: LeaderInfo | null;
  treasurer: LeaderInfo | null;
  onUpdate: () => void;
}) {
  const [selections, setSelections] = useState<Record<Position, string>>({
    chair: chair?.id ?? "",
    viceChair: viceChair?.id ?? "",
    treasurer: treasurer?.id ?? "",
  });
  const [loading, setLoading] = useState<Position | null>(null);
  const [message, setMessage] = useState("");

  const appoint = async (position: Position) => {
    const characterId = selections[position] || null;
    const targetName = characterId
      ? (members.find((m) => m.id === characterId)?.name ?? "Unknown")
      : "(Vacant)";
    if (
      !confirm(
        `Appoint ${targetName} as ${APPOINT_LABELS[position]}? Active elections for this position will be cancelled.`
      )
    )
      return;
    setLoading(position);
    setMessage("");
    try {
      const res = await fetch(`/api/admin/state-party/${stateId}/${partyId}/appoint`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ position, characterId }),
      });
      const data = await res.json();
      setMessage(res.ok ? `✓ ${data.message}` : `✗ ${apiErrorText(data, "Request failed")}`);
      if (res.ok) onUpdate();
    } catch {
      setMessage("✗ Network error");
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="rounded-xl border border-error/30 bg-error/5 p-4 space-y-3">
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-error/15 px-2 py-0.5 text-body-sm font-bold text-error uppercase tracking-wide">
          Admin
        </span>
        <span className="text-body font-semibold">Direct appointment</span>
      </div>
      <p className="text-body-sm text-muted/70">
        Directly appoint or vacate any leadership position. Active elections for the affected
        position will be cancelled automatically.
      </p>
      {message && (
        <div className={`rounded-lg p-2.5 text-body-sm ${getMessageStyle(message)}`}>{message}</div>
      )}
      <div className="space-y-2">
        {(["chair", "viceChair", "treasurer"] as Position[]).map((position) => (
          <div key={position} className="flex flex-wrap items-center gap-3">
            <span className="text-body-sm text-muted w-20 shrink-0">
              {APPOINT_LABELS[position]}:
            </span>
            <select
              value={selections[position]}
              onChange={(e) => setSelections((prev) => ({ ...prev, [position]: e.target.value }))}
              className="flex-1 min-w-40 rounded-lg border border-card-border bg-background px-3 py-1.5 text-body transition-colors duration-150 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="">(Vacant)</option>
              {[...members]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
            <button
              onClick={() => appoint(position)}
              disabled={loading !== null}
              className="rounded-lg border border-error/40 bg-error/10 px-3 py-1.5 text-body-sm font-semibold text-error hover:bg-error/20 disabled:opacity-40"
            >
              {loading === position ? "…" : "Appoint"}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── StatePartyLeadershipPanel ────────────────────────────────────────────────

interface StatePartyLeadershipPanelProps {
  stateParty: StatePartyData;
  user: UserData | null;
  canManageLead: boolean;
  /** Whether the viewer can assign the state campaigner (state chair OR national chair OR admin). */
  canAssignCampaigner: boolean;
  onUpdate: () => void;
  hideAdminPanel?: boolean; // Hide admin panel (it's shown in Admin tab instead)
  /** Stack officer rows cleanly inside a narrow column (Overview command desk). */
  stacked?: boolean;
}

export function StatePartyLeadershipPanel({
  stateParty,
  user,
  canManageLead,
  canAssignCampaigner,
  onUpdate,
  hideAdminPanel = false,
  stacked = false,
}: StatePartyLeadershipPanelProps) {
  const filledCount = (["chair", "viceChair", "treasurer"] as const).filter(
    (k) => stateParty[k] !== null
  ).length;
  return (
    <div className="space-y-4 rounded-xl border border-card-border bg-card p-6 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-semibold text-foreground">State party leadership</h2>
          <span className="rounded-full bg-card-muted px-2 py-0.5 font-mono text-body-sm tabular-nums text-muted">
            {filledCount} / 3
          </span>
          <WikiHelpLink screen="party-leadership" />
        </div>
        <Link
          href={partyUrl(stateParty.countryId ?? DEFAULT_LEGACY_COUNTRY_ID, stateParty.partyId)}
          className="inline-flex items-center gap-1.5 rounded-full border border-card-border bg-card-elevated px-2.5 py-1 text-body-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
        >
          <CountryFlag country={stateParty.countryId ?? DEFAULT_LEGACY_COUNTRY_ID} size="sm" />
          <PartyLogo
            partyId={stateParty.partyId}
            partyColor={stateParty.partyColor}
            logoUrl={stateParty.partyLogoUrl}
            size="h-4 w-4"
            countryId={stateParty.countryId ?? DEFAULT_LEGACY_COUNTRY_ID}
          />
          <span>{stateParty.partyName} National →</span>
        </Link>
      </div>
      <div className={stacked ? "grid gap-2.5" : "grid gap-3 md:grid-cols-3"}>
        {(
          [
            ["chair", "State Chair"],
            ["viceChair", "Vice Chair"],
            ["treasurer", "Treasurer"],
          ] as [keyof StatePartyData, string][]
        ).map(([field, label]) => {
          const leader = stateParty[field] as LeaderInfo | null;
          const vacant = !leader;
          return (
            <div
              key={field}
              className={`rounded-lg border p-3.5 transition-colors ${
                vacant
                  ? "border-dashed border-card-border bg-card-muted/60"
                  : "border-card-border bg-card-elevated/35 hover:bg-card-elevated/60"
              }`}
            >
              <OfficeholderPortrait
                compact={stacked}
                role={label}
                holder={
                  leader && {
                    ...leader,
                    borderKey: leader.borderKey,
                    tintColor: leader.tintColor,
                    href: `/character/${leader.sequentialId ?? leader.id}`,
                  }
                }
              />
            </div>
          );
        })}
      </div>

      {/* State Campaigner — single slot, in-state members only */}
      <div className="rounded-lg border border-card-border bg-background p-4 space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-body-sm font-medium text-muted">Campaigner</div>
          <span
            className="rounded-full border border-card-border px-2 py-0.5 text-body-sm font-bold uppercase tracking-wider text-muted"
            title="Chair-assigned. Spends the state party's Political Strength (PS) to build Organization on its behalf."
          >
            Spend on behalf
          </span>
        </div>
        <CampaignerPicker
          mode="single"
          current={stateParty.campaigner ? [stateParty.campaigner] : []}
          members={stateParty.members.map((m) => ({
            id: m.id,
            name: m.name,
            homeState: m.homeState,
            isNPP: m.isNPP,
          }))}
          filterStateId={stateParty.stateId}
          partyColor={stateParty.partyColor}
          canAssign={canAssignCampaigner}
          onSave={async (ids) => {
            const res = await fetch(
              `${regionPartyApiUrl(stateParty.countryId, stateParty.stateId, stateParty.partyId)}/campaigners`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ campaignerId: ids[0] ?? null }),
              }
            );
            const data = await res.json();
            if (!res.ok) throw new Error(apiErrorText(data, "Save failed"));
            onUpdate();
          }}
        />
        <p className="text-body-sm text-muted">
          Only party members whose home state is {displayCanadianRegionCode(stateParty.stateId)} can
          be picked. Campaigners can spend the state party&apos;s PS to build Organization.
          Managing, moving, and recruiting non-player politicians (NPPs) stays with the chair, vice
          chair, and admins.
        </p>
      </div>

      {/* Management (Admin Appointment or Leadership Manager) */}
      {!hideAdminPanel && user?.isAdmin ? (
        <AdminAppointmentPanel
          stateId={stateParty.stateId}
          partyId={stateParty.partyId}
          members={stateParty.members.filter((m) => !m.isNPP)}
          chair={stateParty.chair}
          viceChair={stateParty.viceChair}
          treasurer={stateParty.treasurer}
          onUpdate={onUpdate}
        />
      ) : (
        canManageLead && (
          <StatePartyLeadershipManager
            stateId={stateParty.stateId}
            countryId={stateParty.countryId}
            partyId={stateParty.partyId}
            partyColor={stateParty.partyColor}
            chair={stateParty.chair}
            members={stateParty.members.filter((m) => !m.isNPP)}
            canManageChair={
              stateParty.nationalChairId !== null &&
              user?.character?.id === stateParty.nationalChairId
            }
            onUpdate={onUpdate}
          />
        )
      )}
    </div>
  );
}

// ─── Exported Admin Panel (for Admin tab) ─────────────────────────────────────

export { AdminAppointmentPanel };
