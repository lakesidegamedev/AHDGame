import { governmentSystemLabel, type PeaceTerm } from "@/lib/military/peaceTerm";
import { NavalAirPanel } from "./NavalAirPanel";
import type { NavalAirPanel as NavalAirPanelData } from "./conflictRecordView";
import type { ReactNode } from "react";
import { FrontLineMap } from "../combat/components/FrontLineMap";
import { controlSplitDisplay } from "../controlDisplay";
import type { ConflictTier } from "@/lib/military/conflictVisibility";
import type { ForceRow, RecordBattleRow, SideForce } from "./conflictRecordView";
import { ConflictActions } from "./ConflictActions";
import { WorldResponsePanel } from "./WorldResponsePanel";
import type { WarResponseView } from "@/lib/military/queries/warResponse";
import { TheaterFrontsPanel, type FrontPlanView } from "./TheaterFrontsPanel";
import { DictateTermsPanel, type DictateTermsView } from "./DictateTermsPanel";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import type { ConflictStatus } from "@/lib/db/types/conflict";
import { CommandChainPanel, CommandLockedPanel, HowThisFrontMoves } from "./CommandChainPanel";
import { PostedGeneralsPanel, type PostedGeneralRow } from "./PostedGeneralsPanel";
import { EmployCommandPanel, type EmployableGeneral } from "./EmployCommandPanel";
import { MomentumPanel, type MomentumView } from "./MomentumPanel";
import { BelligerentsPanel, type BelligerentsView } from "./BelligerentsPanel";
import { ForcePanel } from "./ForcePanel";
import { OrderOfBattlePanel } from "./OrderOfBattlePanel";
import { WarLog } from "./WarLog";
import { NextTickStrip, type PendingChip } from "./NextTickStrip";
import { MIL_COLOR, MIL_FONT } from "../military/theme";
import type { CommandChainView } from "@/lib/military/commandChain";
import type { ConflictAssignment } from "@/lib/military/assignments";

const mono = MIL_FONT.mono;
const headingFont = MIL_FONT.heading;

export interface ConflictRecordView {
  conflictId: number;
  name: string;
  type: string;
  hostCountry: string;
  region: string;
  years: string;
  /** The calendar year the war opened, for the log's first row. */
  startYear: number;
  currentTurn: number;
  status: string;
  statusLabel: string;
  /**
   * For a resolved war still under fog: the turn its full record opens to everyone.
   * Absent on a live war and once the record has opened.
   */
  archiveOpensTurn?: number;
  /** What the war was declared for; absent on conflicts predating declarations. */
  warGoal?: string;
  sideALabel: string;
  sideBLabel: string;
  sideACountries: string[];
  sideBCountries: string[];
  /** Faction entity on a proxy-war side (orients the front; not a belligerent). */
  sideAFaction?: string;
  sideBFaction?: string;
  /**
   * Belligerents present under a mutual-defence treaty rather than their own
   * declaration, already humanised by the page. Optional so a conflict with none (and
   * every existing test fixture) renders unchanged.
   */
  treatyNotes?: { country: string; organization: string; defending: string }[];
  /** Side B's share of the host, 0–100, and where it opened. */
  control: number;
  controlStart: number;
  partisanResistancePct?: number;
  signedFrontSummary?: string;
  activeResistanceLevel?: number;
  occupierPosture?: string;
  theaterFronts?: Array<{
    id: string;
    name: string;
    regionIds: string[];
    weight: number;
    control: number;
  }>;
  /** Every entity the war is fought over, anchor first — the conflict zone.
   *  Absent means "just the anchor", as it does on the document. */
  hostEntities?: string[];
  /** The zone's drawable regions — geometry only, never ownership. */
  hostRegionCodes: string[];
  /**
   * Whether anything can actually be drawn for this zone. False drops the
   * map column and lets the rail flow as a board; absent means "assume yes".
   */
  hasMap?: boolean;
  /** Whether the host itself fights on either side. */
  hostIsBelligerent: boolean;

  /** The one-sentence verdict over the front, and the sentence under it. */
  verdict: string;
  verdictDetail: string;
  /** How the war opened, stated under the control track. */
  opening: string;

