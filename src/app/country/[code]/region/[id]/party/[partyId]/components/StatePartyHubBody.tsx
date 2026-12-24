"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { PsStrengthCard } from "@/components/party-hub/PsStrengthCard";
import { Avatar } from "@/components/Avatar";
import { StateFlag } from "@/components/StateFlag";
import { EmptyState, Figure } from "@/components/ui";
import { BuildOrgPanel } from "@/components/state/politics/orgActions/BuildOrgPanel";
import { TabFallback } from "@/components/state/TabFallback";

// The hub opens on Overview. Every other tab is one click away and each drags a
// heavy tree of its own (slate assignment pulls the office tables, recruiting
// pulls the action-cost rules, fundraising pulls the demographic seats), so they
// load with the shared tab skeleton instead of on first paint.
const StatePartyLeadershipElections = dynamic(
  () =>
    import("@/components/StatePartyLeadershipElections").then((m) => ({
      default: m.StatePartyLeadershipElections,
    })),
  { loading: TabFallback }
);
const WhipTabs = dynamic(
  () => import("@/components/party/WhipTabs").then((m) => ({ default: m.WhipTabs })),
  { loading: TabFallback }
);
const NppRecruitmentPanel = dynamic(
  () =>
    import("@/components/party/NppRecruitmentPanel").then((m) => ({
      default: m.NppRecruitmentPanel,
    })),
  { loading: TabFallback }
);
const DiscussionTab = dynamic(
  () => import("@/components/party/DiscussionTab").then((m) => ({ default: m.DiscussionTab })),
  { loading: TabFallback }
);
const SlateTab = dynamic(
  () =>
    import("@/app/country/[code]/parties/[id]/components/SlateTab").then((m) => ({
      default: m.SlateTab,
    })),
  { loading: TabFallback }
);
const StatePartyFundraisingPanel = dynamic(
  () =>
    import("./StatePartyFundraisingPanel").then((m) => ({ default: m.StatePartyFundraisingPanel })),
  { loading: TabFallback }
);
const StatePartyAdminTab = dynamic(
  () => import("./StatePartyAdminTab").then((m) => ({ default: m.StatePartyAdminTab })),
  { loading: TabFallback }
);
const StatePartyInfluencePanel = dynamic(
  () => import("./StatePartyInfluencePanel").then((m) => ({ default: m.StatePartyInfluencePanel })),
  { loading: TabFallback }
);
const StatePartyAnalyticsTab = dynamic(
  () => import("./StatePartyAnalyticsTab").then((m) => ({ default: m.StatePartyAnalyticsTab })),
  { loading: TabFallback }
);
import {
  STATE_PS_CAP_DEFAULT,
  STATE_PASSIVE_PS_PER_TURN,
} from "@/lib/politicalStrength/strengthConstants";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { regionPartyApiUrl } from "@/lib/urls";
import { StatePartyLeadershipPanel } from "./StatePartyLeadershipPanel";
import { StatePartyMetricsPanel } from "./StatePartyMetricsPanel";
import { fmt } from "./helpers";
import type { MainTab, StatePartyData, UserData } from "./types";
import type { StatePartyAnalyticsPayload } from "@/lib/partyAnalytics/types";
import type { useStatePartyTreasuryActions } from "./useStatePartyTreasuryActions";
import { NppAbbr } from "@/components/elections/NppAbbr";

type TreasuryActions = ReturnType<typeof useStatePartyTreasuryActions>;

interface StatePartyHubBodyProps {
  countryCode: string;
  stateId: string;
  partyId: string;
  activeTab: MainTab;
  nppSubtab: "recruitment" | "management";
  setNppSubtab: (v: "recruitment" | "management") => void;
  stateParty: StatePartyData;
  user: UserData | null;
  currentTurn: number;
  analyticsData: StatePartyAnalyticsPayload | null;
  fetchStateParty: () => void;
  treasury: TreasuryActions;
  msg: string;
  canInfluence: boolean;
  canViewExtendedTabs: boolean;
  canBuildOrg: boolean;
  canAssignCampaigner: boolean;
  canManageLead: boolean;
  canManageTreas: boolean;
  canManageTreasuryPlan: boolean;
  canChangeTax: boolean;
  canManageSlate: boolean;
  isMember: boolean;
  taxRate: number;
  setTaxRate: (v: number) => void;
  gotvPercent: number;
  setGotvPercent: (v: number) => void;
  gotvCategory: string;
  setGotvCategory: (v: string) => void;
  gotvGroup: string;
  setGotvGroup: (v: string) => void;
  suppressionPercent: number;
  setSuppressionPercent: (v: number) => void;
  suppressionCategory: string;
  setSuppressionCategory: (v: string) => void;
  suppressionGroup: string;
  setSuppressionGroup: (v: string) => void;
  transferReserveAmount: string;
  setTransferReserveAmount: (v: string) => void;
  memberSupportReserveAmount: string;
  setMemberSupportReserveAmount: (v: string) => void;
  nppRecruitmentReserveAmount: string;
  setNppRecruitmentReserveAmount: (v: string) => void;
  treasuryPreset: import("@/lib/treasury/partyTreasuryPresets").TreasuryPresetId;
  setTreasuryPreset: (v: import("@/lib/treasury/partyTreasuryPresets").TreasuryPresetId) => void;
  psInvestmentBudget: string;
  setPsInvestmentBudget: (v: string) => void;
}

