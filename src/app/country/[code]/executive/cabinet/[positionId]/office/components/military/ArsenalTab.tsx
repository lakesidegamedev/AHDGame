"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useState, type FormEvent } from "react";
import type {
  ArsenalView,
  DefenceContractView,
  DefenceSupplierView,
  DefenceBoardPostingView,
  DefenceBoardActivityView,
  DefenceContractorView,
  MilitaryUnitView,
} from "../../useCabinetOffice";
import { getUnitArchetype } from "@/lib/constants/military";
import type { UnitDomain } from "@/lib/db/types/militaryUnit";
import { lotsRequired, lotsToFillUnit } from "@/lib/military/arsenal";
import { DEFENCE_TERMINATION_CAUSE_TURNS } from "@/lib/military/defenceTermination";
import {
  BOARD_MAX_LOTS_PER_OFFER,
  BOARD_OFFER_LIFETIME_TURNS,
  BOARD_PLANNED_LOTS_PER_TURN,
} from "@/lib/military/procurementBoard/rules";
import { AggTile, MilIcon, domainIcon, fmtMoneyAbs } from "./militaryUi";
import { ActingLockNote, useActingLock } from "../ActingLock";

/** Presentation order — the arms of the service as a minister would list them. */
// Typed to `UnitDomain` rather than `string` so this table cannot drift from the six
// domains the arsenal actually keys on — a typo or a missing row is a compile error.
const DOMAINS: Array<{ id: UnitDomain; label: string }> = [
  { id: "ground", label: "Ground" },
  { id: "naval", label: "Naval" },
  { id: "air", label: "Air" },
  { id: "rocket", label: "Rocket" },
  { id: "marine", label: "Marine" },
  { id: "space", label: "Space" },
];

const GRADE_LABEL = ["None", "Legacy", "Modernised", "Cutting-edge"];

/** One line per closed posting: the outcome leads, because that is what a minister scans. */
function activityOutcome(
  posting: DefenceBoardActivityView,
  currencySymbol: string
): { text: string; tone: string } {
  switch (posting.outcome) {
    case "delivered":
      return {
        text: `Delivered on time${
          posting.completedTurn != null ? `, turn ${posting.completedTurn}` : ""
        }`,
        tone: "text-[var(--success)]",
      };
    case "delivered-late": {
      const late = posting.lateTurns ?? 0;
      return {
        text: `Delivered ${late} ${late === 1 ? "turn" : "turns"} late, fee ${fmtMoneyAbs(currencySymbol, posting.lateFee ?? 0)}`,
        tone: "text-[var(--warning)]",
      };
    }
    case "overdue":
      return {
        text: `Overdue, due turn ${posting.dueTurn}${
          (posting.lateFee ?? 0) > 0
            ? `, fee ${fmtMoneyAbs(currencySymbol, posting.lateFee ?? 0)}`
            : ""
        }`,
        tone: "text-[var(--warning)]",
      };
    case "cancelled":
      return {
        text: `Order cancelled${
          (posting.lateFee ?? 0) > 0
            ? `, fee ${fmtMoneyAbs(currencySymbol, posting.lateFee ?? 0)}`
            : ""
        }`,
        tone: "text-[var(--error)]",
      };
    case "declined":
      return { text: "Offer declined", tone: "text-muted" };
    case "expired":
      return { text: "Withdrawn, nobody signed", tone: "text-[var(--warning)]" };
    default:
      return {
        text: `In build${posting.dueTurn != null ? `, due turn ${posting.dueTurn}` : ""}`,
        tone: "text-muted",
      };
  }
}

/**
 * The national materiel store, what it can equip, and the contracts filling it.
 *
 * The `needed` column is what makes the store legible: a stock figure on its own says
 * nothing, but "812 lots against a roster wanting 1,240" is the whole strategic picture —
 * and it is what turns a starved navy from an abstraction into a number.
 */