  /** Headline totals, counted over the WHOLE history rather than the shown rows. */
  casualties: number;
  engagements: number;
  unopposedAdvances: number;
  lastEventLabel: string;
  lastEventValue: string;

  /** What resolves on the next tick. */
  pending: PendingChip[];
  momentum: MomentumView;
  /** Who is at this war and what put them there — see `belligerentRoll`.
   *  Optional so records saved before this shipped still render. */
  belligerents?: BelligerentsView;

  /**
   * Settlements already agreed in this war, oldest first. Public: the war's
   * history should say why a country walked away, not merely that it did.
   */
  settlements?: Array<{
    id: string;
    leaver: string;
    other: string;
    term: PeaceTerm;
    /**
     * The party a one-party conversion installed, when the term named one.
     * Resolved server-side because the term stores an id, not a name.
     */
    rulingPartyName?: string | null;
    justification: string | null;
    turn: number;
  }>;

  battles: RecordBattleRow[];
  /** How much of this conflict the viewer may see. */
  tier: ConflictTier;
  /** Whether the viewer may declare/withdraw here (canActAtTheater semantics). */
  canAct: boolean;
  viewerCountry: string | null;
  /** The viewer's side, or null when their nation is not a belligerent. */
  ownSide: "A" | "B" | null;
  /**
   * Where the viewer stands in this war and who does what they cannot. Null for a
   * viewer with no character — there is no seat to describe, and a logged-out
   * reader of the public record does not need to be told they hold none.
   */
  chain: CommandChainView | null;
  /**
   * The dictate panel's props, or null. Non-null only for the negotiator of the
   * country that won this war outright, so the winning side's allies and the losing
   * side never see it.
   */
  dictate: DictateTermsView | null;
  /** What countries outside the war have done, and what the viewer may do. */
  worldResponse?: WarResponseView;
  /** Everything ConflictActions needs; null when the viewer may not act here. */
  actions: {
    theaterId: string;
    countryCode: string;
    positionId: string;
    targets: string[];
    pendingTarget: string | null;
    /** The front plan and who can be ordered to it. */
    frontPlan: FrontPlanView;
  } | null;
  /**
   * The viewer nation's generals standing at this front, most senior posting
   * first. Null outside `command` tier: who is standing where is not public, which
   * is the same rule `ownForces` follows.
   */
  postedHere: PostedGeneralRow[] | null;
  /** The Commanding General's own generals + postings; null for every other seat. */
  employ: {
    countryCode: string;
    theaterId: string;
    generals: EmployableGeneral[];
    ownAssignments: ConflictAssignment[];
  } | null;
  /** Who declares here, in one sentence — public, and the citizen panel's payload. */
  whoDeclares: string;
  /**
   * The viewer's nation, once its units have fought here — a full belligerent.
   * Null when they hold no nation in this war, or it has not yet been engaged.
   */
  committedCountry: string | null;
  /** The viewer's nation's dead at this front, when it is a committed belligerent. */
  committedDead: number;

  /** Both sides' live force, at whatever resolution the tier allows. */
  forceA: SideForce;
  forceB: SideForce;
  /** `command` only — the viewer's live forces at this front. */
  ownForces?: ForceRow[];
  /** `command` only — a coarse read of the opposing force. */
  enemyBand?: string;
  navalAir?: NavalAirPanelData;
  /**
   * The viewer nation's unfunded upkeep share (0..1). Readiness recovery is projected
   * against the baseline this suppresses, so a force its nation cannot pay for is not
   * promised a climb the turn processor will never deliver. Absent = fully funded.
   */
  arrearsRatio?: number;
  readinessTier?: string | null;
  /** The viewer nation's unmet materiel reserve share, which suppresses readiness too. */
  arsenalSuppression?: number;
  /** Points the viewer nation's armed-forces law moves the baseline. */
  readinessLawShift?: number;
}

const STATUS_COLOR: Record<string, string> = {
  active: "#eab308",
  escalating: "#ff5a3c",
  winding_down: "#86d978",
  // Amber, like `active`: a war awaiting terms is not over and something is still
  // owed. Without an entry it fell back to the resolved grey and read as finished.
  terms_pending: "#eab308",
  resolved: "#8a8a9a",
};

