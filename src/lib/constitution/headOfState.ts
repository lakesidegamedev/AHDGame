/**
 * Who heads the state after a constitutional reform. An elected presidency opens
 * as a vacant office with a special election due when the transition ends, a
 * parliamentary republic gets a ceremonial president chosen from outside
 * government, and a monarchy closes the presidency.
 */
import type { Db } from "mongodb";
import type { CountryId, GovernmentType } from "@/lib/constants/countries";
import { getSuccessionRule } from "@/lib/elections/rules/executiveSuccession";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { CeremonialHeadOfState, CountryState } from "@/lib/db/types/countryState";
import { isMonarchySystem } from "./constitutionalReformRules";
import { oppositionAt } from "./rules/monarchyTransition";

const PRESIDENT = "president";
/** Turns after the transition by which the first presidential election must have a result. */
const FIRST_PRESIDENT_FILL_TURNS = 60;

const electsPresident = (system: GovernmentType) =>
  system === "presidential" || system === "semiPresidential";

async function openPresidency(
  db: Db,
  countryId: CountryId,
  target: GovernmentType,
  currentTurn: number,
  electionAtTurn: number,
  now: Date
): Promise<void> {
  const filter = { countryId, officeType: PRESIDENT } as const;
  await electedOfficialsCollection(db).updateOne(
    filter,
    {
      $setOnInsert: {
        ...filter,
        state: countryId,
        characterId: null,
        nppId: null,
        party: null,
        createdAt: now,
        updatedAt: now,
      },
    } as Record<string, unknown>,
    { upsert: true }
  );
  const office = await electedOfficialsCollection(db).findOne(filter);
  if (office?.characterId || office?.nppId) return;
  const rule = getSuccessionRule(countryId, target);
  await governmentFormationsCollection(db).updateOne(
    { _id: countryId },
    {
      $set: {
        succession: {
          office: PRESIDENT,
          fill: "direct_election",
          actingLabel: rule.actingLabel,
          vacatedTurn: currentTurn,
          actingUntilTurn: electionAtTurn,
          fillByTurn: electionAtTurn + FIRST_PRESIDENT_FILL_TURNS,
          overdue: false,
        },
        updatedAt: now,
      },
    }
  );
}

async function closePresidency(db: Db, countryId: CountryId, now: Date): Promise<void> {
  const holder = { countryId, "currentOffice.type": { $in: [PRESIDENT, "vicePresident"] } };
  const clear = { $set: { currentOffice: null, updatedAt: now } };
  await Promise.all([
    electedOfficialsCollection(db).deleteMany({
      countryId,
      officeType: { $in: [PRESIDENT, "vicePresident"] },
    }),
    charactersCollection<Record<string, unknown>>(db).updateMany(holder, clear),
    nppsCollection<Record<string, unknown>>(db).updateMany(holder, clear),
    governmentFormationsCollection(db).updateOne(
      { _id: countryId, "succession.office": PRESIDENT },
      { $unset: { succession: "" } }
    ),
  ]);
}

/** The best regarded politician without a government job. */
async function chooseCeremonialPresident(
  db: Db,
  countryId: CountryId,
  currentTurn: number
): Promise<CeremonialHeadOfState | null> {
  const [elder] = await nppsCollection(db)
    .find({ countryId, retiredAt: null }, { projection: { name: 1 } })
    .sort({ favorability: -1, _id: 1 })
    .limit(1)
    .toArray();
  return elder ? { nppId: elder._id, name: elder.name, sinceTurn: currentTurn } : null;
}

/** Settle the head of state for the new system. Returns the ceremonial holder, if it has one. */
export async function settleHeadOfState(
  db: Db,
  input: {
    countryId: CountryId;
    target: GovernmentType;
    currentTurn: number;
    electionAtTurn: number;
  }
): Promise<CeremonialHeadOfState | null> {
  const { countryId, target, currentTurn, electionAtTurn } = input;
  const now = new Date();
  if (electsPresident(target)) {
    await openPresidency(db, countryId, target, currentTurn, electionAtTurn, now);
    return null;
  }
  if (isMonarchySystem(target)) {
    await closePresidency(db, countryId, now);
    return null;
  }
  const sitting = await electedOfficialsCollection(db).findOne({
    countryId,
    officeType: PRESIDENT,
  });
  if (sitting) return null;
  return chooseCeremonialPresident(db, countryId, currentTurn);
}

/** Plain facts the country page shows about a reformed state. */
export interface ReformedStateSummary {
  headOfState: { title: string; name: string; href: string | null } | null;
  /** Who wants the change undone, while they are still a real force. */
  opposition: { label: string; percent: number } | null;
}

export async function loadReformedStateSummary(
  db: Db,
  state: CountryState,
  currentTurn: number
): Promise<ReformedStateSummary | null> {
  // Only a country that changed its constitution in play needs this.
  if (!state.headOfStateMode) return null;
  const transition = state.monarchyTransition;
  const percent = transition ? Math.round(oppositionAt(transition, currentTurn) * 100) : 0;
  const opposition =
    transition && percent >= 5
      ? { label: transition.change === "abolished" ? "Royalists" : "Republicans", percent }
      : null;

  const system = state.governmentType;
  if (isMonarchySystem(system))
    return { headOfState: { title: "Monarch", name: "The Crown", href: null }, opposition };
  if (state.ceremonialHeadOfState) {
    const { name, nppId } = state.ceremonialHeadOfState;
    return {
      headOfState: { title: "President", name, href: `/politicians/npp/${String(nppId)}` },
      opposition,
    };
  }
  // A presidential system already shows its president in the page header.
  if (system !== "semiPresidential") return { headOfState: null, opposition };
  const row = await electedOfficialsCollection(db).findOne({
    countryId: state.countryId,
    officeType: PRESIDENT,
  });
  const holderId = row?.characterId ?? row?.nppId;
  return {
    headOfState: {
      title: "President",
      name: holderId ? (row?.characterName ?? "In office") : "Election pending",
      href: row?.characterId
        ? `/character/${String(row.characterId)}`
        : row?.nppId
          ? `/politicians/npp/${String(row.nppId)}`
          : null,
    },
    opposition,
  };
}
