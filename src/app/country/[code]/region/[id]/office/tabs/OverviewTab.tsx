import { LieutenantGovernorPanel } from "./LieutenantGovernorPanel";
import { regionUrl } from "@/lib/urls";
import Link from "next/link";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { type CountryId } from "@/lib/constants/countriesCore";
import {
  EXEC_ORDER_SLOT_CAP,
  GUBERNATORIAL_ACTION_CAP,
  GUBERNATORIAL_ACTION_REGEN_INTERVAL,
} from "@/lib/constants/governorOffice";
import type { LegislationActivity } from "./LegislationTab";
import type { ActiveOrder } from "./OrdersTab";
import type { MostRecentAddressSummary } from "./AddressTab";
import type { ActiveEndorsement } from "./EndorsementsTab";

interface Props {
  countryId: CountryId;
  stateId: string;
  stateName: string;
  regionalTitle: string;
  lieutenantGovernor?: { name: string | null; canAppoint: boolean };
  /** Plural for the regional executive's orders, resolved on the server. */
  ordersLabel: string;
  officeHolderName: string | null;
  gubernatorialActions: number;
  viewerIsAdmin: boolean;
  viewerIsHolder: boolean;
  legislationActivity: LegislationActivity;
  activeOrders: ActiveOrder[];
  currentTurn: number;
  mostRecentAddress: MostRecentAddressSummary | null;
  addressAvailableAtTurn: number;
  activeEndorsements: ActiveEndorsement[];
}

