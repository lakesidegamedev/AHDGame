/**
 * The European integration ladder: treaties open when the ones beneath them have
 * been in force long enough, never on a calendar date, so a world can integrate
 * earlier, later, in another order or not at all.
 *
 * Every treaty needs national decisions. This module only decides what may open,
 * what those decisions add up to, and which powers members have pooled; it never
 * reads the clock or the database.
 */
export const EUROPEAN_TREATY_IDS = [
  "coal_steel",
  "defence_community",
  "political_community",
  "economic_community",
  "customs_union",
  "monetary_system",
  "single_market",
  "common_currency",
  "federal_constitution",
  "mutual_assistance",
  "joint_planning",
  "economic_union",
  "socialist_commonwealth",
] as const;
export type EuropeanTreatyId = (typeof EUROPEAN_TREATY_IDS)[number];

export const TREATY_BLOCS = ["western", "eastern"] as const;

export const POOLED_POWERS = [
  "heavy_industry",
  "defence",
  "foreign_policy",
  "tariffs",
  "market_rules",
  "monetary_policy",
  "federal_budget",
] as const;
export type PooledPower = (typeof POOLED_POWERS)[number];

/**
 * - `unanimous`: one rejection fails the treaty for everyone.
 * - `willing`: once all have decided, those in favour go ahead without the rest.
 */
export type TreatyApproval = "unanimous" | "willing";

/** The two halves of Europe integrate apart, and no country can belong to both. */
export type TreatyBloc = (typeof TREATY_BLOCS)[number];

export interface EuropeanTreatyDef {
  id: EuropeanTreatyId;
  bloc: TreatyBloc;
  /** The treaty is a pact with this country and ends when it leaves. */
  guarantor?: string;
  /** Any one of these groups is enough; every treaty inside a group is needed. */
  prerequisites: readonly (readonly EuropeanTreatyId[])[];
  /** Turns every prerequisite in the group must have been in force. */
  settledTurns: number;
  approval: TreatyApproval;
  minimumParties: number;
  powers: readonly PooledPower[];
}

/** Turns before a failed treaty can be put to the members again. */
export const FAILED_TREATY_RETRY_TURNS = 48;

/** Turns signatories have to answer. Silence at the deadline counts as refusal. */
export const TREATY_DECISION_TURNS = 168;

export const EUROPEAN_TREATIES: Readonly<Record<EuropeanTreatyId, EuropeanTreatyDef>> = {
  coal_steel: {
    id: "coal_steel",
    bloc: "western",
    prerequisites: [[]],
    settledTurns: 0,
    approval: "unanimous",
    minimumParties: 2,
    powers: ["heavy_industry"],
  },
  defence_community: {
    id: "defence_community",
    bloc: "western",
    prerequisites: [["coal_steel"]],
    settledTurns: 0,
    approval: "unanimous",
    minimumParties: 3,
    powers: ["defence"],
  },
  political_community: {
    id: "political_community",
    bloc: "western",
    prerequisites: [["defence_community"]],
    settledTurns: 24,
    approval: "willing",
    minimumParties: 3,
    powers: ["foreign_policy"],
  },
  economic_community: {
    id: "economic_community",
    bloc: "western",
    prerequisites: [["coal_steel"]],
    settledTurns: 48,
    approval: "unanimous",
    minimumParties: 3,
    powers: ["market_rules"],
  },
  customs_union: {
    id: "customs_union",
    bloc: "western",
    prerequisites: [["economic_community"]],
    settledTurns: 48,
    approval: "unanimous",
    minimumParties: 3,
    powers: ["tariffs"],
  },
  monetary_system: {
    id: "monetary_system",
    bloc: "western",
    prerequisites: [["customs_union"]],
    settledTurns: 48,
    approval: "willing",
    minimumParties: 3,
    powers: [],
  },
  single_market: {
    id: "single_market",
    bloc: "western",
    prerequisites: [["customs_union"]],
    settledTurns: 96,
    approval: "unanimous",
    minimumParties: 3,
    powers: ["market_rules"],
  },
  common_currency: {
    id: "common_currency",
    bloc: "western",
    prerequisites: [["monetary_system", "single_market"]],
    settledTurns: 48,
    approval: "willing",
    minimumParties: 2,
    powers: ["monetary_policy"],
  },
  // Two roads: a political union built on a shared army, or on a shared currency.
  federal_constitution: {
    id: "federal_constitution",
    bloc: "western",
    prerequisites: [
      ["political_community", "customs_union"],
      ["single_market", "common_currency"],
    ],
    settledTurns: 48,
    approval: "willing",
    minimumParties: 2,
    powers: ["federal_budget", "foreign_policy", "defence"],
  },
  mutual_assistance: {
    id: "mutual_assistance",
    bloc: "eastern",
    guarantor: "RU",
    prerequisites: [[]],
    settledTurns: 0,
    approval: "willing",
    minimumParties: 2,
    powers: ["foreign_policy"],
  },
  joint_planning: {
    id: "joint_planning",
    bloc: "eastern",
    prerequisites: [["mutual_assistance"]],
    settledTurns: 48,
    approval: "willing",
    minimumParties: 3,
    powers: ["heavy_industry", "market_rules"],
  },
  economic_union: {
    id: "economic_union",
    bloc: "eastern",
    prerequisites: [["joint_planning"]],
    settledTurns: 48,
    approval: "unanimous",
    minimumParties: 3,
    powers: ["tariffs"],
  },
  socialist_commonwealth: {
    id: "socialist_commonwealth",
    bloc: "eastern",
    prerequisites: [["economic_union"]],
    settledTurns: 96,
    approval: "willing",
    minimumParties: 2,
    powers: ["federal_budget", "defence"],
  },
};