function StatTile({ label, value, tone }: { label: string; value: string; tone?: "amber" }) {
  return (
    <div
      style={{
        border: `1px solid ${MIL_COLOR.border}`,
        background: MIL_COLOR.panel,
        borderRadius: 10,
        padding: "9px 14px",
      }}
    >
      <div
        style={{ font: `600 8.5px ${mono}`, letterSpacing: ".14em", color: MIL_COLOR.textFaint }}
      >
        {label}
      </div>
      <div
        style={{
          font: `600 15px ${mono}`,
          color: tone === "amber" ? MIL_COLOR.amber : MIL_COLOR.text,
          marginTop: 3,
        }}
      >
        {value}
      </div>
    </div>
  );
}

/** The headline split: a two-tone track with the front's marker sitting on it. */
function ControlTrack({ pctA }: { pctA: number }) {
  return (
    <div
      style={{
        position: "relative",
        height: 24,
        borderRadius: 6,
        overflow: "hidden",
        border: `1px solid ${MIL_COLOR.border}`,
        display: "flex",
      }}
    >
      <div style={{ width: `${pctA}%`, background: MIL_COLOR.blue, opacity: 0.85 }} />
      <div style={{ flex: 1, background: MIL_COLOR.red, opacity: 0.85 }} />
      <div
        className="cw-fl-mark"
        style={{
          position: "absolute",
          top: -4,
          bottom: -4,
          left: `${pctA}%`,
          width: 3,
          marginLeft: -1.5,
          background: MIL_COLOR.textStrong,
          boxShadow: "0 0 14px 3px rgba(220,38,38,.6)",
        }}
      />
    </div>
  );
}

function Panel({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        border: `1px solid ${MIL_COLOR.border}`,
        borderRadius: 12,
        background: MIL_COLOR.panel,
        padding: "14px 16px",
      }}
    >
      {children}
    </div>
  );
}

/**
 * One conflict's record: a single situation console rather than a stack of facts.
 *
 * Territory, cumulative casualties and battle outcomes are PUBLIC in every tier.
 * `command` (a posted general, the defense holder or the head of government of a
 * belligerent) additionally sees its own order of battle and a coarse read of the
 * enemy; `archive` (anyone, once a resolved war's fog window has lapsed, see
 * `CONFLICT_ARCHIVE_DELAY_TURNS`) sees both sides' per-engagement rosters. The fog
 * is applied SERVER-SIDE in conflictRecordView — this component
 * only renders what it was given, so nothing here is a client-side secret.
 */
/**
 * One line describing what a settlement took.
 *
 * Player-facing copy, so no em or en dashes and no anchor units: an indemnity is
 * quoted in the payer's own currency and is printed as a plain figure beside the
 * country that paid it, never converted to a unit players do not use.
 */
function settlementTermText(term: PeaceTerm, rulingPartyName?: string | null): string {
  if (term.kind === "white_peace") {
    return "A white peace. Neither side prevailed and nothing changed hands.";
  }
  if (term.kind === "indemnity") {
    return term.amount > 0
      ? `${term.payer} paid an indemnity of ${term.amount.toLocaleString("en-US")}.`
      : "A white peace. No money changed hands.";
  }
  if (term.kind === "regime_change") {
    // A one-party conversion is the one shape where "fresh elections" describes
    // something milder than what happened, and where the party that took power
    // is the substance of the settlement rather than a detail.
    if (term.targetSystem === "onePartyState") {
      return rulingPartyName
        ? `The government fell and the country was reconstituted as a one-party state under the ${rulingPartyName}, with every other party banned.`
        : "The government fell and the country was reconstituted as a one-party state, with every party but the strongest banned.";
    }
    return `The government fell and fresh elections were called under a ${governmentSystemLabel(term.targetSystem)}.`;
  }
  if (term.kind === "demilitarisation") {
    return `New defence procurement was frozen for ${term.turns} turns.`;
  }
  if (term.kind === "region_cession") {
    return `${term.cedingCountry} ceded ${term.regionName} to ${term.receivingCountry}.`;
  }
  return "Germany was reunified on East German terms, as one state under a single government.";
}

