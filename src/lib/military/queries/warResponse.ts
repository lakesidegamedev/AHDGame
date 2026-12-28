import type { Db, ObjectId } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { requireTradeMinister } from "@/lib/api/requireTradeMinister";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import type { DiplomaticMediationDoc, LendLeaseTransferDoc } from "@/lib/db/types/diplomacy";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import type { RefugeeReceptionResult } from "@/lib/livingConflict/rules/refugeeReception";
import { diplomaticMediationsCollection } from "@/lib/db/repositories/diplomaticMediations";
import { lendLeaseTransfersCollection } from "@/lib/db/repositories/lendLeaseTransfers";
import { refugeeReceptionHistoryCollection } from "@/lib/db/repositories/refugeeReceptionHistory";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import { principalOf } from "@/lib/military/principal";

export interface WarResponseRow {
  countryId: string;
  name: string;
  /** Aid sent to anyone fighting since the war began, in dollars, by recipient. */
  aid: { toName: string; dollars: number }[];
  /** Fighting countries this one has embargoed. */
  sanctions: string[];
  peopleSheltered: number;
  peopleAwaited: number;
  mediations: number;
}

export interface WarMediationView {
  id: string;
  mediatorName: string;
  summary: string;
  terms: string[];
  sideA: { name: string; signed: boolean };
  sideB: { name: string; signed: boolean };
  status: DiplomaticMediationDoc["status"];
  rejectedByName: string | null;
  turnsLeft: number;
  /** The viewer speaks for a government whose signature is still missing. */
  canAnswer: boolean;
}

export interface WarResponseView {
  conflictId: string;
  rows: WarResponseRow[];
  mediations: WarMediationView[];
  /** What the viewer's own government can do. Null when it can do nothing here. */
  actions: {
    countryId: string;
    countryName: string;
    /** Head of government or foreign minister: aid, refuge and mediation. */
    canNegotiate: boolean;
    /** Trade minister: embargoes. */
    canSanction: boolean;
    belligerents: { id: string; name: string }[];
    principals: { id: string; name: string }[];
    refugeFromName: string | null;
  } | null;
}

export function mediationTermText(
  clause: PeaceTerm,
  nameOf: (id: string) => string,
  limited?: string
): string {
  if (clause.kind === "indemnity")
    return `${nameOf(clause.payer)} pays ${clause.amount.toLocaleString("en-US")} in its own currency`;
  if (clause.kind === "demilitarisation")
    return `${limited ? nameOf(limited) : "One side"} stops buying new arms for ${clause.turns} turns`;
  return "Fighting stops with no winner and nothing changes hands";
}

