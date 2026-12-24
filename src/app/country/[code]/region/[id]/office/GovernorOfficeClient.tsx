"use client";

import { isPremierLabel, PREMIER_ELECTION_NOTE } from "@/lib/states/premierElectionNote";
import { useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/Avatar";
import { regionUrl } from "@/lib/urls";
import { HeroImage } from "@/components/HeroImage";
import { type CountryId } from "@/lib/constants/countriesCore";
import { GUBERNATORIAL_ACTION_CAP } from "@/lib/constants/governorOffice";
import type { OfficePoolTopUpStatus } from "@/lib/actions/officePoolTopUpRules";
import { OfficePoolTopUpButton } from "@/components/officials/OfficePoolTopUpButton";
import ImpeachmentPanel from "@/app/whitehouse/ImpeachmentPanel";
import { OverviewTab } from "./tabs/OverviewTab";
import type { AwaitingAssentBill, LegislationActivity } from "./tabs/LegislationTab";
import type { EligibleNpp } from "./tabs/legislation/QueueBillModal";
import type { ActiveOrder, LegTypeOpt, OrderHistoryEntry } from "./tabs/OrdersTab";
import type { MostRecentAddressSummary } from "./tabs/AddressTab";
import type { ActiveEndorsement } from "./tabs/EndorsementsTab";
import type { DevolutionDriverSnapshot } from "./tabs/DevolutionTab";
import type { ReferendumPanelData } from "./tabs/devolution/ReferendumPanel";
import type { Race } from "./tabs/endorsements/RaceList";
import type { DevolutionPolicy } from "@/lib/db/types/governorOfficeState";
import {
  usesSovereigntyWording,
  sovereigntyRegionIn,
} from "@/lib/referendum/rules/sovereigntyRegions";
import { TabFallback } from "@/components/state/TabFallback";
import { AdvisoryStrip } from "@/components/country/AdvisoryStrip";
import { buildGovernorAdvisories } from "./governorAdvisories";

// Only the Overview tab is open on arrival; the others are one click away and
// each pulls its own heavy tree (the legislation tab drags the metric catalog
// and the demographic weights in with its bill queue). Same skeleton the
// region tab shells use, so a tab swap reserves its space before the chunk
// lands instead of collapsing the page.
const LegislationTab = dynamic(
  () => import("./tabs/LegislationTab").then((m) => ({ default: m.LegislationTab })),
  { loading: TabFallback }
);
const OrdersTab = dynamic(
  () => import("./tabs/OrdersTab").then((m) => ({ default: m.OrdersTab })),
  { loading: TabFallback }
);
const AddressTab = dynamic(
  () => import("./tabs/AddressTab").then((m) => ({ default: m.AddressTab })),
  { loading: TabFallback }
);
const EndorsementsTab = dynamic(
  () => import("./tabs/EndorsementsTab").then((m) => ({ default: m.EndorsementsTab })),
  { loading: TabFallback }
);
const DevolutionTab = dynamic(
  () => import("./tabs/DevolutionTab").then((m) => ({ default: m.DevolutionTab })),
  { loading: TabFallback }
);

type TabKey = "overview" | "devolution" | "legislation" | "orders" | "address" | "endorsements";

interface Props {
  legislationVersion: "v1" | "v2";
  countryId: CountryId;
  stateId: string;
  stateName: string;
  /**
   * Resolved on the server: the banner depends on the country registry and every
   * country's region image map, which is not worth shipping for one <img src>.
   */
  bannerSrc: string | null;
  regionalTitle: string;
  lieutenantGovernor?: { name: string | null; canAppoint: boolean };
  /** Plural for the regional executive's orders ("Executive Orders", "Orders in Council"). */
  ordersLabel: string;
  officeHolderName: string | null;
  officeHolderAvatarUrl: string | null;
  officeHolderBorderKey?: string | null;
  officeHolderTintColor?: string | null;
  officeHolderPartyName: string | null;
  officeHolderPartyAbbreviation: string | null;
  officeHolderPartyColor: string | null;
  viewerIsAdmin: boolean;
  viewerIsHolder: boolean;
  /**
   * Viewer may drive the office's institutional actions (Orders / Legislation /
   * Devolution). True for the human holder, and for an authorized party officer
   * of an NPP-held office. Address / Endorsements stay gated to `viewerIsHolder`.
   */
  viewerCanManage: boolean;
  gubernatorialActions: number;
  lastActionGrantedTurn: number;
  /** Holder-only state for buying +1 office action with main AP. */
  topUp: OfficePoolTopUpStatus | null;
  awaitingAssentBills: AwaitingAssentBill[];
  activeOrders: ActiveOrder[];
  orderHistory: OrderHistoryEntry[];
  legislationTypes: LegTypeOpt[];
  currentTurn: number;
  mostRecentAddress: MostRecentAddressSummary | null;
  addressAvailableAtTurn: number;
  activeEndorsements: ActiveEndorsement[];
  availableRaces: Race[];
  legislationActivity: LegislationActivity;
  eligibleNpps: EligibleNpp[];
  /** Devolution tab data, present only for sovereignty-region executives. */
  devolution: {
    currentValue: number;
    currentTrend: number;
    currentPolicy: DevolutionPolicy;
    westminsterPolicy: DevolutionPolicy;
    policyChangedAtTurn: number | null;
    highDesireElectionBonus: number;
    driverPreview: DevolutionDriverSnapshot;
    referendum: ReferendumPanelData;
  } | null;
}

function buildTabs(
  showDevolution: boolean,
  stateId: string
): Array<{ key: TabKey; label: string }> {
  const tabs: Array<{ key: TabKey; label: string }> = [{ key: "overview", label: "Overview" }];
  if (showDevolution)
    tabs.push({
      key: "devolution",
      label: usesSovereigntyWording(stateId) ? "Sovereignty" : "Devolution",
    });
  tabs.push(
    { key: "legislation", label: "Legislation" },
    { key: "orders", label: "Orders" },
    { key: "address", label: "Address" },
    { key: "endorsements", label: "Endorsements" }
  );
  return tabs;
}

export function GovernorOfficeClient(props: Props) {
  const showDevolution =
    sovereigntyRegionIn(props.countryId, props.stateId) != null && props.devolution != null;
  const tabs = buildTabs(showDevolution, props.stateId);
  const [selectedTab, setSelectedTab] = useState<TabKey>("overview");
  const active = selectedTab === "devolution" && !showDevolution ? "overview" : selectedTab;
  const router = useRouter();

  // Some regional titles already encode the state name ("Mayor of London")
  // — skip the prefix to avoid "London Mayor of London's Office". Generic
  // titles ("Governor", "First Minister", "Minister-President") still get
  // the "{state} {title}'s Office" form.
  const titleIncludesState = props.regionalTitle
    .toLowerCase()
    .includes(props.stateName.toLowerCase());
  const officePageHeading = titleIncludesState
    ? `${props.regionalTitle}'s Office`
    : `${props.stateName} ${props.regionalTitle}'s Office`;

  const bannerSrc = props.bannerSrc;

  return (
    <div className="min-h-screen bg-background">
      <main className="mx-auto max-w-7xl px-6 py-12 space-y-8">
        <header className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg">
          {/* Hero banner — same image as the state/region page, dimmed for legibility */}
          <div className="relative h-[140px] w-full sm:h-[180px]">
            {bannerSrc && (
              <HeroImage
                src={bannerSrc}
                alt={props.stateName}
                fill
                className="object-cover object-center"
                sizes="(max-width: 1280px) 100vw, 1280px"
                priority
              />
            )}
            <div
              className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/55 to-black/30"
              aria-hidden
            />
            <div className="absolute inset-0 flex flex-col justify-between px-6 py-5">
              <Link
                href={regionUrl(props.countryId, props.stateId)}
                className="self-start text-body-sm text-white/80 hover:text-white drop-shadow"
                aria-label={`Back to ${props.stateName}`}
              >
                ← {props.stateName}
              </Link>
              <h1 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-display">
                {officePageHeading}
              </h1>
            </div>
          </div>
          {/* Stat bar — office-holder identity + AP */}
          <div className="flex items-center divide-x divide-card-border border-t border-card-border">
            {props.officeHolderName && (
              <div className="flex items-center gap-3 px-5 py-3">
                <Avatar
                  url={props.officeHolderAvatarUrl}
                  name={props.officeHolderName}
                  size="h-10 w-10"
                  borderKey={props.officeHolderBorderKey}
                  tintColor={props.officeHolderTintColor}
                />
                <div className="flex flex-col min-w-0">
                  <span className="text-body-sm font-medium text-muted">{props.regionalTitle}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-body font-semibold truncate">
                      {props.officeHolderName}
                    </span>
                    {props.officeHolderPartyAbbreviation && (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-body-sm font-semibold text-white"
                        style={{
                          backgroundColor: props.officeHolderPartyColor ?? "#666",
                        }}
                        title={props.officeHolderPartyName ?? undefined}
                      >
                        {props.officeHolderPartyAbbreviation}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}
            {isPremierLabel(props.regionalTitle) && (
              <p className="max-w-md px-5 py-3 text-body-sm text-muted">{PREMIER_ELECTION_NOTE}</p>
            )}
            <div className="flex flex-col px-5 py-3">
              <span className="text-body-sm font-medium text-muted">Office action points</span>
              <span className="text-body-lg font-bold tabular-nums">
                {props.gubernatorialActions}/{GUBERNATORIAL_ACTION_CAP}
              </span>
              {props.viewerIsHolder && (
                <OfficePoolTopUpButton
                  className="mt-1 !items-start"
                  countryCode={props.countryId}
                  body={{ pool: "gubernatorial", stateId: props.stateId }}
                  remaining={props.gubernatorialActions}
                  cap={GUBERNATORIAL_ACTION_CAP}
                  topUp={props.topUp}
                  onUpdate={() => router.refresh()}
                />
              )}
            </div>
            {props.viewerIsAdmin && !props.viewerIsHolder && (
              <div className="flex flex-col px-5 py-3">
                <span className="text-body-sm font-medium text-muted">Mode</span>
                <span className="text-body-lg font-bold text-primary">Admin view</span>
              </div>
            )}
          </div>
          <nav
            className="flex gap-1 overflow-x-auto scrollbar-hide border-t border-card-border px-2"
            aria-label="Office sections"
          >
            {tabs.map((tab) => (
              <button
                key={tab.key}
                onClick={() => setSelectedTab(tab.key)}
                className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors ${
                  active === tab.key
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
                aria-current={active === tab.key ? "page" : undefined}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        </header>

        <AdvisoryStrip
          items={buildGovernorAdvisories({
            viewerCanManage: props.viewerCanManage,
            awaitingAssentCount: props.awaitingAssentBills.length,
            gubernatorialActions: props.gubernatorialActions,
            actionCap: GUBERNATORIAL_ACTION_CAP,
            onOpenLegislation: () => setSelectedTab("legislation"),
            onOpenOrders: () => setSelectedTab("orders"),
          })}
          title="Office signals"
          subtitle="Detected from live office state — optional depending on strategy"
        />

        {props.officeHolderName && (
          <ImpeachmentPanel
            countryId={props.countryId}
            office="governor"
            state={props.stateId}
            targetName={props.officeHolderName}
            isViewerTarget={props.viewerIsHolder}
          />
        )}

        <section>
          {active === "overview" && <OverviewTab {...props} />}
          {active === "devolution" && showDevolution && props.devolution && (
            <DevolutionTab
              countryId={props.countryId}
              stateId={props.stateId}
              stateName={props.stateName}
              currentValue={props.devolution.currentValue}
              currentTrend={props.devolution.currentTrend}
              currentPolicy={props.devolution.currentPolicy}
              westminsterPolicy={props.devolution.westminsterPolicy}
              policyChangedAtTurn={props.devolution.policyChangedAtTurn}
              currentTurn={props.currentTurn}
              gubernatorialActions={props.gubernatorialActions}
              viewerCanManage={props.viewerCanManage}
              viewerIsAdmin={props.viewerIsAdmin}
              driverPreview={props.devolution.driverPreview}
              firstMinisterPartyName={props.officeHolderPartyName}
              highDesireElectionBonus={props.devolution.highDesireElectionBonus}
              referendum={props.devolution.referendum}
            />
          )}
          {active === "legislation" && (
            <LegislationTab
              legislationVersion={props.legislationVersion}
              countryId={props.countryId}
              stateId={props.stateId}
              awaitingAssentBills={props.awaitingAssentBills}
              viewerCanManage={props.viewerCanManage}
              legislationActivity={props.legislationActivity}
              eligibleNpps={props.eligibleNpps}
              legislationTypes={props.legislationTypes}
            />
          )}
          {active === "orders" && (
            <OrdersTab
              countryId={props.countryId}
              stateId={props.stateId}
              activeOrders={props.activeOrders}
              orderHistory={props.orderHistory}
              legislationTypes={props.legislationTypes}
              gubernatorialActions={props.gubernatorialActions}
              viewerCanManage={props.viewerCanManage}
              viewerIsAdmin={props.viewerIsAdmin}
              currentTurn={props.currentTurn}
            />
          )}
          {active === "address" && (
            <AddressTab
              countryId={props.countryId}
              stateId={props.stateId}
              mostRecentAddress={props.mostRecentAddress}
              addressAvailableAtTurn={props.addressAvailableAtTurn}
              currentTurn={props.currentTurn}
              viewerIsHolder={props.viewerIsHolder}
              viewerIsAdmin={props.viewerIsAdmin}
              gubernatorialActions={props.gubernatorialActions}
            />
          )}
          {active === "endorsements" && (
            <EndorsementsTab
              countryId={props.countryId}
              stateId={props.stateId}
              activeEndorsements={props.activeEndorsements}
              availableRaces={props.availableRaces}
              viewerIsHolder={props.viewerIsHolder}
            />
          )}
          {active !== "overview" &&
            active !== "devolution" &&
            active !== "legislation" &&
            active !== "orders" &&
            active !== "address" &&
            active !== "endorsements" && (
              <div className="rounded-xl border border-card-border bg-card p-12 text-center text-muted">
                {tabs.find((t) => t.key === active)?.label} — coming in a later phase.
              </div>
            )}
        </section>
      </main>
    </div>
  );
}