export function StatePartyHubBody({
  countryCode,
  stateId,
  partyId,
  activeTab,
  nppSubtab,
  setNppSubtab,
  stateParty,
  user,
  currentTurn,
  analyticsData,
  fetchStateParty,
  treasury,
  msg,
  canInfluence,
  canViewExtendedTabs,
  canBuildOrg,
  canAssignCampaigner,
  canManageLead,
  canManageTreas,
  canManageTreasuryPlan,
  canChangeTax,
  canManageSlate,
  isMember,
  taxRate,
  setTaxRate,
  gotvPercent,
  setGotvPercent,
  gotvCategory,
  setGotvCategory,
  gotvGroup,
  setGotvGroup,
  suppressionPercent,
  setSuppressionPercent,
  suppressionCategory,
  setSuppressionCategory,
  suppressionGroup,
  setSuppressionGroup,
  transferReserveAmount,
  setTransferReserveAmount,
  memberSupportReserveAmount,
  setMemberSupportReserveAmount,
  nppRecruitmentReserveAmount,
  setNppRecruitmentReserveAmount,
  treasuryPreset,
  setTreasuryPreset,
  psInvestmentBudget,
  setPsInvestmentBudget,
}: StatePartyHubBodyProps) {
  const partyApiBase = regionPartyApiUrl(countryCode, stateId, partyId);
  const sortedMembers = [...stateParty.members].sort((a, b) => a.name.localeCompare(b.name));
  const slatePartyMembers = stateParty.members.map((member) => ({
    id: member.id,
    sequentialId: member.sequentialId,
    name: member.name,
    homeState: member.homeState,
    currentOffice: member.currentOffice,
    isNPP: member.isNPP,
  }));

  if (activeTab === "overview") {
    const ps = stateParty.politicalStrength ?? 0;
    const psCap = stateParty.effectivePsCap ?? STATE_PS_CAP_DEFAULT;
    const psPct = Math.min(100, Math.max(0, (ps / Math.max(1, psCap)) * 100));
    const vacantRoles = (
      [
        ["Chair", stateParty.chair],
        ["Vice Chair", stateParty.viceChair],
        ["Treasurer", stateParty.treasurer],
      ] as const
    )
      .filter(([, holder]) => holder === null)
      .map(([label]) => label);
    const filledLeaders = 3 - vacantRoles.length;
    const psFormatted = String(Math.round(ps * 10) / 10);
    const netHourly = stateParty.netHourlyTreasuryChange ?? 0;
    const showPsReady = canBuildOrg && stateParty.hasPresence && ps >= 1;
    const showVacancyCue = vacantRoles.length > 0;
    const baseHref = `/country/${countryCode.toLowerCase()}/region/${stateParty.stateId.toLowerCase()}/party/${stateParty.partyId}`;

    return (
      <div className="space-y-6">
        {/* 4-tile KPI command strip */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-card-border bg-card px-4 py-3.5 shadow-card">
            <div className="text-body-sm font-medium text-muted">Organization</div>
            <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
              {typeof stateParty.organization === "number" ? (
                <Figure kind="percent" value={stateParty.organization} digits={1} />
              ) : (
                `${stateParty.organization}%`
              )}
            </div>
            <div className="mt-0.5 text-body-sm text-muted">Statewide share</div>
          </div>

          <div className="rounded-xl border border-card-border bg-card px-4 py-3.5 shadow-card">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-body-sm font-medium text-muted">Political Strength</span>
              <span className="font-mono text-body-sm text-muted">
                +{STATE_PASSIVE_PS_PER_TURN}/turn
              </span>
            </div>
            <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
              {psFormatted}
              <span className="ml-1 text-body-sm font-normal text-muted">/ {psCap}</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-card-muted">
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${psPct}%` }}
              />
            </div>
          </div>

          <div className="rounded-xl border border-card-border bg-card px-4 py-3.5 shadow-card">
            <div className="text-body-sm font-medium text-muted">Treasury</div>
            <div className="mt-1 font-mono text-heading font-bold tabular-nums text-warning">
              {fmt(stateParty.treasury, stateParty.countryId)}
            </div>
            <div
              className={`mt-0.5 font-mono text-body-sm tabular-nums ${
                netHourly > 0 ? "text-success" : netHourly < 0 ? "text-error" : "text-muted"
              }`}
            >
              {netHourly > 0 ? "+" : ""}
              {fmt(netHourly, stateParty.countryId)}/hr
            </div>
          </div>

          <div className="rounded-xl border border-card-border bg-card px-4 py-3.5 shadow-card">
            <div className="text-body-sm font-medium text-muted">Members &amp; officers</div>
            <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
              {stateParty.memberCount}
            </div>
            <div
              className={`mt-0.5 text-body-sm ${
                vacantRoles.length > 0 ? "text-warning" : "text-success"
              }`}
            >
              {filledLeaders} / 3 leadership filled
            </div>
          </div>
        </div>

        {/* Non-blocking action cue bar: only shown when real actionable conditions exist */}
        {(showPsReady || showVacancyCue) && (
          <section
            aria-label="What to do next"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-card-border bg-card px-4 py-3 shadow-card"
          >
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-primary/15 px-2 py-0.5 text-body-sm font-bold uppercase tracking-wide text-primary">
                  Next steps
                </span>
                <p className="text-body-sm font-medium text-foreground">
                  {showPsReady && showVacancyCue
                    ? `${psFormatted} PS ready to build Organization, and ${vacantRoles.join(", ")} ${vacantRoles.length === 1 ? "is" : "are"} vacant.`
                    : showPsReady
                      ? `${psFormatted} Political Strength is available to invest in ${stateParty.stateName} Organization.`
                      : `Leadership ${vacantRoles.length === 1 ? "seat" : "seats"} vacant: ${vacantRoles.join(", ")}.`}
                </p>
              </div>
              <p className="text-body-sm text-muted">
                {showPsReady
                  ? "Use Build Organization below or save PS for campaigns and NPP work."
                  : "Check leadership elections to fill open seats."}
              </p>
            </div>
            {showVacancyCue && (
              <Link
                href={`${baseHref}?tab=elections`}
                className="shrink-0 rounded-lg border border-card-border bg-card-elevated px-3 py-1.5 text-body-sm font-semibold text-foreground transition-colors hover:border-primary/40 hover:text-primary"
              >
                View elections
              </Link>
            )}
          </section>
        )}

        {/* 2-column State Party Command Desk */}
        <div className="grid items-start gap-6 lg:grid-cols-12">
          <div className="min-w-0 space-y-6 lg:col-span-7">
            <StatePartyMetricsPanel stateParty={stateParty} />
            <BuildOrgPanel
              countryCode={countryCode}
              stateId={stateParty.stateId}
              partyId={stateParty.partyId}
              partyColor={stateParty.partyColor}
              ps={stateParty.politicalStrength}
              effectiveCap={psCap}
              hasPresence={stateParty.hasPresence}
              canBuildOrg={canBuildOrg}
              onSuccess={fetchStateParty}
            />
          </div>
          <div className="min-w-0 lg:col-span-5">
            <StatePartyLeadershipPanel
              stateParty={stateParty}
              user={user}
              canManageLead={canManageLead}
              canAssignCampaigner={canAssignCampaigner}
              onUpdate={fetchStateParty}
              hideAdminPanel={user?.isAdmin}
              stacked
            />
          </div>
        </div>
      </div>
    );
  }

  if (activeTab === "analytics") {
    return (
      <StatePartyAnalyticsTab
        countryCode={countryCode}
        stateId={stateParty.stateId}
        partyId={stateParty.partyId}
        initialData={analyticsData}
      />
    );
  }

  if (activeTab === "whip-room") {
    return canInfluence ? (
      <div className="space-y-4">
        <div className="rounded-lg border border-card-border bg-card px-4 py-3">
          <p className="text-body text-muted">
            Issue whips bill by bill and vote by vote from here. State parties can direct NPP voting
            pressure one target at a time.
          </p>
        </div>
        <WhipTabs
          showPlayerTab={false}
          isNational={false}
          countryId={countryCode}
          partyId={stateParty.partyId}
          partyColor={stateParty.partyColor}
          stateId={stateParty.stateId}
        />
      </div>
    ) : (
      <div className="rounded-xl border border-card-border bg-card p-6 text-body text-muted italic">
        Whip directives are restricted to the State Chair and Vice Chair.
      </div>
    );
  }

  if (activeTab === "slate") {
    return (
      <SlateTab
        countryCode={countryCode}
        countryId={stateParty.countryId}
        partyId={stateParty.partyId}
        partyColor={stateParty.partyColor}
        canManageSlate={!!canManageSlate}
        partyMembers={slatePartyMembers}
        scopeState={stateParty.stateId}
      />
    );
  }

  if (activeTab === "admin" && user?.isAdmin) {
    return <StatePartyAdminTab stateParty={stateParty} onUpdate={fetchStateParty} />;
  }

  if (activeTab === "actions" && canViewExtendedTabs) {
    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
          <h2 className="mb-4 text-body font-semibold text-muted">Party resources</h2>
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="flex flex-col justify-center rounded-lg border border-card-border/70 bg-card-elevated/40 px-4 py-3.5">
              <span className="text-body-sm text-muted">Treasury</span>
              <span className="mt-1 font-mono text-heading font-bold tabular-nums text-warning">
                {fmt(stateParty.treasury, stateParty.countryId)}
              </span>
            </div>
            <PsStrengthCard
              current={stateParty.politicalStrength ?? 0}
              cap={stateParty.effectivePsCap ?? STATE_PS_CAP_DEFAULT}
              scope="state"
            />
          </div>
        </div>

        <div className="flex gap-1 border-b border-card-border" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={nppSubtab === "recruitment"}
            onClick={() => setNppSubtab("recruitment")}
            className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors ${
              nppSubtab === "recruitment"
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
            }`}
          >
            Recruitment
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={nppSubtab === "management"}
            onClick={() => setNppSubtab("management")}
            className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors ${
              nppSubtab === "management"
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
            }`}
          >
            Management
          </button>
        </div>

        {nppSubtab === "recruitment" ? (
          <NppRecruitmentPanel
            partyId={stateParty.partyId}
            countryId={stateParty.countryId}
            stateId={stateParty.stateId}
            isNational={false}
          />
        ) : (
          <StatePartyInfluencePanel
            partyId={stateParty.partyId}
            partyColor={stateParty.partyColor}
            countryId={stateParty.countryId}
            stateId={stateParty.stateId}
            stateName={stateParty.stateName}
            onPartyRefresh={fetchStateParty}
          />
        )}
      </div>
    );
  }

  if (activeTab === "elections") {
    return (
      <StatePartyLeadershipElections
        stateId={stateParty.stateId}
        countryId={stateParty.countryId}
        partyId={stateParty.partyId}
        partyColor={stateParty.partyColor}
        partyName={stateParty.partyName}
        currentTurn={currentTurn}
      />
    );
  }

  if (activeTab === "treasury") {
    return (
      <StatePartyFundraisingPanel
        stateParty={stateParty}
        user={user}
        isMember={isMember}
        canManageTreas={canManageTreas}
        canManageTreasuryPlan={!!canManageTreasuryPlan}
        canChangeTax={canChangeTax}
        taxRate={taxRate}
        setTaxRate={setTaxRate}
        savingTax={treasury.savingTax}
        handleSaveTax={treasury.handleSaveTax}
        psInvestmentBudget={psInvestmentBudget}
        setPsInvestmentBudget={setPsInvestmentBudget}
        savingPsInvestment={treasury.savingPsInvestment}
        handleSavePsInvestment={treasury.handleSavePsInvestment}
        gotvPercent={gotvPercent}
        setGotvPercent={setGotvPercent}
        gotvCategory={gotvCategory}
        setGotvCategory={setGotvCategory}
        gotvGroup={gotvGroup}
        setGotvGroup={setGotvGroup}
        savingGotv={treasury.savingGotv}
        handleSaveGotv={treasury.handleSaveGotv}
        suppressionPercent={suppressionPercent}
        setSuppressionPercent={setSuppressionPercent}
        suppressionCategory={suppressionCategory}
        setSuppressionCategory={setSuppressionCategory}
        suppressionGroup={suppressionGroup}
        setSuppressionGroup={setSuppressionGroup}
        savingSuppression={treasury.savingSuppression}
        handleSaveSuppression={treasury.handleSaveSuppression}
        transferReserveAmount={transferReserveAmount}
        setTransferReserveAmount={setTransferReserveAmount}
        memberSupportReserveAmount={memberSupportReserveAmount}
        setMemberSupportReserveAmount={setMemberSupportReserveAmount}
        nppRecruitmentReserveAmount={nppRecruitmentReserveAmount}
        setNppRecruitmentReserveAmount={setNppRecruitmentReserveAmount}
        treasuryPreset={treasuryPreset}
        setTreasuryPreset={setTreasuryPreset}
        savingTreasuryPlan={treasury.savingTreasuryPlan}
        handleSaveTreasuryPlan={treasury.handleSaveTreasuryPlan}
        transferAmount={treasury.transferAmount}
        setTransferAmount={treasury.setTransferAmount}
        transferring={treasury.transferring}
        handleTransfer={treasury.handleTransfer}
        sendMemberId={treasury.sendMemberId}
        setSendMemberId={treasury.setSendMemberId}
        sendAmount={treasury.sendAmount}
        setSendAmount={treasury.setSendAmount}
        sending={treasury.sending}
        handleSendToMember={treasury.handleSendToMember}
        msg={msg}
        sortedMembers={sortedMembers}
        donateAmount={treasury.donateAmount}
        setDonateAmount={treasury.setDonateAmount}
        donating={treasury.donating}
        handleDonate={treasury.handleDonate}
      />
    );
  }

  if (activeTab === "members") {
    return (
      <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
        {stateParty.members.length === 0 ? (
          <EmptyState
            title="No members in this state yet"
            description="Members will appear here once they join this party in this state."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body">
              <thead>
                <tr className="border-b border-card-border text-left">
                  <th className="pb-3 pl-2 font-medium text-muted">Member</th>
                  <th className="pb-3 font-medium text-muted">Home</th>
                  <th className="pb-3 font-medium text-muted">Office</th>
                  <th className="pb-3 font-medium text-muted">Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border/70">
                {sortedMembers.map((m) => {
                  const isStateCampaignerRow = !m.isNPP && stateParty.campaigner?.id === m.id;
                  const isNationalCampaignerRow =
                    !m.isNPP && stateParty.nationalCampaignerIds.includes(m.id);
                  const role =
                    m.id === stateParty.chair?.id
                      ? "State Chair"
                      : m.id === stateParty.viceChair?.id
                        ? "Vice Chair"
                        : m.id === stateParty.treasurer?.id
                          ? "Treasurer"
                          : isStateCampaignerRow
                            ? "State Campaigner"
                            : isNationalCampaignerRow
                              ? "National Campaigner"
                              : null;
                  const profileHref = m.isNPP
                    ? `/politicians/npp/${m.sequentialId ?? m.id}`
                    : `/character/${m.sequentialId ?? m.id}`;
                  return (
                    <tr key={m.id} className="group transition-colors hover:bg-card-elevated/35">
                      <td className="py-3 pl-2">
                        <Link
                          href={profileHref}
                          className="inline-flex items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                        >
                          <Avatar
                            url={m.avatarUrl}
                            name={m.name}
                            size="h-8 w-8"
                            borderKey={m.borderKey}
                            tintColor={m.tintColor}
                          />
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-foreground transition-colors group-hover:text-primary group-hover:underline">
                              {m.name}
                            </span>
                            {m.isNPP && (
                              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-body-sm font-medium text-primary">
                                <NppAbbr />
                              </span>
                            )}
                          </span>
                        </Link>
                      </td>
                      <td className="py-3 align-middle">
                        {m.homeState ? (
                          <Link
                            href={`/country/${countryCode.toLowerCase()}/region/${m.homeState.toLowerCase()}`}
                            className="inline-flex items-center gap-1.5 text-body-sm text-muted hover:text-foreground hover:underline"
                          >
                            <StateFlag stateId={m.homeState} size="sm" />
                            <span>{m.homeState}</span>
                          </Link>
                        ) : (
                          <span className="text-muted/50">-</span>
                        )}
                      </td>
                      <td className="py-3 align-middle">
                        {m.currentOffice ? (
                          <span className="font-medium text-primary">
                            {getOfficeLabel(m.currentOffice, stateParty.countryId)}
                          </span>
                        ) : (
                          <span className="text-muted/50">-</span>
                        )}
                      </td>
                      <td className="py-3 align-middle">
                        {role ? (
                          <span
                            className="inline-flex items-center rounded-full border px-2.5 py-1 text-body-sm font-medium"
                            style={{
                              backgroundColor: `${stateParty.partyColor}15`,
                              color: stateParty.partyColor,
                              borderColor: `${stateParty.partyColor}30`,
                            }}
                          >
                            {role}
                          </span>
                        ) : (
                          <span className="text-body-sm text-muted">Member</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  if (activeTab === "discussion") {
    return (
      <DiscussionTab
        apiBasePath={`${partyApiBase}/discussion`}
        isModerator={!!(user?.isModerator || user?.isAdmin)}
      />
    );
  }

  return null;
}