/** What the rest of the world has done about a war, and what the viewer can do. */
export async function loadWarResponse(
  db: Db,
  conflict: ConflictDoc,
  currentTurn: number,
  nameOf: (id: string) => string,
  viewer: { countryId: CountryId; characterId: ObjectId; characterName: string } | null
): Promise<WarResponseView> {
  const belligerents = [...conflict.sideA.countries, ...conflict.sideB.countries];
  const inWar = new Set<string>(belligerents);
  const over = isConflictConcluded(conflict.status);
  const [transfers, embargoes, shelters, mediations] = await Promise.all([
    lendLeaseTransfersCollection<LendLeaseTransferDoc>(db)
      .find({
        $or: [
          { conflictId: conflict._id },
          {
            toCountry: { $in: belligerents },
            turn: { $gte: conflict.startTurn, $lte: conflict.endTurn ?? currentTurn },
          },
        ],
      })
      .toArray(),
    tradeEmbargoesCollection<TradeEmbargo>(db)
      .find({
        targetCountry: { $in: belligerents },
        $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }],
      })
      .toArray(),
    refugeeReceptionHistoryCollection<RefugeeReceptionResult>(db)
      .find({ crisisId: conflict._id }, { projection: { destinationCountryId: 1, movedPeople: 1 } })
      .toArray(),
    diplomaticMediationsCollection<DiplomaticMediationDoc>(db)
      .find({ conflictId: conflict._id })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray(),
  ]);

  const rows = new Map<string, WarResponseRow & { byRecipient: Map<string, number> }>();
  const rowFor = (countryId: string) => {
    let row = rows.get(countryId);
    if (!row) {
      row = {
        countryId,
        name: nameOf(countryId),
        aid: [],
        sanctions: [],
        peopleSheltered: 0,
        peopleAwaited: 0,
        mediations: 0,
        byRecipient: new Map(),
      };
      rows.set(countryId, row);
    }
    return row;
  };
  for (const t of transfers) {
    const { byRecipient } = rowFor(t.fromCountry);
    byRecipient.set(t.toCountry, (byRecipient.get(t.toCountry) ?? 0) + t.amountAnchor);
  }
  // Embargoes are only a response from outside; the two sides cutting each other off is the war itself.
  for (const e of over ? [] : embargoes) {
    if (inWar.has(e.sourceCountry)) continue;
    const row = rowFor(e.sourceCountry);
    const target = nameOf(e.targetCountry);
    if (!row.sanctions.includes(target)) row.sanctions.push(target);
  }
  for (const s of shelters) rowFor(s.destinationCountryId).peopleSheltered += s.movedPeople;
  for (const order of conflict.refugeOrders ?? [])
    if (order.status === "pending")
      rowFor(order.destinationCountryId).peopleAwaited +=
        order.requestedPeople * order.authorization.admissionMultiplier;
  for (const m of mediations) rowFor(m.mediatorCountry).mediations += 1;

  const principals = [principalOf(conflict, "A"), principalOf(conflict, "B")].filter(
    (id): id is CountryId => id !== null
  );
  let canNegotiate = false;
  let canSanction = false;
  if (viewer && !over) {
    const [negotiator, minister] = await Promise.all([
      requirePeaceNegotiator(db, viewer.countryId, viewer.characterId),
      requireTradeMinister(viewer.countryId, viewer.characterId, viewer.characterName, db),
    ]);
    canNegotiate = negotiator.ok;
    canSanction = minister.ok;
  }
  const outsider = viewer !== null && !inWar.has(viewer.countryId);
  const entry = (id: CountryId) => ({ id, name: nameOf(id) });

  return {
    conflictId: conflict._id,
    rows: [...rows.values()]
      .map(({ byRecipient, ...row }) => ({
        ...row,
        aid: [...byRecipient].map(([to, dollars]) => ({ toName: nameOf(to), dollars })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    mediations: mediations.map((m) => {
      const lapsed = m.status === "pending" && currentTurn >= m.expiresTurn;
      const open = m.status === "pending" && !lapsed && !over;
      return {
        id: m._id.toHexString(),
        mediatorName: nameOf(m.mediatorCountry),
        summary: m.summary,
        terms: m.clauses.map((clause) => mediationTermText(clause, nameOf, m.demilitarises)),
        sideA: { name: nameOf(m.sideACountry), signed: m.sideAAccepted },
        sideB: { name: nameOf(m.sideBCountry), signed: m.sideBAccepted },
        status: lapsed || (m.status === "pending" && over) ? "expired" : m.status,
        rejectedByName: m.rejectedBy ? nameOf(m.rejectedBy) : null,
        turnsLeft: Math.max(0, m.expiresTurn - currentTurn),
        canAnswer:
          open &&
          canNegotiate &&
          ((viewer?.countryId === m.sideACountry && !m.sideAAccepted) ||
            (viewer?.countryId === m.sideBCountry && !m.sideBAccepted)),
      };
    }),
    actions:
      viewer && outsider && (canNegotiate || canSanction)
        ? {
            countryId: viewer.countryId,
            countryName: nameOf(viewer.countryId),
            canNegotiate,
            canSanction,
            belligerents: belligerents.map(entry),
            principals: principals.length === 2 ? principals.map(entry) : [],
            refugeFromName:
              COUNTRY_CONFIGS[conflict.hostCountry as CountryId] &&
              conflict.hostCountry !== viewer.countryId
                ? nameOf(conflict.hostCountry)
                : null,
          }
        : null,
  };
}
