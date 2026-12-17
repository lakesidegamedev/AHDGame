"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";
import { SectionCard } from "./dossier/SectionCard";
import { Badge } from "./dossier/Badge";
import { type CountryId, type GovernmentType } from "@/lib/constants/countriesCore";
import { PEACE_OFFER_DURATION_TURNS, TRUCE_TURNS } from "@/lib/db/types/peaceOffer";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";

interface OfferView {
  id: string;
  conflictId: string;
  fromCountry: CountryId;
  toCountry: CountryId;
  /** Which party the deal removes. Absent on rows written before offers ran both ways. */
  leaver?: CountryId;
  term: PeaceTerm;
  /**
   * Display name of the ruling party a regime change would install, when the
   * term names one. Null when it leaves the choice to the conversion. Resolved
   * server-side because the term stores an id and the reader needs a name.
   */
  rulingPartyName?: string | null;
  justification: string | null;
  status: "pending" | "accepted" | "rejected" | "withdrawn" | "expired";
  offeredTurn: number;
  expiresTurn: number;
  incoming: boolean;
}

/** One country that can be offered terms, with the withdrawal gate's verdict. */
export interface EnemyView {
  country: CountryId;
  economyOnly?: boolean;
  /** Asking them to withdraw would empty their side and end the war. */
  endsWar: boolean;
  endsWarReason?: "roster" | "principals" | null;
  /** True when reunification can be settled with THIS country: both are founders. */
  canReunify?: boolean;
  cessionToUs?: Array<{ id: string; name: string }>;
  cessionToThem?: Array<{ id: string; name: string }>;
  /**
   * What OUR leaving would do to the war, settled with THIS country.
   *
   * Per enemy, not per war: our departure ends the war outright when we and the
   * country we settle with both founded it, so the answer has no meaning without a
   * counterparty. Optional for a response written before the field existed.
   */
  ourDeparture?: {
    endsWar: boolean;
    endsWarReason?: "roster" | "principals" | null;
    guestsLeaving: CountryId[];
  };
  /** Treaty allies released alongside them, who leave at the same moment. */
  guestsLeaving: CountryId[];
  /** That withdrawal is refused at the current front. A white peace escapes it. */
  withdrawalBlocked: boolean;
  progressPct: number;
  requiredPct: number;
  /**
   * Their parties, for naming which one rules if the deal converts them to a
   * one-party state. Served by the same helper the POST validates against.
   */
  parties: { id: number; name: string; abbreviation?: string }[];
}

export interface PeaceWar {
  /** ConflictDoc._id — what the API keys offers by. */
  conflictId: string;
  /** Public number, for the /world/conflicts/<n> link. */
  conflictNumber: number;
  name: string;
  attackerNation?: CountryId | null;
  defenderNation?: CountryId | null;
  declaredByBillId?: string | null;
  /** Countries on the OTHER side, the only ones an offer can be made to. */
  enemies: EnemyView[];
  /** What OUR leaving would do to this war. */
  /**
   * Which way a reunification runs on this war, or null when it is unavailable.
   * The incumbent is always the side that withdraws, so the challenger asks THEM to
   * leave and the incumbent offers to leave itself. Server-decided.
   */
  reunificationLeaver?: "us" | "them" | null;
}

/**
 * Sue for peace, and answer offers made to us.
 *
 * Lives on the OVERVIEW tab, not "Foreign Relations": that tab is gated to
 * US/UK/JP by `FOREIGN_POSITION_IDS`, so peace there would be unreachable for
 * every other country with a foreign minister.
 */
/**
 * What an offer is asking for, as one clause appended to who is offering.
 *
 * Handles EVERY term, not only an indemnity: the routes accept all three, so an
 * incoming offer can carry any of them and a panel that only knew about money
 * would render an empty demand. Player-facing copy, so no em or en dashes.
 *
 * An indemnity names whose currency the figure is in, because the amount is
 * quoted in the PAYER's currency, which is not always the reader's.
 */