/** Leaving this treaty is a break with the eastern bloc itself. */
export const EASTERN_FOUNDATION: EuropeanTreatyId = "mutual_assistance";

export interface TreatyDecision {
  approved: boolean;
  /** The bill or government act that decided. A replay of it changes nothing. */
  decisionId: string;
  turn: number;
}

export interface TreatyRecord {
  status: "open" | "in_force" | "failed";
  openedTurn: number;
  /** Signatories while open; members once in force. */
  parties: readonly string[];
  decisions: Readonly<Record<string, TreatyDecision>>;
  effectiveTurn?: number;
  failedTurn?: number;
  /** When each later member joined; founders joined on the effective turn. */
  joinedTurns?: Readonly<Record<string, number>>;
  /** One country at a time may ask to join a treaty in force. */
  application?: TreatyApplication;
}

export interface TreatyApplication {
  countryId: string;
  openedTurn: number;
  decisions: Readonly<Record<string, TreatyDecision>>;
}

export type IntegrationLadder = Readonly<Partial<Record<EuropeanTreatyId, TreatyRecord>>>;

const COAL_STEEL_SIX = ["BE", "DE", "FR", "IT", "LU", "NL"] as const;
const EASTERN_SEVEN = ["BG", "CS", "DD", "HU", "PL", "RO", "RU"] as const;

/**
 * Early 1953: the coal and steel pool works, the shared army is signed but
 * unratified, and Moscow's treaties bind the people's republics to it.
 */
export function openingLadder1953(turn: number): IntegrationLadder {
  return {
    coal_steel: {
      status: "in_force",
      openedTurn: turn,
      effectiveTurn: turn,
      parties: [...COAL_STEEL_SIX],
      decisions: {},
    },
    defence_community: {
      status: "open",
      openedTurn: turn,
      parties: [...COAL_STEEL_SIX],
      decisions: {},
    },
    mutual_assistance: {
      status: "in_force",
      openedTurn: turn,
      effectiveTurn: turn,
      parties: [...EASTERN_SEVEN],
      decisions: {},
    },
  };
}

function settledGroup(
  ladder: IntegrationLadder,
  def: EuropeanTreatyDef,
  turn: number
): readonly EuropeanTreatyId[] | undefined {
  return def.prerequisites.find((group) =>
    group.every((id) => {
      const record = ladder[id];
      return (
        record?.status === "in_force" && turn - (record.effectiveTurn ?? turn) >= def.settledTurns
      );
    })
  );
}