export function ArsenalTab({
  countryId,
  arsenal,
  contracts,
  board,
  boardActivity,
  contractors,
  units,
  currencySymbol,
  canAct: canActProp,
  busy,
  onPostRequirement,
  onCancelContract,
}: {
  countryId: string;
  arsenal?: ArsenalView;
  contracts?: DefenceContractView[];
  /** What the requirements board is posting for this country right now. */
  board?: DefenceBoardPostingView[];
  /** What became of the postings that recently left the board. */
  boardActivity?: DefenceBoardActivityView[];
  /** The corporations this country's defence money goes to, largest first. */
  contractors?: DefenceContractorView[];
  suppliers?: DefenceSupplierView[];
  lotPricePerLot?: number | null;
  units: MilitaryUnitView[];
  currencySymbol: string;
  canAct: boolean;
  busy: boolean;
  onAwardContract?: (
    sectorId: string,
    lotsOrdered: number,
    options?: { pricePerLot?: number; gradeCeiling?: number; component?: string }
  ) => Promise<boolean>;
  /** Post one requirement by hand, on top of the automatic postings. */
  onPostRequirement?: (component: string, lots: number, urgent?: boolean) => Promise<boolean>;
  onCancelContract: (contractId: string) => void;
}) {
  // Compatibility hook; the current acting policy leaves this capability open.
  const actingLockReason = useActingLock("procurement");
  const canAct = canActProp && !actingLockReason;

  const translateContracts = useTranslations("corporations.governmentContracts");
  const [confirming, setConfirming] = useState<string | null>(null);
  // What the CURRENT roster is short of, per domain — the demand side of the store.
  const shortfallByDomain = useMemo(() => {
    const out: Partial<Record<UnitDomain, number>> = {};
    for (const u of units) {
      const archetype = getUnitArchetype(u.domain as never, u.type);
      if (!archetype) continue;
      // The unit view carries `domain` as a serialized string; it is one of the six.
      const domain = u.domain as UnitDomain;
      out[domain] = (out[domain] ?? 0) + lotsToFillUnit(u as never, lotsRequired(archetype));
    }
    return out;
  }, [units]);

  const rows = DOMAINS.map((d) => ({
    ...d,
    stock: Math.round(arsenal?.stock?.[d.id] ?? 0),
    grade: arsenal?.grade?.[d.id] ?? 0,
    needed: shortfallByDomain[d.id] ?? 0,
    hasUnits: units.some((u) => u.domain === d.id),
  }));

  const totalStock = rows.reduce((s, r) => s + r.stock, 0);
  const totalNeeded = rows.reduce((s, r) => s + r.needed, 0);
  const readiness = arsenal?.readiness;
  const readinessPenalty = readiness ? Math.round(readiness.suppression * 100) : 0;
  const active = contracts ?? [];
  // An awarded contract does nothing until its supplier accepts. Counting it as active
  // would tell a minister their arsenal is being filled when nobody has agreed to build.
  const awaiting = active.filter((c) => c.status === "pending").length;
  // What the ministry is currently asking industry for, and the obligation it adds up to.
  const postings = board ?? [];
  const closed = boardActivity ?? [];
  const contractorRows = contractors ?? [];
  const contractorValue = contractorRows.reduce((sum, c) => sum + c.value, 0);
  const contractorShare = contractorRows.reduce((sum, c) => sum + c.shareOfDefenceLine, 0);
  const postingLots = postings.reduce((sum, p) => sum + p.lots, 0);
  const postingValue = postings.reduce((sum, p) => sum + p.value, 0);
  const [postingOpen, setPostingOpen] = useState(false);
  const [postComponent, setPostComponent] = useState<UnitDomain>("ground");
  const [postLots, setPostLots] = useState(BOARD_PLANNED_LOTS_PER_TURN);
  const [postUrgent, setPostUrgent] = useState(false);

  async function submitPosting(event: FormEvent) {
    event.preventDefault();
    if (!onPostRequirement) return;
    if (await onPostRequirement(postComponent, postLots, postUrgent)) setPostingOpen(false);
  }

  return (
    <div className="space-y-4">
      <ActingLockNote reason={actingLockReason} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <AggTile label="Lots in store" value={totalStock.toLocaleString("en-US")} tone="gov" />
        <AggTile
          label="Lots to fully equip"
          value={totalNeeded.toLocaleString("en-US")}
          tone={totalNeeded > totalStock ? "warning" : undefined}
        />
        <AggTile
          label={awaiting > 0 ? "Contracts · awaiting supplier" : "Active contracts"}
          value={awaiting > 0 ? `${active.length - awaiting} + ${awaiting}` : active.length}
          tone={awaiting > 0 ? "warning" : undefined}
        />
      </div>

      {readinessPenalty > 0 && (
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--warning)_8%,transparent)] px-4 py-3">
          <div className="text-body font-semibold text-foreground">
            Formations are running {readinessPenalty}% below their posture readiness
          </div>
          <p className="mt-0.5 text-body-sm text-muted">
            The store holds {(readiness?.targetLots ?? 0) - (readiness?.missingLots ?? 0)} of its{" "}
            {(readiness?.targetLots ?? 0).toLocaleString("en-US")} lot target. Short arms and
            obsolete kit pull the whole force down. Sign contracts below and the penalty drops as
            they arrive.
          </p>
        </div>
      )}

      {/* The board is the ministry's own instruction to industry, so it sits beside the
          readiness cost of the store not filling rather than on a separate screen. */}
      <div className="rounded-xl border border-card-border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-card-border px-4 py-2.5">
          <div className="min-w-0">
            <h3 className="text-body-lg font-semibold text-foreground">Requirements board</h3>
            <p className="mt-0.5 text-body-sm text-muted">
              What the ministry is buying. The board posts the shortfall every turn; a minister can
              add more here. A posting stands for {BOARD_OFFER_LIFETIME_TURNS} turns, and signing
              one starts a delivery deadline.
            </p>
          </div>
          {canAct && onPostRequirement && (
            <button
              type="button"
              onClick={() => setPostingOpen((open) => !open)}
              className="shrink-0 rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-semibold text-primary hover:text-foreground"
            >
              {postingOpen ? "Close" : "Post a requirement"}
            </button>
          )}
        </div>
        {postingOpen && onPostRequirement && (
          <form
            onSubmit={submitPosting}
            className="flex flex-wrap items-end gap-3 border-b border-card-border bg-card-muted px-4 py-3"
          >
            <label className="text-body-sm text-muted">
              Arm
              <select
                value={postComponent}
                onChange={(e) => setPostComponent(e.target.value as UnitDomain)}
                className="mt-1 block rounded-lg border border-card-border bg-background px-2 py-1.5 text-body text-foreground"
              >
                {DOMAINS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-body-sm text-muted">
              Lots
              <input
                type="number"
                min={1}
                max={BOARD_MAX_LOTS_PER_OFFER}
                value={postLots}
                onChange={(e) => setPostLots(Number(e.target.value))}
                className="tabular mt-1 block w-20 rounded-lg border border-card-border bg-background px-2 py-1.5 text-body text-foreground"
              />
            </label>
            <label className="flex items-center gap-2 pb-1.5 text-body-sm text-muted">
              <input
                type="checkbox"
                checked={postUrgent}
                onChange={(e) => setPostUrgent(e.target.checked)}
                className="size-4 rounded border-card-border"
              />
              Rush: pays more, due sooner
            </label>
            <button
              type="submit"
              disabled={
                busy ||
                !Number.isFinite(postLots) ||
                postLots < 1 ||
                postLots > BOARD_MAX_LOTS_PER_OFFER
              }
              className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-semibold text-white disabled:opacity-50"
            >
              Post requirement
            </button>
            <p className="text-body-sm text-muted">
              Withdrawn after {BOARD_OFFER_LIFETIME_TURNS} turns if nobody signs it.
            </p>
          </form>
        )}
        {postings.length === 0 ? (
          <div className="px-4 py-6 text-center text-body-sm text-muted">
            Nothing is posted right now. The board posts a requirement whenever the arsenal is short
            of an arm, so an empty board means the store is at its reserve target.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-card-border px-4 py-2 text-body-sm text-muted">
              <span className="tabular">
                {postings.length} {postings.length === 1 ? "posting" : "postings"} ·{" "}
                {postingLots.toLocaleString("en-US")} lots ·{" "}
                {fmtMoneyAbs(currencySymbol, postingValue)}
              </span>
              {readiness && (
                <span className="tabular">
                  Store{" "}
                  {Math.max(
                    0,
                    (readiness.targetLots ?? 0) - (readiness.missingLots ?? 0)
                  ).toLocaleString("en-US")}{" "}
                  of {(readiness.targetLots ?? 0).toLocaleString("en-US")} lots
                </span>
              )}
            </div>
            <div className="divide-y divide-card-border">
              {postings.map((p) => {
                const domainLabel = DOMAINS.find((d) => d.id === p.component)?.label ?? p.component;
                return (
                  <div key={p._id} className="flex items-start justify-between gap-3 px-4 py-2.5">
                    <div className="min-w-0">
                      <div className="truncate text-body-sm font-medium text-foreground">
                        {p.name} <span className="font-normal text-muted">{p.note}</span>
                      </div>
                      <div className="text-body-sm text-muted">
                        {p.urgency === "urgent" ? (
                          <span className="font-semibold text-[var(--warning)]">Rush · </span>
                        ) : null}
                        {p.basisText} · {domainLabel} grade {p.grade} ·{" "}
                        {p.lots.toLocaleString("en-US")} lots at{" "}
                        {fmtMoneyAbs(currencySymbol, p.pricePerLot)} per lot
                        {p.windowTurns ? ` · ${p.windowTurns} turns to deliver` : null}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="tabular text-body-sm text-foreground">
                        {fmtMoneyAbs(currencySymbol, p.value)}
                      </div>
                      <div
                        className={`text-body-sm ${
                          p.turnsLeft <= 1 ? "text-[var(--warning)]" : "text-muted"
                        }`}
                      >
                        {p.turnsLeft === 0
                          ? "withdrawal due"
                          : p.turnsLeft === 1
                            ? "withdrawn next turn"
                            : `${p.turnsLeft} turns left`}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {closed.length > 0 && (
          <div className="border-t border-card-border">
            <div className="px-4 py-2.5">
              <h4 className="text-body font-semibold text-foreground">Recently closed</h4>
              <p className="mt-0.5 text-body-sm text-muted">
                The last postings to leave the board, who took them, and whether the order arrived
                by its deadline. A withdrawn posting is one nobody signed.
              </p>
            </div>
            <div className="divide-y divide-card-border">
              {closed.map((a) => {
                const domainLabel = DOMAINS.find((d) => d.id === a.component)?.label ?? a.component;
                const outcome = activityOutcome(a, currencySymbol);
                return (
                  <div
                    key={a._id}
                    className="flex flex-wrap items-start justify-between gap-3 px-4 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-body-sm font-medium text-foreground">
                        {a.name} <span className="font-normal text-muted">{a.note}</span>
                      </div>
                      <div className="text-body-sm text-muted">
                        {a.urgency === "urgent" ? (
                          <span className="font-semibold text-[var(--warning)]">Rush · </span>
                        ) : null}
                        {a.basisText} · {domainLabel} grade {a.grade} ·{" "}
                        {a.lots.toLocaleString("en-US")} lots ·{" "}
                        {a.corporationName ? `Signed by ${a.corporationName}` : "Nobody signed it"}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={`text-body-sm ${outcome.tone}`}>{outcome.text}</div>
                      <div className="text-body-sm text-muted">
                        Posted turn {a.postedTurn} · {fmtMoneyAbs(currencySymbol, a.value)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {contractorRows.length > 0 && (
        <div className="rounded-xl border border-card-border bg-card">
          <div className="border-b border-card-border px-4 py-2.5">
            <h3 className="text-body-lg font-semibold text-foreground">Largest contractors</h3>
            <p className="mt-0.5 text-body-sm text-muted">
              What this country has bought, by supplier, against the annual defence line. Delivered
              orders count; cancelled and declined ones do not.
            </p>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-card-border px-4 py-2 text-body-sm text-muted">
            <span>
              {contractorRows.length} {contractorRows.length === 1 ? "contractor" : "contractors"}
            </span>
            <span className="tabular">
              {contractorShare > 0
                ? `Top ${contractorRows.length} hold ${(contractorShare * 100).toFixed(1)}% of the defence line`
                : `${fmtMoneyAbs(currencySymbol, contractorValue)} awarded`}
            </span>
          </div>
          <div className="divide-y divide-card-border">
            {contractorRows.map((c, i) => (
              <div
                key={c.corporationId}
                className="flex items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="flex min-w-0 items-baseline gap-3">
                  <span className="tabular w-4 shrink-0 text-body-sm text-muted">{i + 1}</span>
                  <div className="min-w-0">
                    <div className="truncate text-body-sm font-medium text-foreground">
                      {c.name}
                    </div>
                    <div className="text-body-sm text-muted">
                      {c.orders} {c.orders === 1 ? "order" : "orders"}
                    </div>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="tabular text-body-sm text-foreground">
                    {fmtMoneyAbs(currencySymbol, c.value)}
                  </div>
                  <div className="tabular text-body-sm text-muted">
                    {(c.shareOfDefenceLine * 100).toFixed(1)}% of the line
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-xl border border-card-border bg-card">
        <div className="border-b border-card-border px-4 py-2.5">
          <h3 className="text-body-lg font-semibold text-foreground">National arsenal</h3>
          <p className="mt-0.5 text-body-sm text-muted">
            Materiel your industry has delivered, by the arm of service it equips. New units draw
            from here; anything short is issued hollow and filled in later turns.
          </p>
        </div>
        <div className="divide-y divide-card-border">
          {rows.map((r) => {
            const short = r.needed > r.stock;
            return (
              <div key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                <MilIcon name={domainIcon(r.id as UnitDomain)} className="h-4 w-4 text-gov-soft" />
                <span className="w-20 text-body-sm font-medium text-foreground">{r.label}</span>
                <span className="tabular w-24 text-right text-body-sm font-semibold text-foreground">
                  {r.stock.toLocaleString("en-US")}
                </span>
                <span className="w-28 text-body-sm text-muted">
                  {r.grade > 0 ? GRADE_LABEL[Math.round(r.grade)] : "—"}
                </span>
                <span
                  className={`tabular flex-1 text-right text-body-sm ${
                    short ? "text-[var(--error)]" : "text-muted"
                  }`}
                >
                  {/* A domain with no units needs nothing — saying "0 needed" there would
                      read as satisfied rather than as not-applicable. */}
                  {r.hasUnits
                    ? r.needed > 0
                      ? `${r.needed.toLocaleString("en-US")} needed`
                      : "fully equipped"
                    : "no units"}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-xl border border-card-border bg-card p-4">
        <p className="text-body text-muted">{translateContracts("defenceOffice")}</p>
        <Link
          className="mt-3 inline-block text-body font-semibold text-primary"
          href={"/country/" + countryId.toLowerCase() + "/government-contracts?type=defence"}
        >
          {translateContracts("openBoard")}
        </Link>
      </div>
      <div className="rounded-xl border border-card-border bg-card">
        <div className="border-b border-card-border px-4 py-2.5">
          <h3 className="text-body-lg font-semibold text-foreground">Procurement contracts</h3>
          <p className="mt-0.5 text-body-sm text-muted">
            Standing orders with your own defence industry. Each pays per lot delivered, out of the
            defence appropriation. Winning bids activate after award. Existing orders keep their
            signed terms.
          </p>
        </div>
        {active.length === 0 ? (
          <div className="px-4 py-6 text-center text-body-sm text-muted">
            No active contracts. Without one, the arsenal never fills and new units are raised
            hollow.
          </div>
        ) : (
          <div className="divide-y divide-card-border">
            {active.map((c) => {
              const pct = c.lotsOrdered > 0 ? (c.lotsDelivered / c.lotsOrdered) * 100 : 0;
              return (
                <div key={c._id} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-body-sm font-medium text-foreground">
                        {c.supplierName}
                      </div>
                      <div className="text-body-sm text-muted">
                        {c.component} · {fmtMoneyAbs(currencySymbol, c.pricePerLot)} per lot
                        {c.gradeCeiling != null &&
                          ` · ${GRADE_LABEL[Math.max(0, Math.min(3, c.gradeCeiling))]} grade`}
                        {c.status === "pending" && (
                          <span className="text-[var(--warning)]">
                            {" · awaiting the supplier's answer"}
                          </span>
                        )}
                      </div>
                      <div className="text-body-sm text-muted">
                        paid {fmtMoneyAbs(currencySymbol, c.amountPaid ?? 0)} ·{" "}
                        {fmtMoneyAbs(currencySymbol, c.encumberedAmount ?? 0)} still committed
                        {(c.lotsBuiltNotDelivered ?? 0) > 0 &&
                          ` · ${(c.lotsBuiltNotDelivered ?? 0).toLocaleString("en-US")} built and waiting`}
                        {c.assignedFactories != null &&
                          ` · ${c.assignedFactories} of ${c.totalFactories ?? 4} lines`}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="tabular text-body-sm text-foreground">
                        {c.lotsDelivered.toLocaleString("en-US")} /{" "}
                        {c.lotsOrdered.toLocaleString("en-US")}
                      </div>
                      <div className="text-body-sm text-muted">{Math.round(pct)}% delivered</div>
                    </div>
                    {canAct &&
                      (confirming === c._id ? (
                        <button
                          disabled={busy}
                          onClick={() => {
                            setConfirming(null);
                            onCancelContract(c._id);
                          }}
                          className="rounded-lg border border-[color-mix(in_srgb,var(--error)_40%,transparent)] px-2.5 py-1 text-body-sm font-semibold text-[var(--error)] disabled:opacity-50"
                        >
                          {(c.terminationFee ?? 0) > 0
                            ? `Pay ${fmtMoneyAbs(currencySymbol, c.terminationFee ?? 0)}`
                            : "Confirm"}
                        </button>
                      ) : (
                        <button
                          disabled={busy}
                          onClick={() => setConfirming(c._id)}
                          className="rounded-lg border border-card-border px-2.5 py-1 text-body-sm text-muted hover:text-foreground disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      ))}
                  </div>
                  <div className="mt-2 h-1 overflow-hidden rounded-full bg-card-muted">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${Math.min(100, pct)}%`, background: "var(--gov)" }}
                    />
                  </div>
                  {c.carryReasonText && (
                    <p className="mt-1.5 text-body-sm text-[var(--warning)]">{c.carryReasonText}</p>
                  )}
                  {c.selfDealing && (
                    <p className="mt-1.5 text-body-sm text-[var(--error)]">
                      Declared interest: {c.selfDealing.ministerName ?? "the awarding minister"}{" "}
                      {c.selfDealing.basis === "owner"
                        ? "owns this supplier"
                        : `holds ${(c.selfDealing.stakeShare * 100).toFixed(1)}% of this supplier`}
                      .
                    </p>
                  )}
                  {/* The terms, stated only once the minister has asked to cancel. On every
                      row it would be noise; on the row they are about to tear up it is the
                      one thing they need. */}
                  {confirming === c._id && (
                    <p className="mt-1.5 text-body-sm text-[var(--warning)]">
                      {c.terminationBasis === "withdrawal"
                        ? "The supplier has not accepted yet, so withdrawing costs nothing."
                        : c.terminationBasis === "cause"
                          ? `This plant has missed ${DEFENCE_TERMINATION_CAUSE_TURNS} delivery turns in a row. Terminating for cause costs nothing.`
                          : `Breaking a contract the supplier accepted pays them ${fmtMoneyAbs(
                              currencySymbol,
                              c.terminationFee ?? 0
                            )} out of the appropriation, keeps the lots charged to this quarter's tranche, and goes on the public wire under your name.`}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