function offerTermText(
  term: PeaceTerm,
  rulingPartyName: string | null | undefined,
  resolveCountryName: (id: CountryId) => string
): string {
  if (term.kind === "white_peace") return " on white peace terms, with nothing changing hands";
  if (term.kind === "indemnity") {
    if (!(term.amount > 0)) return " with no indemnity, a white peace";
    const payerName = resolveCountryName(term.payer);
    return ` for ${term.amount.toLocaleString("en-US")} from ${payerName} (in ${payerName} currency)`;
  }
  if (term.kind === "regime_change") {
    // Naming the party matters to the reader deciding whether to accept: handing
    // a named party a monopoly is a different deal from a change of system.
    if (term.targetSystem === "onePartyState") {
      return rulingPartyName
        ? ` in return for becoming a one-party state under the ${rulingPartyName}, with every other party banned`
        : " in return for becoming a one-party state, with every party but the strongest banned";
    }
    return " in return for a change of government and fresh elections";
  }
  if (term.kind === "demilitarisation") {
    return ` in return for freezing new defence procurement for ${term.turns} turns`;
  }
  if (term.kind === "region_cession") {
    return ` with ${term.regionName} passing from ${resolveCountryName(term.cedingCountry)} to ${resolveCountryName(term.receivingCountry)}`;
  }
  // NOT "in return for": the same term runs both ways, and from the incumbent it is an
  // offer to withdraw AND concede, where "in return for" reads as the price they are
  // being paid for leaving. This phrasing is true from either end of the deal.
  return " with Germany reunified on East German terms";
}

/**
 * What this offer is proposing, from the reader's side of it.
 *
 * An offer runs in both directions now, so describing every one as the sender
 * offering to leave would state a withdrawal demand backwards: "East Germany offers
 * to leave" when what East Germany actually said was "you leave".
 *
 * `leaver` is optional because a row written before offers ran both ways carries
 * none; those all meant the sender, which is the fallback.
 */
function offerDirectionText(o: OfferView, resolveCountryName: (id: CountryId) => string): string {
  const senderLeaves = (o.leaver ?? o.fromCountry) === o.fromCountry;
  if (senderLeaves) {
    return o.incoming ? " offers to leave the war" : ", our offer to leave the war";
  }
  const leaverName = resolveCountryName(o.leaver ?? o.toCountry);
  return o.incoming
    ? ` asks us to leave the war, staying in it themselves`
    : `, our request that ${leaverName} leave the war`;
}

/**
 * What accepting THIS offer would do to the war, named for the reader.
 * EITHER departure can end that war, so do not claim the fighting continues
 * for everyone else: survivors may not fight on.
 */
function departureConsequence(
  leaverName: string,
  endsWar: boolean,
  guests: CountryId[],
  // Absent on a response written before the field existed. Treated as the roster
  // road, which is what every such response meant when it was written.
  reason: "roster" | "principals" | null,
  resolveCountryName: (id: CountryId) => string
): string {
  const released =
    guests.length > 0
      ? ` ${guests.map((g) => resolveCountryName(g)).join(" and ")} ${
          guests.length === 1 ? "leaves" : "leave"
        } at the same moment, released from the treaty that brought ${
          guests.length === 1 ? "it" : "them"
        } in.`
      : "";
  if (!endsWar) {
    return `Accepting takes ${leaverName} out and the fighting continues for everyone else.${released}`;
  }
  // The two roads end the war for opposite-looking reasons, and only one of them
  // empties a roster. A principal settlement ends the fighting with that side's
  // allies still on it, so the roster sentence would be simply untrue.
  return reason === "principals"
    ? `Accepting ends this war outright: ${leaverName} is one of the two governments that started the war, and a settlement between the founders ends it for every ally on both sides.${released}`
    : `Accepting ends this war outright: nobody would be left on ${leaverName}'s side.${released}`;
}