/** Countries bound by every treaty in the group that unlocks this one. */
export function eligibleSignatories(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  turn: number
): string[] {
  const group = settledGroup(ladder, EUROPEAN_TREATIES[id], turn);
  if (!group || group.length === 0) return [];
  const [first, ...rest] = group.map((need) => ladder[need]!.parties);
  return first.filter((country) => rest.every((parties) => parties.includes(country)));
}

export type TreatyRefusal =
  | "already_open"
  | "already_in_force"
  | "recently_failed"
  | "prerequisites_unmet"
  | "too_few_signatories";

export function treatyRefusal(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  turn: number
): TreatyRefusal | null {
  const def = EUROPEAN_TREATIES[id];
  const record = ladder[id];
  if (record?.status === "open") return "already_open";
  if (record?.status === "in_force") return "already_in_force";
  if (record?.status === "failed" && turn - record.failedTurn! < FAILED_TREATY_RETRY_TURNS)
    return "recently_failed";
  if (!settledGroup(ladder, def, turn)) return "prerequisites_unmet";
  if (eligibleSignatories(ladder, id, turn).length < def.minimumParties)
    return "too_few_signatories";
  return null;
}

export function openTreaty(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  turn: number
): IntegrationLadder {
  if (treatyRefusal(ladder, id, turn)) return ladder;
  return {
    ...ladder,
    [id]: {
      status: "open",
      openedTurn: turn,
      parties: eligibleSignatories(ladder, id, turn),
      decisions: {},
    },
  };
}

/** Add up the decisions so far. Undecided signatories keep the treaty open. */
function resolve(def: EuropeanTreatyDef, record: TreatyRecord, turn: number): TreatyRecord {
  const approving = record.parties.filter((country) => record.decisions[country]?.approved);
  const rejecting = record.parties.filter(
    (country) => record.decisions[country]?.approved === false
  );
  const failed = { ...record, status: "failed" as const, failedTurn: turn };
  if (record.parties.length < def.minimumParties) return failed;
  if (def.approval === "unanimous" && rejecting.length > 0) return failed;
  if (record.parties.length - rejecting.length < def.minimumParties) return failed;
  if (approving.length + rejecting.length < record.parties.length) return record;
  return { ...record, status: "in_force", parties: approving, effectiveTurn: turn };
}

export function decideTreaty(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string,
  decision: TreatyDecision
): IntegrationLadder {
  const record = ladder[id];
  if (record?.status !== "open" || !record.parties.includes(countryId)) return ladder;
  const previous = record.decisions[countryId];
  if (previous && (previous.decisionId === decision.decisionId || previous.turn > decision.turn))
    return ladder;
  const decided = { ...record, decisions: { ...record.decisions, [countryId]: decision } };
  return { ...ladder, [id]: resolve(EUROPEAN_TREATIES[id], decided, decision.turn) };
}

/** Countries that may ask to join a treaty later, on either side. */
const ACCESSION_COUNTRIES: ReadonlySet<string> = new Set([
  ...COAL_STEEL_SIX,
  ...EASTERN_SEVEN,
  "UK",
  "IE",
  "SE",
  "FI",
  "AT",
  "GR",
  "TR",
  "ES",
  "YU",
]);
/** A new community settles between its own members before it takes in another. */
export const ACCESSION_SETTLED_TURNS = 96;

/**
 * What joining a treaty means for a country: that treaty and everything beneath
 * it the country does not hold yet, bottom up. Null when any of it is not in force.
 */
export function accessionPackage(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string
): EuropeanTreatyId[] | null {
  const record = ladder[id];
  if (record?.status !== "in_force") return null;
  if (record.parties.includes(countryId)) return [];
  for (const group of EUROPEAN_TREATIES[id].prerequisites) {
    const beneath = group.map((need) => accessionPackage(ladder, need, countryId));
    if (beneath.some((part) => part === null)) continue;
    const wanted = new Set([...beneath.flatMap((part) => part ?? []), id]);
    return EUROPEAN_TREATY_IDS.filter((treaty) => wanted.has(treaty));
  }
  return null;
}

/** Every member of every treaty the applicant would enter has to agree. */
export function accessionConsents(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string
): string[] {
  const entering = accessionPackage(ladder, id, countryId) ?? [];
  return [...new Set(entering.flatMap((treaty) => ladder[treaty]!.parties))].sort();
}

