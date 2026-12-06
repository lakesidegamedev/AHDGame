"use client";
import { ContractBoardLink } from "@/components/governmentContracts/ContractBoardLink";

import { apiErrorText } from "@/lib/errors/catalog";
import { Fragment, useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { CorporationBoardOfferView, CorporationDefenceView } from "./CorporationPageTypes";
import { DenseSection, InlineStatus, SmallButton, TableScroll, Td, Th } from "./dense/DenseKit";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { BOARD_OFFER_LIFETIME_TURNS } from "@/lib/military/procurementBoard/rules";
import type { UnitDomain } from "@/lib/db/types/militaryUnit";
import { OrderBookCard } from "./OrderBookCard";

const GRADE_LABEL = ["None", "Legacy", "Modernised", "Cutting-edge"];

/** The two ways a CEO reads the board: everything posted, or only what they can sign. */
const BOARD_FILTERS = [false, true] as const;

/** The six arms the arsenal, the board and the order book all use. */
const ARM_TABS: Array<{ id: "" | UnitDomain; label: string }> = [
  { id: "", label: "All" },
  { id: "ground", label: "Ground" },
  { id: "naval", label: "Naval" },
  { id: "air", label: "Air" },
  { id: "rocket", label: "Rocket" },
  { id: "marine", label: "Marine" },
  { id: "space", label: "Space" },
];

const ARM_LABEL = new Map<string, string>(
  ARM_TABS.filter((tab) => tab.id !== "").map((tab) => [tab.id, tab.label])
);

/**
 * A delivery rate can be well under one lot per turn for a small plant; it still delivers, just
 * slowly, as the fractional output accumulates. Show that honestly rather than rounding it to a
 * flat "0/turn" that reads as broken.
 */
function formatRate(n: number): string {
  if (n <= 0) return "0";
  if (n >= 10) return Math.round(n).toLocaleString("en-US");
  if (n >= 1) return n.toFixed(1);
  return n.toFixed(2);
}

/**
 * The supplying CEO's side of defence procurement: offers awaiting an answer, the live order
 * book, what it has paid, and the quality ceiling the corporation's research puts on what it
 * can deliver.
 *
 * The minister's Arsenal tab and this panel read the same contracts from opposite ends, but a
 * CEO's questions are different: they cannot see the national stockpile, and what they need
 * is throughput and revenue rather than shortfall, so this is a distinct view rather than the
 * ministerial one re-pointed.
 */
export default function DefenceContractsTab({
  corpId,
  countryId,
  defence,
  isCeo,
  onUpdate,
}: {
  corpId: string;
  countryId?: string;
  defence?: CorporationDefenceView;
  isCeo: boolean;
  onUpdate?: () => void;
}) {
  const { formatAmount } = useCurrency();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sectorId, setSectorId] = useState("");

  const [onlySignable, setOnlySignable] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [boardArm, setBoardArm] = useState<UnitDomain | "">("");
  const [bookArm, setBookArm] = useState<UnitDomain | "">("");
  const allBoard = defence?.board ?? [];
  const board = boardArm ? allBoard.filter((o) => o.component === boardArm) : allBoard;
  const boardPlants = defence?.boardPlants ?? [];
  // Default to the first certified plant so a CEO can sign without picking one twice.
  const chosenPlant = sectorId || boardPlants[0]?._id || "";
  const allContracts = defence?.contracts ?? [];
  const pending = allContracts.filter((c) => c.status === "pending");
  // The arm tabs above the book filter the book only. The summary and the ledger describe
  // the whole corporation, so they do not shrink when one arm is selected.
  const bookSource = bookArm ? allContracts.filter((c) => c.component === bookArm) : allContracts;
  // The CEO acts on outstanding offers in their own section; the book below is the ledger of
  // everything already agreed. Other viewers see pending orders in place, since it is the
  // only place they are shown.
  const bookOrders = isCeo ? bookSource.filter((c) => c.status !== "pending") : bookSource;
  // Finished orders are history: keep them out of the working list until asked for, so the
  // book does not grow into an endless scroll.
  const liveOrders = bookOrders.filter((c) => c.status === "active" || c.status === "pending");
  const closedOrders = bookOrders.filter((c) => c.status !== "active" && c.status !== "pending");
  const active = allContracts.filter((c) => c.status === "active");
  // Throughput is the number a CEO can act on: it is what re-tooling or expanding a plant
  // changes, and it counts only lines already committed, not offers still unanswered.
  const perTurn = active.reduce((s, c) => s + c.projectedLotsPerTurn, 0);
  const outstanding = active.reduce((s, c) => s + Math.max(0, c.lotsOrdered - c.lotsDelivered), 0);
  const openOrderValue = active.reduce(
    (s, c) => s + Math.max(0, c.lotsOrdered - c.lotsDelivered) * c.pricePerLot,
    0
  );
  const completedOrders = allContracts.filter((c) => c.status === "complete").length;
  const lateOrders = allContracts.filter(
    (c) => (c.lateFee ?? 0) > 0 || (c.deadlineForecast?.lateTurns ?? 0) > 0
  ).length;
  const totalEarned = defence?.totalEarned ?? 0;
  const totalNetMargin = defence?.totalNetMargin ?? 0;
  const marginShare = totalEarned > 0 ? Math.round((totalNetMargin / totalEarned) * 100) : null;
  const grade = Math.max(0, Math.min(3, Math.round(defence?.gradeCeiling ?? 0)));
  // What the ministry is asking for right now, and how much of it this corporation could
  // actually sign. The board is long, so the totals above it are what make it legible.
  const boardValue = board.reduce((s, o) => s + o.value, 0);
  const signable = board.filter((o) => o.eligible).length;
  const shown = onlySignable ? board.filter((o) => o.eligible) : board;
  // Read top to bottom this is a work list: what the corporation qualifies for leads, largest
  // first, and what is out of reach follows with its reason, because that is the pipeline a
  // supplier grows a plant and a delivery record to reach.
  const available = shown.filter((o) => o.eligible).sort((a, b) => b.value - a.value);
  const outOfReach = shown.filter((o) => !o.eligible).sort((a, b) => b.value - a.value);
  const groups = [
    { label: "Can sign now", rows: available },
    { label: "Out of reach for now", rows: outOfReach },
  ].filter((group) => group.rows.length > 0);
  // One row per arm, built from the same contracts and postings the tables show, so the
  // statistics and the tabs cannot disagree.
  const armRows = ARM_TABS.filter(
    (tab): tab is { id: UnitDomain; label: string } => tab.id !== ""
  ).map((tab) => {
    const orders = allContracts.filter((c) => c.component === tab.id);
    const live = orders.filter((c) => c.status === "active");
    const lotsOutstanding = live.reduce(
      (sum, c) => sum + Math.max(0, c.lotsOrdered - c.lotsDelivered),
      0
    );
    const postings = allBoard.filter((o) => o.component === tab.id);
    return {
      arm: tab.id,
      label: tab.label,
      postings: postings.length,
      postedValue: postings.reduce((sum, o) => sum + o.value, 0),
      orders: orders.length,
      lotsOutstanding,
      openValue: live.reduce(
        (sum, c) => sum + Math.max(0, c.lotsOrdered - c.lotsDelivered) * c.pricePerLot,
        0
      ),
      earned: orders.reduce((sum, c) => sum + c.earned, 0),
      net: orders.reduce((sum, c) => sum + c.amountPaid - c.productionCostPaid, 0),
    };
  });
  const armRowsShown = armRows.filter((row) => row.orders > 0 || row.postings > 0);
  const armTotals = armRows.reduce(
    (totals, row) => ({
      postings: totals.postings + row.postings,
      postedValue: totals.postedValue + row.postedValue,
      orders: totals.orders + row.orders,
      lotsOutstanding: totals.lotsOutstanding + row.lotsOutstanding,
      openValue: totals.openValue + row.openValue,
      earned: totals.earned + row.earned,
      net: totals.net + row.net,
    }),
    { postings: 0, postedValue: 0, orders: 0, lotsOutstanding: 0, openValue: 0, earned: 0, net: 0 }
  );
  async function setFactories(contractId: string, assignedFactories: number) {
    setBusyId(contractId);
    setError(null);
    try {
      const res = await fetch(
        `/api/corporations/${corpId}/defence-contracts/${contractId}/factories`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assignedFactories }),
        }
      );
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(apiErrorText(payload, "Those production lines could not be assigned."));
        return;
      }
      onUpdate?.();
    } catch {
      setError("That request could not be sent.");
    } finally {
      setBusyId(null);
    }
  }

  async function signOffer(offerId: string) {
    if (!chosenPlant) {
      setError("Choose a plant to build this order first.");
      return;
    }
    setBusyId(offerId);
    setError(null);
    try {
      const res = await fetch(`/api/corporations/${corpId}/defence-contracts/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ offerId, sectorId: chosenPlant }),
      });
      if (!res.ok) {
        // Another company may have signed it between render and click, or the plant may have
        // been re-tooled; the route's message says which.
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(apiErrorText(payload, "That requirement could not be signed."));
        return;
      }
      onUpdate?.();
    } catch {
      setError("That request could not be sent.");
    } finally {
      setBusyId(null);
    }
  }

  async function respond(contractId: string, action: "accept" | "decline") {
    setBusyId(contractId);
    setError(null);
    try {
      const res = await fetch(`/api/corporations/${corpId}/defence-contracts/${contractId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        // The offer can be withdrawn by the minister between render and click; say so rather
        // than leaving a button that appears to do nothing.
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(apiErrorText(payload, "That offer could not be answered."));
        return;
      }
      onUpdate?.();
    } catch {
      setError("That request could not be sent.");
    } finally {
      setBusyId(null);
    }
  }

  const boardRow = (o: CorporationBoardOfferView) => (
    <Fragment key={o._id}>
      <tr>
        <Td className={o.eligible ? "text-foreground" : "text-muted"}>
          {o.name}
          <span className="ml-1.5 text-body-sm text-muted">{o.note}</span>
        </Td>
        <Td className="text-muted">
          {o.urgency === "urgent" ? (
            <span className="font-semibold text-warning">Rush · </span>
          ) : null}
          {o.basisText} · {o.component} grade {o.grade}
        </Td>
        <Td align="right">{o.lots.toLocaleString("en-US")}</Td>
        <Td align="right">{formatAmount(o.pricePerLot)}</Td>
        <Td
          align="right"
          className={o.eligible ? "font-medium text-foreground" : "text-muted"}
          title={
            o.estimatedCostPerLot != null
              ? `Estimated build cost: ${formatAmount(o.estimatedCostPerLot * o.lots)} (${formatAmount(o.estimatedCostPerLot)}/lot). Bond deposit (15%): ${formatAmount(Math.round(o.estimatedCostPerLot * o.lots * 0.15))}. Expected margin: ${formatAmount(o.value - o.estimatedCostPerLot * o.lots)} (${Math.round(((o.value - o.estimatedCostPerLot * o.lots) / o.value) * 100)}%).`
              : undefined
          }
        >
          {formatAmount(o.value)}
          {o.estimatedCostPerLot != null && (
            <span className="block text-body-sm text-muted">
              est. build cost {formatAmount(o.estimatedCostPerLot * o.lots)} · bond{" "}
              {formatAmount(Math.round(o.estimatedCostPerLot * o.lots * 0.15))} · est. margin{" "}
              {formatAmount(o.value - o.estimatedCostPerLot * o.lots)}
            </span>
          )}
        </Td>
        <Td align="right" className="text-muted">
          {o.windowTurns} turns
        </Td>
        <Td
          align="right"
          className={o.standing >= o.minStanding ? "text-muted" : "text-warning"}
          title={
            o.minStanding > 0
              ? `This programme needs a standing of ${o.minStanding}`
              : "This programme asks for no delivery record"
          }
        >
          {o.standing}
          {o.minStanding > 0 ? ` / ${o.minStanding}` : ""}
        </Td>
        <Td
          align="right"
          className="text-muted"
          title="Turns before the ministry withdraws this posting"
        >
          {o.turnsLeft}
        </Td>
        {isCeo && (
          <Td align="right" numeric={false}>
            {o.eligible ? (
              <SmallButton
                tone="primary"
                disabled={busyId === o._id || !chosenPlant}
                onClick={() => void signOffer(o._id)}
              >
                Sign
              </SmallButton>
            ) : (
              <span className="text-body-sm text-muted">Locked</span>
            )}
          </Td>
        )}
      </tr>
      {!o.eligible && o.ineligibleReason && (
        <tr>
          <td colSpan={isCeo ? 9 : 8} className="pb-1.5 pl-2 text-body-sm text-muted">
            Cannot sign: {o.ineligibleReason}.
          </td>
        </tr>
      )}
    </Fragment>
  );

  const groupRow = (label: string, count: number) => (
    <tr>
      <td colSpan={isCeo ? 9 : 8} className="pb-1 pt-3 text-body-sm font-medium text-foreground">
        {label}
        <span className="ml-1.5 font-mono tabular-nums text-muted">{count}</span>
      </td>
    </tr>
  );

  const figure = (label: string, value: string, title?: string) => (
    <div className="min-w-0" title={title}>
      <dt className="truncate text-body-sm text-muted">{label}</dt>
      <dd className="mt-0.5 truncate font-mono text-body font-medium tabular-nums text-foreground">
        {value}
      </dd>
    </div>
  );

  const armFilter = (
    value: UnitDomain | "",
    onChange: (next: UnitDomain | "") => void,
    label: string
  ) => (
    <div className={PILL_TRACK} role="group" aria-label={label}>
      {ARM_TABS.map((tab) => (
        <button
          key={tab.id || "all"}
          type="button"
          aria-pressed={value === tab.id}
          onClick={() => onChange(tab.id)}
          className={`px-2 py-0.5 text-body-sm ${pillClass(value === tab.id)}`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-6">
      <ContractBoardLink countryId={countryId} type="defence" />
      <DenseSection title="Defence procurement">
        <dl
          aria-label="Procurement summary"
          className="grid grid-cols-3 gap-x-6 gap-y-3 py-1 lg:grid-cols-6"
        >
          {isCeo && figure("Offers awaiting you", pending.length.toLocaleString("en-US"))}
          {figure("Lots outstanding", outstanding.toLocaleString("en-US"))}
          {figure("Lots per turn", formatRate(perTurn))}
          {figure(
            "Open order value",
            formatAmount(openOrderValue),
            "Remaining lots on live orders at their struck price"
          )}
          {figure("Earned to date", formatAmount(totalEarned))}
          {figure("Margin after build cost", formatAmount(totalNetMargin))}
          {figure(
            "Margin share",
            marginShare == null ? "n/a" : `${marginShare}%`,
            "Net margin as a share of cash earned"
          )}
          {figure("Committed by buyers", formatAmount(defence?.totalEncumbered ?? 0))}
          {figure("Completed orders", completedOrders.toLocaleString("en-US"))}
          {figure(
            "Orders late",
            lateOrders.toLocaleString("en-US"),
            "Live orders forecast past their deadline, plus completed orders that paid a late fee"
          )}
        </dl>
        <p className="border-t border-card-border/60 py-1.5 text-body-sm text-muted">
          <span className="font-medium text-foreground">Delivery grade </span>
          <span className="font-medium text-foreground">{GRADE_LABEL[grade]}</span>
          <span className="font-mono tabular-nums"> ({grade} of 3)</span>. The best quality this
          corporation can currently build, set by the technology decades its research has reached.
          Governments receive materiel at this grade, so improving it raises the value of everything
          you deliver.
        </p>
      </DenseSection>

      {armRowsShown.length > 0 && (
        <DenseSection title="Contracts by arm" meta={`${armRowsShown.length} arms`}>
          <p className="py-1 text-body-sm text-muted">
            Everything on the books, arm by arm: what the ministry is posting, what is still
            outstanding, and what it has paid.
          </p>
          <TableScroll>
            <table className="w-full border-collapse" aria-label="Contracts by arm">
              <thead>
                <tr>
                  <Th>Arm</Th>
                  <Th align="right">Postings</Th>
                  <Th align="right">Posted value</Th>
                  <Th align="right">Orders</Th>
                  <Th align="right">Lots outstanding</Th>
                  <Th align="right">Open value</Th>
                  <Th align="right">Earned</Th>
                  <Th align="right">Net</Th>
                </tr>
              </thead>
              <tbody>
                {armRowsShown.map((row) => (
                  <tr key={row.arm}>
                    <Td className="text-foreground">{row.label}</Td>
                    <Td align="right">{row.postings.toLocaleString("en-US")}</Td>
                    <Td align="right">{formatAmount(row.postedValue)}</Td>
                    <Td align="right">{row.orders.toLocaleString("en-US")}</Td>
                    <Td align="right">{row.lotsOutstanding.toLocaleString("en-US")}</Td>
                    <Td align="right">{formatAmount(row.openValue)}</Td>
                    <Td align="right">{formatAmount(row.earned)}</Td>
                    <Td align="right" className={row.net >= 0 ? "text-success" : "text-error"}>
                      {formatAmount(row.net)}
                    </Td>
                  </tr>
                ))}
                <tr>
                  <Td className="text-foreground">All arms</Td>
                  <Td align="right">{armTotals.postings.toLocaleString("en-US")}</Td>
                  <Td align="right">{formatAmount(armTotals.postedValue)}</Td>
                  <Td align="right">{armTotals.orders.toLocaleString("en-US")}</Td>
                  <Td align="right">{armTotals.lotsOutstanding.toLocaleString("en-US")}</Td>
                  <Td align="right">{formatAmount(armTotals.openValue)}</Td>
                  <Td align="right">{formatAmount(armTotals.earned)}</Td>
                  <Td align="right" className={armTotals.net >= 0 ? "text-success" : "text-error"}>
                    {formatAmount(armTotals.net)}
                  </Td>
                </tr>
              </tbody>
            </table>
          </TableScroll>
        </DenseSection>
      )}

      <InlineStatus message={error} tone="error" />

      <DenseSection
        title="DOD requirements board"
        meta={board.length > 0 ? `${board.length} posted` : undefined}
        actions={
          allBoard.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {armFilter(boardArm, setBoardArm, "Filter requirements by arm")}
              <div className={PILL_TRACK} role="group" aria-label="Filter requirements">
                {BOARD_FILTERS.map((signableOnly) => (
                  <button
                    key={String(signableOnly)}
                    type="button"
                    aria-pressed={onlySignable === signableOnly}
                    onClick={() => setOnlySignable(signableOnly)}
                    className={`px-2 py-0.5 text-body-sm ${pillClass(onlySignable === signableOnly)}`}
                  >
                    {signableOnly ? `Can sign ${signable}` : `All ${board.length}`}
                  </button>
                ))}
              </div>
            </div>
          ) : undefined
        }
      >
        <p className="py-1 text-body-sm text-muted">
          What the army is short of, posted every turn. A posting stands for
          {BOARD_OFFER_LIFETIME_TURNS} turns. Sign one and it becomes an order with a delivery
          deadline; finish late and you pay a share of it and lose standing.
        </p>
        {board.length === 0 ? (
          <p className="py-2 text-body-sm text-muted">
            {boardArm
              ? `Nothing posted for the ${ARM_LABEL.get(boardArm)?.toLowerCase()} arm right now. Switch to All to see the rest of the board.`
              : "Nothing posted right now. The ministry checks the arsenal every turn and posts only where it is short, so a country at target stays empty until something is spent."}
          </p>
        ) : (
          <>
            <dl
              aria-label="Requirements summary"
              className="grid grid-cols-3 gap-x-6 gap-y-3 border-y border-card-border/60 py-2"
            >
              {figure("Posted requirements", board.length.toLocaleString("en-US"))}
              {figure(
                "You can sign now",
                `${signable} of ${board.length}`,
                "Counts only postings this corporation's plants, research and standing already qualify for"
              )}
              {figure("Posted value", formatAmount(boardValue))}
              {figure(
                "Board orders held",
                `${(defence?.liveBoardOrders ?? 0).toLocaleString("en-US")} of ${(
                  defence?.boardOrderCap ?? 0
                ).toLocaleString("en-US")}`,
                "Posted requirements this corporation is building. One supplier cannot hold more than the cap, so the board stays open to everyone."
              )}
            </dl>
            {isCeo && boardPlants.length > 0 && (
              <label className="flex flex-wrap items-center gap-2 py-1 text-body-sm text-muted">
                <span>Build at</span>
                <select
                  value={chosenPlant}
                  onChange={(e) => setSectorId(e.target.value)}
                  className="rounded border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
                >
                  {boardPlants.map((plant) => (
                    <option key={plant._id} value={plant._id}>
                      {plant.label} ({plant.components.join(", ")})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <TableScroll>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <Th>Programme</Th>
                    <Th>Asking for</Th>
                    <Th align="right">Lots</Th>
                    <Th align="right">Per lot</Th>
                    <Th align="right">Value</Th>
                    <Th align="right" title="Turns from signing to the delivery deadline">
                      Deadline
                    </Th>
                    <Th
                      align="right"
                      title="Your delivery record against the record this programme requires"
                    >
                      Standing
                    </Th>
                    <Th align="right" title="Turns before the ministry withdraws this posting">
                      Turns left
                    </Th>
                    {isCeo && (
                      <Th align="right">
                        <span className="sr-only">Sign</span>
                      </Th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {groups.map((group) => (
                    <Fragment key={group.label}>
                      {groups.length > 1 && groupRow(group.label, group.rows.length)}
                      {group.rows.map((o) => boardRow(o))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            {shown.length === 0 && (
              <p className="py-2 text-body-sm text-muted">
                Nothing on the board is yours to sign yet. Switch to All to see what the ministry is
                asking for and what stands in the way.
              </p>
            )}
          </>
        )}
      </DenseSection>

      {isCeo && pending.length > 0 && (
        <section aria-labelledby="offers-awaiting">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-card-border pb-1.5">
            <h2 id="offers-awaiting" className="text-body font-semibold text-foreground">
              Offers awaiting your answer
            </h2>
            <span className="text-body-sm text-muted">{pending.length}</span>
          </div>
          <p className="py-1 text-body-sm text-muted">
            A government has offered these orders. Nothing is built and nothing is paid until you
            accept. Once you do, the plant&apos;s output goes to the arsenal instead of the open
            market.
          </p>
          <div className="space-y-2 py-1">
            {pending.map((c) => (
              <OrderBookCard
                key={c._id}
                order={c}
                isCeo={isCeo}
                busy={busyId === c._id}
                currentTurn={defence?.currentTurn}
                onAccept={() => void respond(c._id, "accept")}
                onDecline={() => void respond(c._id, "decline")}
              />
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="earnings-ledger">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-card-border pb-1.5">
          <h2 id="earnings-ledger" className="text-body font-semibold text-foreground">
            Earnings ledger
          </h2>
          {allContracts.length > 0 && (
            <span className="text-body-sm text-muted">{allContracts.length}</span>
          )}
        </div>
        <p className="py-1 text-body-sm text-muted">
          What each contract has earned against what it cost to build. Earned is cash received times
          the struck price; paid is the cash actually received; net is paid less build cost.
        </p>
        {allContracts.length === 0 ? (
          <p className="py-2 text-body-sm text-muted">
            No contracts on the books yet, so there is nothing to earn against.
          </p>
        ) : (
          <div className="max-h-96 overflow-y-auto">
            <TableScroll>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <Th>Contract</Th>
                    <Th>Status</Th>
                    <Th align="right">Delivered</Th>
                    <Th align="right">Earned</Th>
                    <Th align="right">Paid</Th>
                    <Th align="right">Build cost</Th>
                    <Th align="right">Net</Th>
                  </tr>
                </thead>
                <tbody>
                  {allContracts.map((c) => {
                    const net = c.amountPaid - c.productionCostPaid;
                    return (
                      <tr key={c._id}>
                        <Td className="text-foreground">
                          {c.component}
                          <span className="ml-1.5 text-body-sm text-muted">{c.plantLabel}</span>
                        </Td>
                        <Td className="text-muted">{c.status}</Td>
                        <Td align="right">
                          {c.lotsDelivered.toLocaleString("en-US")} /{" "}
                          {c.lotsOrdered.toLocaleString("en-US")}
                        </Td>
                        <Td align="right">{formatAmount(c.earned)}</Td>
                        <Td align="right">{formatAmount(c.amountPaid)}</Td>
                        <Td align="right">{formatAmount(c.productionCostPaid)}</Td>
                        <Td align="right" className={net >= 0 ? "text-success" : "text-error"}>
                          {formatAmount(net)}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
          </div>
        )}
      </section>

      <section aria-labelledby="order-book">
        <div className="flex flex-wrap items-center justify-between gap-x-4 border-b border-card-border pb-1.5">
          <h2 id="order-book" className="text-body font-semibold text-foreground">
            Order book
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {armFilter(bookArm, setBookArm, "Filter orders by arm")}
            {liveOrders.length > 0 && (
              <span className="text-body-sm text-muted">{liveOrders.length} open</span>
            )}
            {closedOrders.length > 0 && (
              <SmallButton
                title="Show or hide contracts that completed and failed"
                onClick={() => setShowClosed((shown) => !shown)}
              >
                Contracts that Completed and Failed ({closedOrders.length})
              </SmallButton>
            )}
          </div>
        </div>
        <p className="py-1 text-body-sm text-muted">
          Every order this corporation has been offered. Each pays per lot on delivery. Nothing is
          paid up front, and a plant re-tooled off its contracted component stops earning.
        </p>
        {allContracts.length === 0 ? (
          <p className="py-2 text-body-sm text-muted">
            {isCeo
              ? "No government has offered this corporation a contract. Defence ministers award them from their own cabinet office; a plant running a line that builds materiel is what makes you eligible."
              : "This corporation holds no government procurement contracts."}
          </p>
        ) : bookSource.length === 0 ? (
          <p className="py-2 text-body-sm text-muted">
            No {ARM_LABEL.get(bookArm)?.toLowerCase()} orders on the books. Switch to All to see the
            rest of the order book.
          </p>
        ) : bookOrders.length === 0 ? (
          <p className="py-2 text-body-sm text-muted">
            Every order on the books is still an offer. Answer the offers above to start building.
          </p>
        ) : (
          <>
            {liveOrders.length === 0 && !showClosed && (
              <p className="py-2 text-body-sm text-muted">
                No open orders. Contracts that completed or failed are hidden above.
              </p>
            )}
            {(liveOrders.length > 0 || showClosed) && (
              <div className="max-h-[32rem] space-y-2 overflow-y-auto py-1 pr-1">
                {liveOrders.map((c) => (
                  <OrderBookCard
                    key={c._id}
                    order={c}
                    isCeo={isCeo}
                    busy={busyId === c._id}
                    currentTurn={defence?.currentTurn}
                    onFactories={(n) => void setFactories(c._id, n)}
                  />
                ))}
                {showClosed && closedOrders.length > 0 && (
                  <>
                    <h3 className="pt-2 font-semibold text-foreground">Completed and failed</h3>
                    {closedOrders.map((c) => (
                      <OrderBookCard
                        key={c._id}
                        order={c}
                        isCeo={isCeo}
                        busy={busyId === c._id}
                        currentTurn={defence?.currentTurn}
                      />
                    ))}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