export function ConflictRecord({ conflict: c }: { conflict: ConflictRecordView }) {
  const statusColor = STATUS_COLOR[c.status] ?? "#8a8a9a";
  const pctB = Math.max(0, Math.min(100, c.control));
  const pctA = 100 - pctB;
  const controlDisplay = controlSplitDisplay(c.control);
  const publicOnly = c.tier === "public";
  // "Nothing opposes you here" is a claim about a LIVE front seen from a side. A
  // concluded war has returned every unit to reserve, so both sides read as zero,
  // which would otherwise invite the reader to take ground in a finished war. A war
  // awaiting terms stands its rosters down exactly as a resolved one does, so it has
  // to be excluded here too.
  const unopposed =
    !isConflictConcluded(c.status as ConflictStatus) &&
    c.ownSide !== null &&
    (c.ownSide === "A" ? c.forceB : c.forceA).divisions === 0;

  return (
    <div
      style={{
        padding: "26px clamp(14px, 3vw, 34px) 34px",
        fontFamily: MIL_FONT.sans,
        color: MIL_COLOR.text,
        background: "radial-gradient(120% 80% at 50% 0%,#16131a,#0b0b11 60%)",
      }}
    >
      <div
        style={{
          maxWidth: 1340,
          margin: "0 auto",
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        {/* ── identity ────────────────────────────────────────────────── */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: 20,
            flexWrap: "wrap",
          }}
        >
          <div>
            <div
              style={{
                font: `600 9px ${mono}`,
                letterSpacing: ".16em",
                color: MIL_COLOR.textFaint,
                textTransform: "uppercase",
              }}
            >
              Conflict record · #{c.conflictId} · {c.region}
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 12,
                flexWrap: "wrap",
                marginTop: 6,
              }}
            >
              <h1
                className="cw-front-title"
                style={{
                  fontFamily: headingFont,
                  fontWeight: 600,
                  color: MIL_COLOR.textStrong,
                  margin: 0,
                  letterSpacing: "-.01em",
                }}
              >
                {c.name}
              </h1>
              <span
                style={{
                  font: `600 8.5px ${mono}`,
                  letterSpacing: ".08em",
                  padding: "3px 9px",
                  borderRadius: 6,
                  border: `1px solid ${statusColor}55`,
                  background: `${statusColor}1a`,
                  color: statusColor,
                  textTransform: "uppercase",
                }}
              >
                {c.statusLabel}
              </span>
            </div>
            <div style={{ font: `500 11px ${mono}`, color: "#7a7a8c", marginTop: 7 }}>
              {c.type} · hosted in {c.hostCountry} · {c.years} · turn {c.currentTurn}
              {c.warGoal ? ` · declared for ${c.warGoal}` : ""}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <StatTile label="CASUALTIES" value={c.casualties.toLocaleString("en-US")} />
            <StatTile label="ENGAGEMENTS" value={String(c.engagements)} />
            <StatTile label={c.lastEventLabel} value={c.lastEventValue} tone="amber" />
          </div>
        </div>

        <NextTickStrip nextTurn={c.currentTurn + 1} chips={c.pending} />

        {/* Deploying to a friendly front is a commitment rather than a gesture,
            and nothing said so where the decision is actually made.

            Only for a reader who holds a nation. A logged-out visitor cannot post
            units anywhere, so the banner was spending the widest strip above the
            fold on a rule that could never apply to them. It also absorbs the
            allies-defend-automatically line that used to be restated in the page
            footer. One rule, one place. */}
        {c.viewerCountry && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              border: "1px solid rgba(207,138,75,.35)",
              borderRadius: 12,
              background: "rgba(207,138,75,.06)",
              padding: "9px 14px",
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                font: `600 9px ${mono}`,
                letterSpacing: ".14em",
                color: MIL_COLOR.amber,
                flexShrink: 0,
              }}
            >
              {c.committedCountry ? `${c.committedCountry} IS COMMITTED` : "COMMITMENT"}
            </span>
            <span
              className="cw-front-rule"
              style={{
                width: 1,
                alignSelf: "stretch",
                background: "rgba(207,138,75,.25)",
                flexShrink: 0,
              }}
            />
            <span
              style={{
                font: `500 11px ${mono}`,
                color: "#c8c8d4",
                lineHeight: 1.6,
                flex: 1,
                minWidth: 240,
              }}
            >
              {c.committedCountry ? (
                <>
                  {c.committedCountry} is a full belligerent: this war ends by victory, capitulation
                  or a separate peace, not by walking away.
                  {c.committedDead > 0
                    ? ` ${c.committedDead.toLocaleString("en-US")} of your men have died here.`
                    : " None of yours has died here yet."}
                </>
              ) : (
                <>
                  Posting units here commits your country the first time it fights, and allies
                  posted to this front defend it automatically.
                </>
              )}
            </span>
          </div>
        )}

        {c.settlements && c.settlements.length > 0 && (
          <Panel>
            <div
              style={{
                font: `600 9px ${mono}`,
                letterSpacing: ".16em",
                color: MIL_COLOR.textFaint,
                marginBottom: 8,
              }}
            >
              SEPARATE PEACE
            </div>
            {c.settlements.map((s) => (
              <div
                key={s.id}
                style={{
                  marginTop: 8,
                  padding: 10,
                  border: "1px solid #23202b",
                  borderRadius: 8,
                  background: "#141119",
                }}
              >
                <div style={{ font: `500 12px ${mono}`, color: "#c9c9d6" }}>
                  {s.leaver} left the war on turn {s.turn}, settling with {s.other}:{" "}
                  {settlementTermText(s.term, s.rulingPartyName)}
                </div>
                {s.justification && (
                  <div
                    style={{
                      marginTop: 6,
                      paddingLeft: 8,
                      borderLeft: "2px solid #2c2836",
                      font: `italic 400 12px ${headingFont}`,
                      color: "#9a9aab",
                    }}
                  >
                    {s.justification}
                  </div>
                )}
              </div>
            ))}
          </Panel>
        )}

        {/* ── the verdict ─────────────────────────────────────────────── */}
        <div
          className="cw-front-verdict"
          style={{
            border: `1px solid ${MIL_COLOR.border}`,
            borderRadius: 14,
            background:
              "linear-gradient(90deg,rgba(59,130,246,.06),rgba(20,20,28,.4) 40%,rgba(220,38,38,.09))",
            padding: "16px 20px",
          }}
        >
          <div>
            <div
              style={{
                font: `600 9px ${mono}`,
                letterSpacing: ".16em",
                color: MIL_COLOR.textFaint,
              }}
            >
              STATE OF THE FRONT
            </div>
            <div
              style={{
                fontFamily: headingFont,
                fontSize: 20,
                fontWeight: 600,
                color: MIL_COLOR.textStrong,
                lineHeight: 1.24,
                marginTop: 7,
                textWrap: "pretty",
              }}
            >
              {c.verdict}
            </div>
            <div
              style={{
                font: `500 11.5px ${mono}`,
                color: MIL_COLOR.textMuted,
                marginTop: 7,
                lineHeight: 1.55,
              }}
            >
              {c.verdictDetail}
            </div>
          </div>
          <div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-end",
                gap: 16,
              }}
            >
              <div>
                <div
                  style={{ font: `600 9.5px ${mono}`, letterSpacing: ".12em", color: "#9cc0f5" }}
                >
                  {c.sideALabel}
                </div>
                <div style={{ display: "flex", alignItems: "baseline", gap: 4, marginTop: 2 }}>
                  <span style={{ font: `600 34px ${mono}`, color: MIL_COLOR.blue, lineHeight: 1 }}>
                    {controlDisplay.sideA}
                  </span>
                  <span style={{ font: `600 13px ${mono}`, color: MIL_COLOR.blue }}>%</span>
                </div>
                <div
                  style={{ font: `500 9.5px ${mono}`, color: MIL_COLOR.textFaint, marginTop: 3 }}
                >
                  {c.sideACountries.length > 0
                    ? c.sideACountries.join(" · ")
                    : "No state belligerents"}
                </div>
              </div>
              <div
                style={{
                  font: `600 10px ${mono}`,
                  color: MIL_COLOR.textFaint,
                  paddingBottom: 10,
                  whiteSpace: "nowrap",
                }}
              >
                of {c.hostCountry}
              </div>
              <div style={{ textAlign: "right" }}>
                <div
                  style={{ font: `600 9.5px ${mono}`, letterSpacing: ".12em", color: "#f0a0a0" }}
                >
                  {c.sideBLabel}
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    gap: 4,
                    marginTop: 2,
                    justifyContent: "flex-end",
                  }}
                >
                  <span style={{ font: `600 34px ${mono}`, color: MIL_COLOR.red, lineHeight: 1 }}>
                    {controlDisplay.sideB}
                  </span>
                  <span style={{ font: `600 13px ${mono}`, color: MIL_COLOR.red }}>%</span>
                </div>
                <div
                  style={{ font: `500 9.5px ${mono}`, color: MIL_COLOR.textFaint, marginTop: 3 }}
                >
                  {c.sideBCountries.length > 0
                    ? c.sideBCountries.join(" · ")
                    : "No state belligerents"}
                </div>
              </div>
            </div>
            {/* No treaty prose here. It restated, one sentence per ally, exactly
                what the BELLIGERENTS roll's entry column already carries as
                "Warsaw Pact → DD". Same fact, three lines further from the
                roster it describes. */}
            <div style={{ marginTop: 12 }}>
              <ControlTrack pctA={pctA} />
            </div>
            <div
              className="cw-front-track-ends"
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 10,
                font: `500 9.5px ${mono}`,
                color: MIL_COLOR.textFaint,
                marginTop: 7,
              }}
            >
              <span className="cw-front-track-end">{c.sideALabel.toUpperCase()}</span>
              <span style={{ color: "#8a8a9c", textAlign: "center" }}>{c.opening}</span>
              <span className="cw-front-track-end">{c.sideBLabel.toUpperCase()}</span>
            </div>
            {(c.partisanResistancePct ?? 0) >= 0.1 && (
              <p className="mt-2 text-body-sm text-muted">
                Partisan resistance reduces the occupier’s advances by{" "}
                {c.partisanResistancePct?.toFixed(1)}%.
              </p>
            )}
            {c.signedFrontSummary && (
              <p className="mt-1 text-body-sm text-muted">
                Front line (signed -100% to +100%): {c.signedFrontSummary}
                {c.activeResistanceLevel != null
                  ? ` | Resistance: ${c.activeResistanceLevel.toFixed(1)}%`
                  : ""}
                {c.occupierPosture ? ` | Posture: ${c.occupierPosture.replace("_", " ")}` : ""}
              </p>
            )}
            {c.theaterFronts && c.theaterFronts.length > 0 && (
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {c.theaterFronts.map((f) => (
                  <div
                    key={f.id}
                    className="rounded border border-card-border bg-card px-2.5 py-1.5 text-body-sm"
                  >
                    <span className="font-semibold text-foreground">{f.name}</span>{" "}
                    <span className="text-muted">
                      ({f.regionIds.join(", ")}) · {f.control.toFixed(1)}%
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ── the front, and the seat looking at it ─────────────────────

            The map column is dropped entirely when the zone has no drawable
            geometry (`hasMap`, decided on the server). It used to hold a 620px box
            containing the sentence "No mapped territory for DD" while every panel
            worth reading queued down a 452px rail beside it. Without the map the
            rail stops being a rail and flows as a multi-column board. */}
        <div className={c.hasMap === false ? "cw-front-body cw-front-nomap" : "cw-front-body"}>
          {c.hasMap !== false && (
            <div className="cw-front-map">
              <FrontLineMap
                hostCountry={c.hostCountry}
                hostEntities={c.hostEntities}
                hostRegionCodes={c.hostRegionCodes}
                control={c.control}
                sideACountries={c.sideACountries}
                sideBCountries={c.sideBCountries}
                sideAFaction={c.sideAFaction}
                sideBFaction={c.sideBFaction}
                sideALabel={c.sideALabel}
                sideBLabel={c.sideBLabel}
              />
            </div>
          )}

          {/* Order: what this seat can DO, then what it can see, then the war at
              large. The command surface used to sit fourth behind three reference
              panels, so the one control on the page opened below the fold. */}
          <div className="cw-front-rail">
            {c.chain && <CommandChainPanel chain={c.chain} viewerCountry={c.viewerCountry} />}

            {/* Above the command surface, not below it: a war awaiting terms takes
                no more orders, so the one decision still open should be the first
                thing its holder sees. */}
            {c.dictate && <DictateTermsPanel view={c.dictate} />}

            {/* The command surface — only for a viewer canActAtTheater would admit,
                and never on a resolved war. The routes enforce it again
                server-side; where it is absent, the reason takes its place. */}
            {c.canAct && c.actions ? (
              <>
                <ConflictActions {...c.actions} />
                <TheaterFrontsPanel
                  theaterId={c.actions.theaterId}
                  countryCode={c.actions.countryCode}
                  positionId={c.actions.positionId}
                  plan={c.actions.frontPlan}
                />
              </>
            ) : (
              c.chain?.locked && <CommandLockedPanel note={c.chain.locked} />
            )}

            {/* Above the CG's own lever, because it is the state that lever acts on
                — and it is the answer the chain panel's "Who is posted here" link
                now scrolls to. */}
            {c.postedHere && <PostedGeneralsPanel generals={c.postedHere} />}

            {c.employ && <EmployCommandPanel {...c.employ} />}

            {c.ownForces && (
              <OrderOfBattlePanel
                view={{
                  title:
                    c.chain?.role === "theaterCommander"
                      ? "YOUR ORDER OF BATTLE"
                      : c.chain?.role === "postedGeneral"
                        ? "YOUR DIVISIONS AT THIS FRONT"
                        : c.chain?.role === "commandingGeneral"
                          ? "YOUR COMMAND AT THIS FRONT"
                          : "YOUR ORDER OF BATTLE",
                  forces: c.ownForces,
                  enemyBand: c.enemyBand ?? null,
                  enemyCountries: c.ownSide === "A" ? c.sideBCountries : c.sideACountries,
                  unopposed,
                  arrearsRatio: c.arrearsRatio,
                  readinessTier: c.readinessTier,
                  arsenalSuppression: c.arsenalSuppression,
                  readinessLawShift: c.readinessLawShift,
                }}
              />
            )}

            {/* Air and sea sits directly above the ground force panel on purpose: it is
                the thing that decided part of the battle before the armies met, and
                reading it after the ground picture makes it look like a footnote. */}
            {c.navalAir && <NavalAirPanel data={c.navalAir} />}

            <BelligerentsPanel view={c.belligerents} />

            <ForcePanel
              view={{
                sideALabel: c.sideALabel,
                sideBLabel: c.sideBLabel,
                ownSide: c.ownSide,
                a: c.forceA,
                b: c.forceB,
                enemyBand: c.enemyBand ?? null,
                unopposed,
                tier: c.tier,
                concluded: isConflictConcluded(c.status as ConflictStatus),
                archiveOpensTurn: c.archiveOpensTurn,
              }}
            />

            <MomentumPanel view={c.momentum} />

            {publicOnly && <HowThisFrontMoves whoDeclares={c.whoDeclares} />}
          </div>
        </div>

        {c.worldResponse && <WorldResponsePanel view={c.worldResponse} />}

        {c.battles.length === 0 && c.engagements === 0 && c.unopposedAdvances === 0 ? (
          <div
            style={{
              border: `1px dashed ${MIL_COLOR.border}`,
              borderRadius: 14,
              padding: "24px 20px",
              textAlign: "center",
              color: MIL_COLOR.textFaint,
              font: `500 12px ${mono}`,
            }}
          >
            No engagements yet — the front has not been contested.
          </div>
        ) : (
          <WarLog
            view={{
              battles: c.battles,
              sideACountries: c.sideACountries,
              archiveOpensTurn: c.archiveOpensTurn,
              // Offensives, not offensives AND engagements: the engagement count
              // is a stat tile at the top of the page, and the two figures side by
              // side read as a contrast the reader has to work out rather than the
              // scope note this is meant to be.
              note: `${c.engagements + c.unopposedAdvances} offensive${
                c.engagements + c.unopposedAdvances === 1 ? "" : "s"
              } · ${
                publicOnly
                  ? "rosters withheld on both sides"
                  : c.tier === "archive"
                    ? "rosters open on both sides"
                    : "rosters shown for your side only"
              }`,
              opening: {
                year: c.startYear,
                text: `War declared. The line opened at ${100 - Math.round(c.controlStart)} / ${Math.round(c.controlStart)}.`,
              },
            }}
          />
        )}
      </div>
    </div>
  );
}
