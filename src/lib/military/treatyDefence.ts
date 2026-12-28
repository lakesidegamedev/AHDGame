import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { ConflictDoc, TreatyEntry } from "@/lib/db/types/conflict";
import type { OrganizationMembership } from "@/lib/db/types/internationalOrganization";
import {
  getGameStateCollection,
  getOrganizationMembershipsCollection,
  getOrganizationPosturesCollection,
} from "@/lib/db/collections";
import { getConflictsCollection } from "@/lib/db/collections/conflicts";
import { resolveOrgCategory } from "@/lib/constants/orgCategory";
import {
  INTERNATIONAL_ORGANIZATIONS,
  type InternationalOrganizationId,
} from "@/lib/constants/internationalOrganizations";
import { committingPostures, mutualDefenceBasis } from "@/lib/constants/mutualDefence";
import type { MutualDefenceBasis } from "@/lib/constants/mutualDefence";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { loadOrganizationDef } from "@/lib/internationalOrganizations/service";
import { getAllCountryAccess } from "@/lib/countryAccess";
import { sharesBloc, type BlocLookup } from "@/lib/military/bloc";
import { loadMilitaryBlocRollForPreset } from "@/lib/military/blocLookup";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import {
  enactImmediateWarEntry,
  hostSideOf,
  loadCollectiveDefenseEntryBlocks,
} from "@/lib/military/warEntryPolicy";
import { readIntegrationLadder } from "@/lib/internationalOrganizations/europeanIntegration/ladderService";
import {
  TREATY_BLOCS,
  poolingSince,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import { EUROPEAN_TREATY_NAMES } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { announceTreatyEntries } from "@/lib/military/treatyEntryNotice";

/**
 * Enforced mutual defence: who an alliance drags into a war, and under which alliance.
 *
 * WHICH ORGANIZATIONS BIND is data (`mutualDefenceBasis`): the effective category's
 * `mutualDefence` switches, the organization's alert posture, and a def's
 * `standingMutualDefence` charter. Nothing here names an organization.
 *
 * WHO MARCHES is `selectTreatyDefenders`, one pure function every path shares:
 * declaration-time enrolment in `declareWar`, and `reconcileMutualDefence`, the
 * per-turn sweep that catches what a declaration cannot (a posture raised to Article 5
 * while a member is under attack, a country joining an alliance mid-war).
 *
 * DEFENSIVE ONLY: the trigger is a declaration against a member, never "a member is at
 * war", so chaining is impossible by construction. An ally pulled in to defend has not
 * declared on anybody, so it never becomes a victim whose own alliance fires.
 */
export interface TreatyDefender {
  countryId: CountryId;
  /** The alliance that binds this country to the defence. */
  organizationId: string;
  /** Its display name, so a custom alliance is not shown to players as an id. */
  organizationName: string;
  basis: MutualDefenceBasis;
}

/** One alliance that currently binds its members to mutual defence. */
export interface DefencePact {
  organizationId: string;
  organizationName: string;
  basis: MutualDefenceBasis;
  /** Every member of any kind, with the turn it joined. */
  memberJoinedTurn: Map<string, number>;
}

/** Everything eligibility needs, read once and shared across every war in a sweep. */
export interface MutualDefenceContext {
  pacts: DefencePact[];
  /** The military bloc roll: an ally sharing a bloc with the attacker stays out. */
  blocs: BlocLookup;
  /** Player-enabled countries. Only these march; a member with no government does not. */
  enabled: Set<string>;
}

/**
 * Read every alliance that binds right now, plus the bloc roll and the access table.
 *
 * Narrow by construction: only orgs with a
 * committing posture or a standing charter are loaded, so a world with no Article 5
 * posture and no Cold War blocs costs three small reads and returns no pacts.
 */
async function loadMutualDefenceContext(db: Db): Promise<MutualDefenceContext> {
  const gs = await (
    await getGameStateCollection(db)
  ).findOne(
    { _id: "current" },
    { projection: { preset: 1, coldWarEndedTurn: 1, europeanLadder: 1 } }
  );
  const preset = gs?.preset;
  const coldWarEnded = gs?.coldWarEndedTurn != null;

  const postureRows = await (
    await getOrganizationPosturesCollection(db)
  )
    .find({ posture: { $in: committingPostures() } })
    .toArray();
  const postureByOrg = new Map<string, (typeof postureRows)[number]["posture"]>(
    postureRows.map((row) => [row.organizationId, row.posture])
  );
  const chartered = Object.values(INTERNATIONAL_ORGANIZATIONS)
    .filter((def) => def.standingMutualDefence)
    .map((def) => def.id as string);
  const candidateIds = [...new Set<string>([...chartered, ...postureByOrg.keys()])];

  const bound: Array<Omit<DefencePact, "memberJoinedTurn">> = [];
  for (const organizationId of candidateIds) {
    const def = await loadOrganizationDef(db, organizationId as InternationalOrganizationId);
    if (!def) continue;
    const category = resolveOrgCategory({
      organizationId,
      category: def.category,
      preset,
      coldWarEnded,
    });
    const basis = mutualDefenceBasis({
      category,
      posture: postureByOrg.get(organizationId),
      standingMutualDefence: def.standingMutualDefence,
    });
    if (basis) bound.push({ organizationId, organizationName: def.name, basis });
  }

  const [memberships, access, roll] = await Promise.all([
    bound.length === 0
      ? Promise.resolve(
          [] as Array<Pick<OrganizationMembership, "organizationId" | "countryId" | "joinedTurn">>
        )
      : (await getOrganizationMembershipsCollection(db))
          .find({ organizationId: { $in: bound.map((p) => p.organizationId) } })
          .project<Pick<OrganizationMembership, "organizationId" | "countryId" | "joinedTurn">>({
            organizationId: 1,
            countryId: 1,
            joinedTurn: 1,
          })
          .toArray(),
    getAllCountryAccess(db),
    loadMilitaryBlocRollForPreset(db, preset ?? DEFAULT_SEED_PRESET),
  ]);

  const pacts: DefencePact[] = bound.map((pact) => ({
    ...pact,
    memberJoinedTurn: new Map(
      memberships
        .filter((m) => m.organizationId === pact.organizationId)
        .map((m) => [m.countryId as string, m.joinedTurn ?? 0])
    ),
  }));
  // A shared army is a standing pact, bound from the day it took effect.
  const ladder = readIntegrationLadder(gs);
  for (const bloc of ladder ? TREATY_BLOCS : []) {
    const sharedDefence = poolingSince(ladder!, "defence", bloc);
    if (sharedDefence.size === 0) continue;
    pacts.push({
      organizationId: bloc === "western" ? "european_defence" : "socialist_defence",
      organizationName:
        EUROPEAN_TREATY_NAMES[bloc === "western" ? "defence_community" : "socialist_commonwealth"],
      basis: "charter",
      memberJoinedTurn: new Map([...sharedDefence].map(([id, { turn }]) => [id, turn])),
    });
  }
  const enabled = new Set<string>(
    Object.entries(access)
      .filter(([, row]) => row.enabledForPlayers === true)
      .map(([id]) => id)
  );
  return { pacts, blocs: roll.blocs, enabled };
}

/**
 * Whether one alliance is bound to defend `defender` against `attackers`: the
 * defender was a member when the attack began, and no attacker is a member.
 * Shared by `selectTreatyDefenders` (who marches) and `pactEntryWarnings` (what an
 * applicant is told), so the warning can never promise a war the engine would not
 * start, or stay silent about one it would.
 */
function pactFiresFor(params: {
  pact: Pick<DefencePact, "memberJoinedTurn">;
  defender: string;
  attackers: readonly string[];
  attackedOnTurn?: number;
}): boolean {
  const { pact, defender, attackers, attackedOnTurn } = params;
  const defenderJoined = pact.memberJoinedTurn.get(defender);
  if (defenderJoined == null) return false;
  if (attackedOnTurn != null && defenderJoined > attackedOnTurn) return false;
  return !attackers.some((attacker) => pact.memberJoinedTurn.has(attacker));
}

/**
 * THE eligibility rule for treaty defenders: which countries an attack on `defender`
 * brings in, and under which alliance. Pure; the truce and existing-war checks that
 * need a database are applied by `resolveTreatyDefenders` on top of this.
 *
 * An alliance fires for the defender when the defender was a member at `attackedOnTurn`
 * (admission is not retroactive) and no attacker is a member (a war between two members
 * is a split the alliance stays out of).
 *
 * A member of a firing alliance marches unless it has no government, is the defender or
 * an attacker, is already on either war roster, is in `excluded`, or shares a military
 * bloc or binding alliance with an attacker (never march a member against its own ally).
 *
 * First alliance wins when a country is bound to the defender twice; order is pact
 * order, built-ins first, so the result is deterministic.
 */
export function selectTreatyDefenders(params: {
  context: Pick<MutualDefenceContext, "pacts" | "blocs" | "enabled">;
  defender: string;
  attackers: readonly string[];
  conflict?: Pick<ConflictDoc, "sideA" | "sideB">;
  excluded?: Iterable<string>;
  attackedOnTurn?: number;
}): TreatyDefender[] {
  const { context, defender, attackers, conflict, attackedOnTurn } = params;
  const excluded = new Set<string>([
    defender,
    ...attackers,
    ...((conflict?.sideA.countries ?? []) as string[]),
    ...((conflict?.sideB.countries ?? []) as string[]),
    ...(params.excluded ?? []),
  ]);

  const attackerPacts = context.pacts.filter((pact) =>
    attackers.some((attacker) => pact.memberJoinedTurn.has(attacker))
  );
  const alliedToAttacker = (countryId: string) =>
    attackers.some((attacker) => sharesBloc(context.blocs, countryId, attacker)) ||
    attackerPacts.some((pact) => pact.memberJoinedTurn.has(countryId));

  const out: TreatyDefender[] = [];
  const seen = new Set<string>();
  for (const pact of context.pacts) {
    if (!pactFiresFor({ pact, defender, attackers, attackedOnTurn })) continue;

    for (const countryId of pact.memberJoinedTurn.keys()) {
      if (excluded.has(countryId) || seen.has(countryId)) continue;
      if (!context.enabled.has(countryId) || !(countryId in COUNTRY_CONFIGS)) continue;
      if (alliedToAttacker(countryId)) continue;
      seen.add(countryId);
      out.push({
        countryId: countryId as CountryId,
        organizationId: pact.organizationId,
        organizationName: pact.organizationName,
        basis: pact.basis,
      });
    }
  }
  return out;
}

export interface ResolveTreatyDefendersParams {
  /** The country being declared on. Alliances are read for THIS country only. */
  defender: CountryId;
  /**
   * Who the defender is fighting. At a declaration, the declarer (plus its side, when
   * it is joining a war already being fought). Always excluded from the result.
   */
  attackers: CountryId[];
  /** The live conflict being joined, when there is one. Its rosters are skipped. */
  conflict?: Pick<ConflictDoc, "_id" | "sideA" | "sideB">;
  /** Turn of the attack, for the truce check and the membership-at-attack rule. */
  currentTurn: number;
  /** When the attack on the defender began. Defaults to `currentTurn`. */
  attackedOnTurn?: number;
  /** Countries that must not be enrolled for reasons the caller knows. */
  excluded?: Iterable<string>;
  /** A context already loaded for this sweep; read fresh when absent. */
  context?: MutualDefenceContext | null;
}

/**
 * `selectTreatyDefenders`, then the two database-backed bars, shared with the bloc
 * conflict-entry resolution through `loadCollectiveDefenseEntryBlocks`:
 *
 * - ONE war at a time between the same pair. An ally already fighting an attacker in
 *   some other war is honouring the treaty on that front; enrolling it here would open
 *   a second live war between the same two countries.
 * - A truce is a hard bar on re-opening a war, and it binds the treaty too. Release
 *   grants a departing ally exactly such a truce; without this an aggressor could
 *   re-declare on the same member and drag the released ally straight back in.
 */
export async function resolveTreatyDefenders(
  db: Db,
  params: ResolveTreatyDefendersParams
): Promise<TreatyDefender[]> {
  const context =
    params.context === undefined ? await loadMutualDefenceContext(db) : params.context;
  if (!context || context.pacts.length === 0) return [];

  const candidates = selectTreatyDefenders({
    context,
    defender: params.defender,
    attackers: params.attackers,
    conflict: params.conflict,
    excluded: params.excluded,
    attackedOnTurn: params.attackedOnTurn ?? params.currentTurn,
  });
  if (candidates.length === 0) return [];

  const blocked = await loadCollectiveDefenseEntryBlocks({
    db,
    conflict: params.conflict,
    candidates: candidates.map((c) => c.countryId),
    opponents: params.attackers.filter((id) => id in COUNTRY_CONFIGS),
    currentTurn: params.currentTurn,
  });
  return candidates.filter((c) => !blocked.has(c.countryId));
}

/** Stamp the resolver's output with who it came for and when. */
export function toTreatyEntries(
  defenders: TreatyDefender[],
  defending: CountryId,
  joinedTurn: number
): TreatyEntry[] {
  return defenders.map((d) => ({
    countryId: d.countryId,
    organizationId: d.organizationId,
    organizationName: d.organizationName,
    basis: d.basis,
    defending,
    joinedTurn,
  }));
}

/**
 * When the attack on a war's defending side began: the latest attacker's entry.
 *
 * The latest, not the earliest, because a declaration into a war already being fought
 * is a fresh attack on the defender. A member that was in the alliance for that one
 * was attacked as a member, even if an earlier attacker came before it joined.
 */
export function attackedOnTurnOf(
  conflict: Pick<ConflictDoc, "startTurn" | "joinTurns">,
  attackers: readonly string[]
): number {
  let latest = conflict.startTurn;
  for (const attacker of attackers) {
    const joined = conflict.joinTurns?.find((entry) => entry.countryId === attacker)?.turn;
    if (joined != null && joined > latest) latest = joined;
  }
  return latest;
}

/** One live declared war, seen from the side that was declared on. */
export interface DeclaredWarFront {
  conflict: ConflictDoc;
  /** The host's roster: the side allies join. */
  side: "A" | "B";
  /** Host entities on that roster: the members a pact can be called to defend. */
  hosts: CountryId[];
  /** The opposing roster, modelled countries only. */
  attackers: CountryId[];
  attackedOnTurn: number;
}

/**
 * Every live war a declaration opened, with its defended hosts and attackers. The
 * single scope both the reconciliation and the admission warning read: wars a
 * declaration opened (`createdBy: "player"`), interstate, not concluded, with the
 * host on a roster and at least one modelled attacker.
 */
async function loadDeclaredWarFronts(db: Db): Promise<DeclaredWarFront[]> {
  const conflicts = (await getConflictsCollection(db)
    .find({
      createdBy: "player",
      type: "interstate",
      status: { $nin: ["resolved", "terms_pending"] },
    })
    .toArray()) as ConflictDoc[];
  const fronts: DeclaredWarFront[] = [];
  for (const conflict of conflicts) {
    if (isConflictConcluded(conflict.status)) continue;
    const side = hostSideOf(conflict);
    if (!side) continue;
    const roster = (side === "A" ? conflict.sideA.countries : conflict.sideB.countries) as string[];
    const attackers = (side === "A" ? conflict.sideB.countries : conflict.sideA.countries).filter(
      (id): id is CountryId => id in COUNTRY_CONFIGS
    );
    if (attackers.length === 0) continue;
    const hosts = (conflict.hostEntities ?? [conflict.hostCountry]).filter((id): id is CountryId =>
      roster.includes(id)
    );
    if (hosts.length === 0) continue;
    fronts.push({
      conflict,
      side,
      hosts,
      attackers,
      attackedOnTurn: attackedOnTurnOf(conflict, attackers),
    });
  }
  return fronts;
}

/** A war a binding alliance is defending right now, as an applicant should hear it. */
export interface PactEntryWarning {
  organizationId: string;
  conflictId: string;
  /** Public number, for the /world/conflicts/<n> link. */
  conflictNumber?: number;
  conflictName: string;
  defendingCountryId: CountryId;
}

/**
 * For each binding alliance, the live declared wars in which one of its members is
 * the declared-on host and the alliance fires (`pactFiresFor`). A country that joins
 * such an alliance is enrolled in that war by the next reconciliation, so the
 * application and the admission vote must say so.
 *
 * Applicant-agnostic on purpose: the payload is world-wide, and the per-country bars
 * (truce, a shared bloc or alliance with the attacker) are stated in the copy rather
 * than computed for every possible applicant.
 */
export function pactEntryWarnings(
  context: Pick<MutualDefenceContext, "pacts">,
  fronts: DeclaredWarFront[]
): Map<string, PactEntryWarning[]> {
  const out = new Map<string, PactEntryWarning[]>();
  for (const pact of context.pacts) {
    const warnings: PactEntryWarning[] = [];
    for (const front of fronts) {
      for (const defender of front.hosts) {
        if (
          !pactFiresFor({
            pact,
            defender,
            attackers: front.attackers,
            attackedOnTurn: front.attackedOnTurn,
          })
        ) {
          continue;
        }
        warnings.push({
          organizationId: pact.organizationId,
          conflictId: front.conflict._id,
          ...(front.conflict.conflictId != null
            ? { conflictNumber: front.conflict.conflictId }
            : {}),
          conflictName: front.conflict.name,
          defendingCountryId: defender,
        });
      }
    }
    if (warnings.length > 0) out.set(pact.organizationId, warnings);
  }
  return out;
}

/** Read side of `pactEntryWarnings`: one context read, one conflicts read. */
export async function loadPactEntryWarnings(db: Db): Promise<Map<string, PactEntryWarning[]>> {
  const context = await loadMutualDefenceContext(db);
  if (context.pacts.length === 0) return new Map();
  return pactEntryWarnings(context, await loadDeclaredWarFronts(db));
}

export interface MutualDefenceReconcileResult {
  conflictsChecked: number;
  entered: number;
}

/**
 * Per-turn sweep: bring every live declared war into line with the alliances
 * as they stand now. Idempotent: an ally already on a roster is skipped.
 *
 * Needed because declaration-time enrolment cannot see later changes: a
 * posture raised to Article 5 after the declaration, or a country joining the
 * defender's alliance mid-war, changes who is bound.
 *
 * Scope:
 * - wars a declaration opened (`createdBy: "player"`), interstate, not concluded;
 * - defended members are the war's host entities on the host's roster; allies
 *   join that roster only;
 * - a country that already left this war is not pulled back in.
 *
 * Enters through `enactImmediateWarEntry`, the same primitive as the bloc
 * collective-defence resolution, so an ally gets the same consequences as any
 * defensive entry: roster and `joinTurns` stamp, reserve commitment, treaty entry.
 */
export async function reconcileMutualDefence(
  db: Db,
  currentTurn: number
): Promise<MutualDefenceReconcileResult> {
  const context = await loadMutualDefenceContext(db);
  if (context.pacts.length === 0) return { conflictsChecked: 0, entered: 0 };

  const fronts = await loadDeclaredWarFronts(db);

  let entered = 0;
  for (const { conflict, side, hosts, attackers, attackedOnTurn } of fronts) {
    const everIn = new Set<string>([
      ...(conflict.joinTurns ?? []).map((entry) => entry.countryId),
      ...(conflict.treatyEntries ?? []).map((entry) => entry.countryId),
    ]);

    const entries: TreatyEntry[] = [];
    for (const defender of hosts) {
      const defenders = await resolveTreatyDefenders(db, {
        defender,
        attackers,
        conflict,
        currentTurn,
        attackedOnTurn,
        excluded: everIn,
        context,
      });
      for (const d of defenders) {
        await enactImmediateWarEntry({
          db,
          conflict,
          countryId: d.countryId,
          side,
          organizationId: d.organizationId,
          currentTurn,
          stake: "collective_defense",
          defendingCountryId: defender,
          organizationName: d.organizationName,
          basis: d.basis,
        });
        everIn.add(d.countryId);
        entries.push(...toTreatyEntries([d], defender, currentTurn));
      }
    }
    entered += entries.length;
    await announceTreatyEntries(db, entries, conflict.name, currentTurn);
  }
  return { conflictsChecked: fronts.length, entered };
}