/** Whether a treaty of the other bloc, signed or in force, still holds this country. */
export function boundToOtherBloc(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string
): boolean {
  return EUROPEAN_TREATY_IDS.some((other) => {
    const record = ladder[other];
    return (
      EUROPEAN_TREATIES[other].bloc !== EUROPEAN_TREATIES[id].bloc &&
      record !== undefined &&
      record.status !== "failed" &&
      record.parties.includes(countryId)
    );
  });
}

export function mayApply(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string,
  turn: number
): boolean {
  const record = ladder[id];
  return (
    ACCESSION_COUNTRIES.has(countryId) &&
    record?.status === "in_force" &&
    !record.application &&
    !boundToOtherBloc(ladder, id, countryId) &&
    turn - (record.effectiveTurn ?? turn) >= ACCESSION_SETTLED_TURNS &&
    (accessionPackage(ladder, id, countryId)?.length ?? 0) > 0 &&
    !EUROPEAN_TREATY_IDS.some((other) => ladder[other]?.application?.countryId === countryId)
  );
}

export function openApplication(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string,
  turn: number
): IntegrationLadder {
  if (!mayApply(ladder, id, countryId, turn)) return ladder;
  const application = { countryId, openedTurn: turn, decisions: {} };
  return { ...ladder, [id]: { ...ladder[id]!, application } };
}

/** Settle one application: a refusal or a missed deadline ends it, full consent admits. */
function settleApplication(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  turn: number
): IntegrationLadder {
  const record = ladder[id];
  if (!record?.application) return ladder;
  const { application, ...closed } = record;
  const { countryId, decisions, openedTurn } = application;
  const entering = accessionPackage(ladder, id, countryId);
  const consents = accessionConsents(ladder, id, countryId);
  if (
    !entering?.length ||
    boundToOtherBloc(ladder, id, countryId) ||
    turn - openedTurn >= TREATY_DECISION_TURNS ||
    consents.some((member) => decisions[member]?.approved === false)
  )
    return { ...ladder, [id]: closed };
  if (!consents.every((member) => decisions[member]?.approved)) return ladder;
  const next: Partial<Record<EuropeanTreatyId, TreatyRecord>> = { ...ladder, [id]: closed };
  for (const treaty of entering) {
    const entered = next[treaty]!;
    next[treaty] = {
      ...entered,
      parties: [...entered.parties, countryId],
      joinedTurns: { ...entered.joinedTurns, [countryId]: turn },
    };
  }
  return next;
}

export function decideApplication(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  memberId: string,
  decision: TreatyDecision
): IntegrationLadder {
  const record = ladder[id];
  const application = record?.application;
  if (!application || !accessionConsents(ladder, id, application.countryId).includes(memberId))
    return ladder;
  if (application.decisions[memberId]?.decisionId === decision.decisionId) return ladder;
  const decisions = { ...application.decisions, [memberId]: decision };
  return settleApplication(
    { ...ladder, [id]: { ...record, application: { ...application, decisions } } },
    id,
    decision.turn
  );
}

/** Close treaties and applications past their deadline; a missing answer is a refusal. */
export function expireTreaties(ladder: IntegrationLadder, turn: number): IntegrationLadder {
  let next = ladder;
  for (const id of EUROPEAN_TREATY_IDS) {
    // Members may have left since they were asked, so this also settles those.
    next = settleApplication(next, id, turn);
    const record = next[id];
    if (record?.status !== "open" || turn - record.openedTurn < TREATY_DECISION_TURNS) continue;
    const decisions = { ...record.decisions };
    for (const party of record.parties) {
      decisions[party] ??= { approved: false, decisionId: `${id}:${party}:expired`, turn };
    }
    next = { ...next, [id]: resolve(EUROPEAN_TREATIES[id], { ...record, decisions }, turn) };
  }
  return next;
}

/** Every treaty beneath this one on any road up to it, itself included. */
function foundations(id: EuropeanTreatyId): Set<EuropeanTreatyId> {
  const found = new Set<EuropeanTreatyId>([id]);
  for (const need of EUROPEAN_TREATIES[id].prerequisites.flat())
    for (const below of foundations(need)) found.add(below);
  return found;
}
const CURRENCY_FOUNDATIONS = foundations("common_currency");