export function PeacePanel({
  countryCode,
  countryId,
  canAct,
}: {
  countryCode: string;
  countryId: CountryId;
  canAct: boolean;
}) {
  const resolveCountryName = useCountryDisplayName();
  const [wars, setWars] = useState<PeaceWar[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [warId, setWarId] = useState<string>("");
  const [offers, setOffers] = useState<OfferView[]>([]);
  const [currentTurn, setCurrentTurn] = useState<number | null>(null);
  const [enemy, setEnemy] = useState<string>("");
  const [payer, setPayer] = useState<CountryId>(countryId);
  const [amount, setAmount] = useState<string>("0");
  /** Who this deal removes: us, or the country we are addressing. */
  const [leaver, setLeaver] = useState<"us" | "them">("us");
  const [termKind, setTermKind] = useState<PeaceTerm["kind"]>("indemnity");
  const [cessionRegionId, setCessionRegionId] = useState("");
  const [targetSystem, setTargetSystem] = useState<string>("parliamentaryRepublic");
  // Empty string means "let the conversion resolve it", which is what the term
  // does when it names no party.
  const [rulingParty, setRulingParty] = useState<string>("");
  const [demilTurns, setDemilTurns] = useState<string>("240");
  const [justification, setJustification] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const war = wars.find((w) => w.conflictId === warId);
  const selectedEnemy = war?.enemies.find((e) => e.country === enemy) ?? null;
  const cessionToUs = selectedEnemy?.cessionToUs ?? [];
  const cessionToThem = selectedEnemy?.cessionToThem ?? [];
  const cessionChoices = leaver === "them" ? cessionToUs : cessionToThem;
  const chosenRegion = cessionChoices.find((region) => region.id === cessionRegionId);
  /**
   * Who the offer actually removes.
   *
   * A reunification is always the INCUMBENT leaving, whichever founder proposes it:
   * one the challenger withdraws under is refused outright, because the departure
   * hands the war to the incumbent while the term settles the question for the
   * challenger. So the direction is the server's to decide, not the picker's, and
   * left to the raw state the form would compose an offer the route always rejects.
   */
  const effectiveLeaver: "us" | "them" =
    termKind === "reunification" ? (war?.reunificationLeaver ?? "them") : leaver;
  /**
   * The gate bites only when we are asking THEM to leave and the term is not a white
   * peace. A white peace records no victor, so there is nothing to buy and nothing to
   * gate: the form must not block the one route that is always open.
   */
  const withdrawalBarred =
    effectiveLeaver === "them" &&
    termKind !== "white_peace" &&
    termKind !== "reunification" &&
    selectedEnemy?.withdrawalBlocked === true;

  /**
   * Changing who we are negotiating with resets who pays.
   *
   * "They pay" names the CURRENT enemy, so leaving `payer` alone would keep the
   * previous one selected — a country that is not a party to this offer. The select
   * would render blank while state still held the stale id, and the server would
   * refuse with "only one of the two parties can pay", which reads as a bug.
   */
  function chooseEnemy(next: string) {
    setEnemy(next);
    setPayer(countryId);
    setCessionRegionId("");
    if (war?.enemies.find((candidate) => candidate.country === next)?.economyOnly) {
      setTermKind("white_peace");
    }
  }

  // One call carries both the wars and every offer touching them, so selecting a
  // different war needs no refetch.
  const load = useCallback(async () => {
    const res = await fetch(`/api/country/${countryCode}/executive/peace`);
    setLoaded(true);
    if (!res.ok) return;
    const body = (await res.json()) as {
      wars: PeaceWar[];
      offers: OfferView[];
      currentTurn: number;
    };
    setWars(body.wars);
    setOffers(body.offers);
    setCurrentTurn(body.currentTurn);
    setWarId((prev) =>
      prev && body.wars.some((w) => w.conflictId === prev) ? prev : (body.wars[0]?.conflictId ?? "")
    );
  }, [countryCode]);

  useEffect(() => {
    void load();
  }, [load]);

  async function send(url: string, body: unknown, done: string) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await res.json().catch(() => null)) as {
        error?: string;
        warResolved?: boolean;
        status?: OfferView["status"];
      } | null;
      if (!res.ok) {
        setError(apiErrorText(payload, "That could not be done."));
        return;
      }
      setNote(
        payload?.warResolved
          ? "Accepted. The war is over."
          : payload?.status === "accepted"
            ? "Peace accepted."
            : done
      );
      await load();
    } catch {
      setError("That could not be done.");
    } finally {
      setBusy(false);
    }
  }

  const offer = () => {
    const term = selectedEnemy?.economyOnly ? ({ kind: "white_peace" } as const) : buildTerm();
    if (!term) return;
    return send(
      `/api/country/${countryCode}/executive/peace`,
      {
        conflictId: warId,
        toCountry: enemy,
        term,
        leaver: effectiveLeaver,
        ...(justification.trim() ? { justification: justification.trim() } : {}),
      },
      "Offer sent."
    );
  };

  const answer = (id: string, action: "accept" | "reject" | "withdraw") =>
    send(`/api/country/${countryCode}/executive/peace/${id}`, { action }, `Offer ${action}ed.`);

  if (wars.length === 0) {
    return (
      <SectionCard title="Peace negotiations" sub="Ending a war your country is fighting">
        <p className="text-body-sm text-muted">
          {loaded ? "Your country is not at war." : "Loading…"}
        </p>
      </SectionCard>
    );
  }

  // Scoped to the selected war: the payload carries offers for every war at once.
  const forWar = offers.filter((o) => o.conflictId === warId);
  // Safe to read `status` alone here ONLY because the API already derived it through
  // isOfferLive — a row stored as "pending" past its window arrives as "expired".
  // Anywhere reading the raw document, that comparison would be a bug.
  const live = forWar.filter((o) => o.status === "pending");
  const past = forWar.filter((o) => o.status !== "pending");
  const payerName = resolveCountryName(payer);

  /** The one term this offer carries, matching the server's discriminated union. */
  function buildTerm(): PeaceTerm | null {
    if (termKind === "white_peace") {
      return { kind: "white_peace" };
    }
    if (termKind === "regime_change") {
      // The party rides along only for the system that HAS a ruling party. The
      // route refuses the pairing outright otherwise, so sending it with a
      // republic would turn a stale dropdown into a rejected offer.
      const named = targetSystem === "onePartyState" && rulingParty !== "";
      return {
        kind: "regime_change",
        targetSystem: targetSystem as GovernmentType,
        ...(named ? { rulingPartyId: Number(rulingParty) } : {}),
      };
    }
    if (termKind === "demilitarisation") {
      return { kind: "demilitarisation", turns: Number(demilTurns) || 0 };
    }
    if (termKind === "reunification") {
      return { kind: "reunification" };
    }
    if (termKind === "region_cession") {
      if (!chosenRegion || !selectedEnemy) return null;
      return {
        kind: "region_cession",
        regionId: chosenRegion.id,
        regionName: chosenRegion.name,
        cedingCountry: leaver === "them" ? selectedEnemy.country : countryId,
        receivingCountry: leaver === "them" ? countryId : selectedEnemy.country,
      };
    }
    return { kind: "indemnity", payer, amount: Number(amount) || 0 };
  }

  return (
    <SectionCard
      title="Peace negotiations"
      sub="Ending a war your country is fighting"
      right={!canAct ? <Badge tone="muted">Read-only</Badge> : undefined}
    >
      <p className="mb-3 text-body-sm text-muted">
        A deal is struck between two countries, not two sides: accepting takes{" "}
        <strong>one country</strong> out of the war. An ally pulled in under a treaty leaves with
        the country it came to defend, and if that empties a side, the war ends there and then. An
        offer stands for {PEACE_OFFER_DURATION_TURNS} turns. Accepting starts a {TRUCE_TURNS}-turn
        truce, which neither side can trade away.
      </p>

      {wars.length > 1 && (
        <select
          aria-label="War"
          value={warId}
          onChange={(e) => {
            setWarId(e.target.value);
            chooseEnemy("");
          }}
          className="mb-3 w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
        >
          {wars.map((w) => (
            <option key={w.conflictId} value={w.conflictId}>
              {w.name}
            </option>
          ))}
        </select>
      )}

      {war && (
        <p className="mb-3 text-body-sm">
          <a
            href={`/world/conflicts/${war.conflictNumber}`}
            className="text-muted underline hover:text-foreground"
          >
            View the public record for {war.name} →
          </a>
        </p>
      )}

      {live.length > 0 && (
        <div className="mb-4 space-y-2">
          {live.map((o) => (
            <div key={o.id} className="rounded-lg border border-card-border bg-card-elevated p-3">
              <p className="text-body-sm">
                <strong>{resolveCountryName(o.fromCountry)}</strong>
                {offerDirectionText(o, resolveCountryName)}
                {offerTermText(o.term, o.rulingPartyName, resolveCountryName)}.
              </p>
              {o.justification && (
                <p className="mt-1 border-l-2 border-card-border pl-2 text-body-sm italic text-muted">
                  {o.justification}
                </p>
              )}
              <p className="mt-1 text-body-sm text-muted">Lapses on turn {o.expiresTurn}.</p>
              {canAct && (
                <div className="mt-2 flex gap-2">
                  {o.incoming ? (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => answer(o.id, "accept")}
                        className="rounded-lg bg-success px-3 py-1.5 text-body-sm font-bold text-[#06210f] disabled:opacity-50"
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => answer(o.id, "reject")}
                        className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm disabled:opacity-50"
                      >
                        Reject
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => answer(o.id, "withdraw")}
                      className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm disabled:opacity-50"
                    >
                      Withdraw
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {canAct && (
        <div className="space-y-2 border-t border-card-border pt-3">
          <p className="text-body-sm font-semibold">Offer to leave this war</p>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Country to negotiate with"
              value={enemy}
              onChange={(e) => chooseEnemy(e.target.value)}
              className="min-w-[150px] flex-1 rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
            >
              <option value="">Select a country…</option>
              {(war?.enemies ?? []).map((e) => (
                <option key={e.country} value={e.country}>
                  {resolveCountryName(e.country)}
                  {/* Named in the option itself, so the constraint is visible while
                      choosing rather than only after choosing. The option stays
                      selectable: a white peace with this country is always allowed. */}
                  {e.withdrawalBlocked ? " (cannot be made to leave yet)" : ""}
                </option>
              ))}
            </select>
            <select
              aria-label="Who leaves"
              value={effectiveLeaver}
              disabled={termKind === "reunification"}
              onChange={(e) => {
                setLeaver(e.target.value as "us" | "them");
                setCessionRegionId("");
              }}
              className="min-w-[150px] flex-1 rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
            >
              <option value="us">We leave the war</option>
              <option value="them">They leave the war</option>
            </select>
            <select
              aria-label="Term offered"
              value={selectedEnemy?.economyOnly ? "white_peace" : termKind}
              disabled={selectedEnemy?.economyOnly}
              onChange={(e) => {
                const next = e.target.value as typeof termKind;
                setTermKind(next);
                if (next === "region_cession" && cessionChoices.length === 0) {
                  setLeaver(cessionToUs.length > 0 ? "them" : "us");
                }
              }}
              className="min-w-[150px] flex-1 rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
            >
              <option value="white_peace">White peace</option>
              <option value="indemnity">Indemnity</option>
              <option value="regime_change">Regime change</option>
              <option value="demilitarisation">Demilitarisation</option>
              {(cessionToUs.length > 0 ||
                cessionToThem.length > 0 ||
                termKind === "region_cession") && (
                <option value="region_cession">Cede a region</option>
              )}
              {/* Only on a war the German Question is riding, and only for the side
                  whose outcome reunification is. The server decides both: the form
                  has no way to know which war carries the crisis. */}
              {selectedEnemy?.canReunify && (
                <option value="reunification">German reunification</option>
              )}
            </select>
          </div>

          {selectedEnemy?.economyOnly && (
            <p className="text-body-sm text-muted">
              This economy-only government accepts white peace automatically. Concessions are
              available through the existing victory terms window.
            </p>
          )}

          {/* Exactly one term travels. The server payload is a discriminated union,
              so the fields below are the branch, not extra options alongside it. */}
          {termKind === "region_cession" && (
            <label className="block text-body-sm text-muted">
              {cessionChoices.length > 0
                ? `Region to transfer to ${resolveCountryName(leaver === "them" ? countryId : (selectedEnemy?.country ?? countryId))}`
                : "No region is eligible for this direction of transfer."}
              <select
                aria-label="Region to cede"
                value={cessionRegionId}
                disabled={cessionChoices.length === 0}
                onChange={(e) => setCessionRegionId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
              >
                <option value="">Select a region…</option>
                {cessionChoices.map((region) => (
                  <option key={region.id} value={region.id}>
                    {region.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {termKind === "indemnity" && (
            <>
              <select
                aria-label="Who pays"
                value={payer}
                onChange={(e) => setPayer(e.target.value as CountryId)}
                className="w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
              >
                <option value={countryId}>We pay</option>
                {enemy && <option value={enemy}>They pay</option>}
              </select>
              <label className="block text-body-sm text-muted">
                Indemnity, in {payerName} currency. Zero is a white peace.
                <input
                  type="number"
                  min={0}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
                />
              </label>
            </>
          )}

          {termKind === "regime_change" && (
            <label className="block text-body-sm text-muted">
              System they would adopt. Their legislature is dissolved and fresh elections are
              called.
              <select
                aria-label="New system"
                value={targetSystem}
                onChange={(e) => setTargetSystem(e.target.value)}
                className="mt-1 w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
              >
                <option value="parliamentaryRepublic">Parliamentary republic</option>
                <option value="presidential">Presidential republic</option>
                <option value="onePartyState">One-party state</option>
              </select>
            </label>
          )}

          {termKind === "regime_change" && targetSystem === "onePartyState" && (
            <label className="block text-body-sm text-muted">
              Ruling party. The party you name rules alone and every other party is banned. Leave
              this on the default and the largest bench takes power, which may be the government you
              are fighting.
              <select
                aria-label="Ruling party"
                value={rulingParty}
                onChange={(e) => setRulingParty(e.target.value)}
                className="mt-1 w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
              >
                <option value="">Let the strongest party take power</option>
                {(selectedEnemy?.parties ?? []).map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.abbreviation ? `${p.abbreviation} (${p.name})` : p.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {selectedEnemy && war && (
            <p className="text-body-sm text-muted">
              {effectiveLeaver === "them"
                ? departureConsequence(
                    resolveCountryName(selectedEnemy.country),
                    selectedEnemy.endsWar,
                    selectedEnemy.guestsLeaving,
                    selectedEnemy.endsWarReason ?? "roster",
                    resolveCountryName
                  )
                : departureConsequence(
                    resolveCountryName(countryId),
                    selectedEnemy.ourDeparture?.endsWar ?? false,
                    selectedEnemy.ourDeparture?.guestsLeaving ?? [],
                    selectedEnemy.ourDeparture?.endsWarReason ?? "roster",
                    resolveCountryName
                  )}
            </p>
          )}

          {effectiveLeaver === "them" && !withdrawalBarred && !selectedEnemy?.endsWar && (
            <p className="text-body-sm text-muted">
              They withdraw and we keep fighting. A withdrawal that would end the war outright needs
              the front well in our favour first, unless it is a white peace.
            </p>
          )}

          {withdrawalBarred && selectedEnemy && (
            <p
              role="alert"
              className="rounded-lg border border-warning/40 bg-warning/10 p-2 text-body-sm text-warning"
            >
              {resolveCountryName(selectedEnemy.country)} leaving would end this war outright, so it
              cannot simply be bought. The front is <strong>{selectedEnemy.progressPct}%</strong> of
              the way into their ground and must reach <strong>{selectedEnemy.requiredPct}%</strong>{" "}
              before you can demand it. A white peace is allowed at any point, and ends the war with
              no winner recorded.
            </p>
          )}

          {termKind === "white_peace" && (
            <p className="text-body-sm text-muted">
              The war ends where it began. Neither side is recorded as having won, nothing changes
              hands, and anything it was being fought over goes back to being an open question.
            </p>
          )}

          {termKind === "demilitarisation" && (
            <label className="block text-body-sm text-muted">
              Turns they may award no new defence contracts. Existing orders keep delivering.
              <input
                type="number"
                min={1}
                aria-label="Demilitarisation turns"
                value={demilTurns}
                onChange={(e) => setDemilTurns(e.target.value)}
                className="mt-1 w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
              />
            </label>
          )}

          <textarea
            aria-label="Justification"
            value={justification}
            onChange={(e) => setJustification(e.target.value)}
            maxLength={1000}
            rows={2}
            placeholder="Why you are seeking terms (optional, public once accepted)"
            className="w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm"
          />

          <button
            type="button"
            onClick={offer}
            disabled={
              busy ||
              !enemy ||
              !warId ||
              withdrawalBarred ||
              (termKind === "region_cession" && !chosenRegion)
            }
            className="w-full rounded-lg bg-[var(--gov)] py-2.5 text-body-sm font-bold text-[#1a1200] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Sending…" : "Send peace offer"}
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-2 text-body-sm text-error">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="mt-2 text-body-sm text-success">
          {note}
        </p>
      )}

      {past.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-body-sm text-muted">
            Earlier offers ({past.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {past.map((o) => (
              <li key={o.id} className="text-body-sm text-muted">
                {resolveCountryName(o.fromCountry)} → {resolveCountryName(o.toCountry)}: {o.status}{" "}
                (turn {o.offeredTurn})
              </li>
            ))}
          </ul>
        </details>
      )}

      {currentTurn !== null && (
        <p className="mt-2 text-body-sm text-muted">Current turn {currentTurn}.</p>
      )}
    </SectionCard>
  );
}