export function OverviewTab(props: Props) {
  if (!props.officeHolderName) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-8">
        <h2 className="text-heading font-semibold mb-2">Office vacant</h2>
        <p className="text-body text-muted">
          No {props.regionalTitle.toLowerCase()} is currently in office for {props.stateName}.
        </p>
      </div>
    );
  }

  const onCooldown = props.currentTurn < props.addressAvailableAtTurn;
  const turnsUntil = Math.max(0, props.addressAvailableAtTurn - props.currentTurn);
  const apPct = Math.max(
    0,
    Math.min(100, (props.gubernatorialActions / GUBERNATORIAL_ACTION_CAP) * 100)
  );
  const orderPct = Math.max(
    0,
    Math.min(100, (props.activeOrders.length / EXEC_ORDER_SLOT_CAP) * 100)
  );

  return (
    <div className="space-y-4">
      {/* Readiness instrument strip */}
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border sm:grid-cols-3">
        <div className="bg-card px-4 py-3.5">
          <div className="text-body-sm font-medium text-muted">Office action points</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-heading font-bold tabular-nums text-foreground">
              {props.gubernatorialActions}
            </span>
            <span className="font-mono text-body-sm text-muted">/ {GUBERNATORIAL_ACTION_CAP}</span>
          </div>
          <div className="mt-2 h-1.5 rounded-full bg-track">
            <div className="h-1.5 rounded-full bg-primary" style={{ width: `${apPct}%` }} />
          </div>
          <div className="mt-1.5 text-body-sm text-muted">
            +1 every {GUBERNATORIAL_ACTION_REGEN_INTERVAL} turns
          </div>
        </div>

        <div className="bg-card px-4 py-3.5">
          <div className="text-body-sm font-medium text-muted">{props.ordersLabel}</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-heading font-bold tabular-nums text-foreground">
              {props.activeOrders.length}
            </span>
            <span className="font-mono text-body-sm text-muted">
              / {EXEC_ORDER_SLOT_CAP} active
            </span>
          </div>
          <div className="mt-2 h-1.5 rounded-full bg-track">
            <div className="h-1.5 rounded-full bg-gold" style={{ width: `${orderPct}%` }} />
          </div>
          <div className="mt-1.5 text-body-sm text-muted">
            {Math.max(0, EXEC_ORDER_SLOT_CAP - props.activeOrders.length)} open{" "}
            {EXEC_ORDER_SLOT_CAP - props.activeOrders.length === 1 ? "slot" : "slots"}
          </div>
        </div>

        <div className="bg-card px-4 py-3.5">
          <div className="text-body-sm font-medium text-muted">State of the state</div>
          <div className="mt-1.5 flex items-center gap-2">
            <span
              className={`rounded-full px-2.5 py-0.5 text-body-sm font-semibold uppercase tracking-wider ${
                onCooldown ? "bg-card-muted text-muted" : "bg-success/15 text-success"
              }`}
            >
              {onCooldown ? `Cooldown ${turnsUntil}t` : "Available"}
            </span>
          </div>
          <div className="mt-2 text-body-sm text-muted">
            {props.mostRecentAddress
              ? `Last: ${props.mostRecentAddress.deliveredByName} · T${props.mostRecentAddress.deliveredAtTurn}`
              : "No address delivered yet."}
          </div>
        </div>
      </div>

      {/* Two-column executive desk */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.2fr_0.8fr]">
        <div className="space-y-4">
          <Card title="Legislation">
            <LegislationSummary
              activity={props.legislationActivity}
              countryId={props.countryId}
              stateId={props.stateId}
            />
          </Card>
          <Card title={props.ordersLabel}>
            <ExecutiveOrdersSummary
              activeOrders={props.activeOrders}
              currentTurn={props.currentTurn}
            />
          </Card>
        </div>

        <div className="space-y-4">
          {props.lieutenantGovernor && (
            <LieutenantGovernorPanel
              countryId={props.countryId}
              stateId={props.stateId}
              initialName={props.lieutenantGovernor.name}
              canAppoint={props.lieutenantGovernor.canAppoint}
            />
          )}
          <Card title="Endorsements">
            <EndorsementsSummary
              activeEndorsements={props.activeEndorsements}
              countryId={props.countryId}
            />
          </Card>
          {props.viewerIsAdmin && !props.viewerIsHolder && (
            <Card title="Admin notice">
              <div className="text-body-sm text-muted">
                You are viewing this office page as an admin. Actions remain restricted to the
                office-holder.
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function LegislationSummary({
  activity,
  countryId,
  stateId,
}: {
  activity: LegislationActivity;
  countryId: CountryId;
  stateId: string;
}) {
  if (!activity) {
    return <div className="text-body text-muted">No bill in flight.</div>;
  }
  const status = describeActivity(activity);
  const billHref =
    activity.kind === "in_flight"
      ? `${regionUrl(countryId.toLowerCase(), stateId.toLowerCase())}/legislature/bills/${activity.billId}`
      : null;
  return (
    <div className="space-y-1.5">
      {billHref ? (
        <Link
          href={billHref}
          className="block text-body font-medium truncate hover:underline"
          title={activity.title}
        >
          {activity.title}
        </Link>
      ) : (
        <div className="text-body font-medium truncate" title={activity.title}>
          {activity.title}
        </div>
      )}
      <div className="flex items-center gap-2">
        <span
          className={`rounded-full px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider ${status.pillClass}`}
        >
          {status.label}
        </span>
        {status.tally && (
          <span className="text-body-sm tabular-nums text-muted">{status.tally}</span>
        )}
      </div>
    </div>
  );
}

function describeActivity(activity: NonNullable<LegislationActivity>): {
  label: string;
  pillClass: string;
  tally?: string;
} {
  if (activity.kind === "pending") {
    return {
      label: "Queued",
      pillClass: "bg-card-border/40 text-muted",
    };
  }
  if (activity.status === "active") {
    return {
      label: "Voting",
      pillClass: "bg-info/20 text-info",
      tally: `${activity.votesFor}-${activity.votesAgainst}`,
    };
  }
  if (activity.status === "passed") {
    return {
      label: "Awaiting assent",
      pillClass: "bg-warning/20 text-warning",
    };
  }
  return {
    label: "Override voting",
    pillClass: "bg-error/20 text-error",
    tally: `${activity.overrideVotesFor}-${activity.overrideVotesAgainst}`,
  };
}

function ExecutiveOrdersSummary({
  activeOrders,
  currentTurn,
}: {
  activeOrders: ActiveOrder[];
  currentTurn: number;
}) {
  return (
    <div className="space-y-1.5">
      <div className="text-body font-medium tabular-nums">
        {activeOrders.length} / {EXEC_ORDER_SLOT_CAP} active
      </div>
      {activeOrders.length === 0 ? (
        <div className="text-body-sm text-muted">No active orders.</div>
      ) : (
        <ul className="space-y-1 text-body-sm">
          {activeOrders.map((o) => (
            <li key={o._id} className="truncate" title={o.legislationTypeName}>
              <span className="text-foreground">{o.legislationTypeName}</span>
              <span className="text-muted">
                {" "}
                · expires in {Math.max(0, o.expiresAtTurn - currentTurn)}t
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EndorsementsSummary({
  activeEndorsements,
  countryId,
}: {
  activeEndorsements: ActiveEndorsement[];
  countryId: CountryId;
}) {
  return (
    <div className="space-y-2">
      <div className="text-body font-medium tabular-nums">{activeEndorsements.length} active</div>
      {activeEndorsements.length === 0 ? (
        <div className="text-body-sm text-muted">No active endorsements.</div>
      ) : (
        <ul className="space-y-2 text-body-sm">
          {activeEndorsements.slice(0, 3).map((e) => (
            <li
              key={e._id}
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
              title={`${e.candidateName} · ${e.electionTitle}`}
            >
              <span className="font-semibold text-foreground">{e.candidateName}</span>
              {e.partyName && e.partyColor && (
                <PartyChip
                  partyName={e.partyName}
                  partyColor={e.partyColor}
                  partyId={e.partyId}
                  logoUrl={e.partyLogoUrl}
                  countryId={countryId}
                />
              )}
              <span className="text-muted">{e.electionTitle}</span>
            </li>
          ))}
          {activeEndorsements.length > 3 && (
            <li className="text-muted/80">+{activeEndorsements.length - 3} more</li>
          )}
        </ul>
      )}
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-card-border bg-card p-5 shadow-card">
      <h3 className="mb-2.5 text-body-sm font-semibold uppercase tracking-wider text-muted">
        {title}
      </h3>
      {children}
    </div>
  );
}