/** Converted money cannot be unconverted, so a currency member keeps what it rests on. */
export function boundByCurrency(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string
): boolean {
  return (
    CURRENCY_FOUNDATIONS.has(id) && treatyMembers(ladder, "common_currency").includes(countryId)
  );
}

/** Countries currently bound by a treaty in force. */
export function treatyMembers(ladder: IntegrationLadder, id: EuropeanTreatyId): readonly string[] {
  const record = ladder[id];
  return record?.status === "in_force" ? record.parties : [];
}

function stillGrounded(ladder: IntegrationLadder, id: EuropeanTreatyId, countryId: string) {
  return EUROPEAN_TREATIES[id].prerequisites.some((group) =>
    group.every(
      (need) => ladder[need]?.status === "in_force" && ladder[need].parties.includes(countryId)
    )
  );
}

/**
 * Leaving a treaty also leaves everything built on it. A treaty left with too
 * few members lapses, which can in turn bring down the ones above it.
 */
export function leaveTreaty(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string,
  turn: number
): IntegrationLadder {
  if (!ladder[id]?.parties.includes(countryId) || boundByCurrency(ladder, id, countryId))
    return ladder;
  const next: Partial<Record<EuropeanTreatyId, TreatyRecord>> = { ...ladder };
  // Treaty ids are listed bottom up, so one pass settles every dependant.
  for (const treatyId of EUROPEAN_TREATY_IDS) {
    const record = next[treatyId];
    if (!record || record.status === "failed") continue;
    const parties = record.parties.filter(
      (country) =>
        !(treatyId === id && country === countryId) && stillGrounded(next, treatyId, country)
    );
    if (parties.length === record.parties.length) continue;
    const reduced = { ...record, parties };
    const { guarantor, minimumParties } = EUROPEAN_TREATIES[treatyId];
    const abandoned = guarantor !== undefined && !parties.includes(guarantor);
    const holdsCurrency = parties.some((country) => boundByCurrency(ladder, treatyId, country));
    next[treatyId] =
      (parties.length < minimumParties || abandoned) && !holdsCurrency
        ? { ...reduced, status: "failed", failedTurn: turn }
        : record.status === "open"
          ? resolve(EUROPEAN_TREATIES[treatyId], reduced, turn)
          : reduced;
  }
  return next;
}

/** Turn each member of a treaty in force joined it. */
export function treatyJoinTurns(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId
): Map<string, number> {
  const record = ladder[id];
  return new Map(
    treatyMembers(ladder, id).map((country) => [
      country,
      record?.joinedTurns?.[country] ?? record?.effectiveTurn ?? 0,
    ])
  );
}

/** Countries that have handed a power to one bloc's treaties, with the turn each did so. */
export function poolingSince(
  ladder: IntegrationLadder,
  power: PooledPower,
  bloc: TreatyBloc
): Map<string, { treaty: EuropeanTreatyId; turn: number }> {
  const since = new Map<string, { treaty: EuropeanTreatyId; turn: number }>();
  for (const treaty of EUROPEAN_TREATY_IDS) {
    const def = EUROPEAN_TREATIES[treaty];
    if (def.bloc !== bloc || !def.powers.includes(power)) continue;
    for (const [country, turn] of treatyJoinTurns(ladder, treaty)) {
      const earlier = since.get(country);
      if (!earlier || turn < earlier.turn) since.set(country, { treaty, turn });
    }
  }
  return since;
}

export function pooledPowers(ladder: IntegrationLadder, countryId: string): PooledPower[] {
  const held = new Set<PooledPower>();
  for (const id of EUROPEAN_TREATY_IDS) {
    const record = ladder[id];
    if (record?.status !== "in_force" || !record.parties.includes(countryId)) continue;
    for (const power of EUROPEAN_TREATIES[id].powers) held.add(power);
  }
  return POOLED_POWERS.filter((power) => held.has(power));
}

/** Share of the poolable powers a country has handed over, 0 to 100. */
export function centralization(ladder: IntegrationLadder, countryId: string): number {
  return Math.round((pooledPowers(ladder, countryId).length / POOLED_POWERS.length) * 100);
}
