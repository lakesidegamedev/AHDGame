// Turn-processor step: resolve declared offensives on the tick.
// For each pending declaration made on an EARLIER turn (the defender's window),
// resolve the declarer's forces against the target's real units at the theater,
// persist per-unit outcomes to BOTH nations, record a report, and mark it resolved.
// The winner then pushes the conflict's front line toward the loser's pole; a front
// driven all the way ends the war. An unopposed offensive walks forward unopposed.
// Deterministic — seeded by declaration id + turn.
import type { AnyBulkWriteOperation, ClientSession, Db } from "mongodb";
import { getMilitaryUnitsCollection } from "@/lib/db/collections/militaryUnits";
import { getCharacterGeneralsCollection } from "@/lib/db/collections/characterGenerals";
import { levelGeneral } from "@/lib/military/generals";
import {
  getBattleDeclarationsCollection,
  listPendingDeclarations,
} from "@/lib/db/collections/battleDeclarations";
import { getBattleReportsCollection } from "@/lib/db/collections/battleReports";
import type { BattleDeclarationDoc } from "@/lib/db/types/battleDeclaration";
import type { CountryId } from "@/lib/constants/countries";
import {
  applyOutcome,
  contingentsOf,
  resolvePvpBattle,
  hashStr,
  type BattleContext,
  type BattleResult,
  type BattleSide,
  type SideOutcome,
} from "@/lib/military/battle";
import { buildCoalitionSide } from "@/lib/military/battleSides";
import { loadMilitaryBlocs } from "@/lib/military/blocLookup";
import { mergeOffensives, autoJoinersAtFront } from "@/lib/military/coalition";
import { joinSide } from "@/lib/military/joinSide";
import { isFactionEntity } from "@/lib/military/factionEntity";
import { resolveDefendingSides } from "@/lib/military/defendingSides";
import { buildFactionSide } from "@/lib/military/factionSide";
import type { Front } from "@/lib/military/combat";
import { getConflict, getConflictsCollection } from "@/lib/db/collections/conflicts";
import { conflictToFront } from "@/lib/military/createConflict";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import { frontSupportFor } from "@/lib/navair/frontSupport";
import { loadNavairChannels } from "@/lib/db/collections/navairChannels";
import type { NavairUnit } from "@/lib/navair/types";
import { loadOffensiveOptInSources, offensiveOptInsAtFront } from "@/lib/military/offensiveOptIns";
import { OCCUPATION } from "@/lib/military/config";
import {
  frontProgress,
  occupationShift,
  derivedSupplies,
  hostSideOf,
  type Side,
} from "@/lib/military/occupation";
import { nextControlSample } from "@/lib/military/warApproval";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import { eligiblePoleVictor } from "@/lib/military/rules/warResolution";
import { finalizePoleVictory } from "@/lib/military/finalizePoleVictory";
import { compareBattleUnits } from "@/lib/military/rules/battleOrder";
import { runWithOptionalTransaction } from "@/lib/db/runWithOptionalTransaction";
import {
  occupationPoleVictor,
  signedOccupationShift,
  signedPoleSide,
  signedToLegacyControl,
  summarizeSignedFront,
  toSignedControl,
} from "@/lib/military/rules/signedOccupation";
import { stepOccupationResistance } from "@/lib/military/rules/occupationResistance";
import {
  resolveSideFrontOrderModifier,
  resolveStrategicMissionEffect,
  shiftAllFronts,
  weightedConflictControl,
} from "@/lib/military/rules/theaterFronts";
import { resolveTacticMatchup } from "@/lib/military/rules/commanderTactics";

function persistBattleResult<T>(body: (session?: ClientSession) => Promise<T>): Promise<T> {
  return runWithOptionalTransaction(
    (session) => body(session),
    () => body()
  );
}

/**
 * Apply a side's outcome to its live units + the generals who led them.
 *
 * Returns the units as this battle left them, so a caller resolving more than one
 * engagement in a tick can fight the next from the survivors. The unit write is an
 * absolute `$set` of `personnel`/`readiness`/`equipment`, not an increment, so a
 * second engagement built from the pre-tick roster does not merely ignore the first
 * one's losses — it writes them back out of existence.
 */
/**
 * The faction's own dead out of a defending side's outcome.
 *
 * `SideOutcome.loss` is the whole DEFENDING SIDE's total. When a real nation defends
 * alongside the faction, charging all of it to `tokenStrength` ground the token force
 * down by its ally's casualties as well as its own — a proxy force that evaporated at
 * a rate nothing on the front could account for.
 *
 * `contingentsOf` covers the pre-coalition case on its own: those outcomes name one
 * country per side, so a side that IS the faction yields its whole loss and a side
 * that is not yields no entry for it.
 */
export function factionLoss(defender: SideOutcome, factionCountry: string): number {
  const own = contingentsOf(defender).find((c) => c.country === factionCountry);
  // No entry means the faction took no part in this engagement. Charge it nothing —
  // falling through to the side total here would bill it for its allies' dead, which
  // is the whole bug this function exists to prevent.
  return own ? Math.max(0, Math.round(own.loss)) : 0;
}

async function persistSide(
  db: Db,
  side: BattleSide,
  outcome: SideOutcome,
  sideWon: boolean,
  session?: ClientSession
): Promise<BattleSide["units"]> {
  const ctx: BattleContext = {
    units: side.units,
    positions: side.positions,
    assignments: side.assignments,
    generalsById: side.generalsById,
    natMods: side.natMods,
    countryScale: side.countryScale,
    side: side.side,
    fronts: side.fronts,
  };
  // applyOutcome reads only `unitResults` + `win`; it returns the mutated units
  // (casualties/readiness/xp/veterancy) and the XP each general earned.
  const pseudo = { unitResults: outcome.unitResults, win: sideWon } as BattleResult;
  const { units, generalXp } = applyOutcome(ctx, pseudo);

  const fought = new Set(outcome.unitResults.map((r) => r.id));
  // Battle never rearranges the command structure: a unit keeps its general and its
  // front no matter how badly it is mauled. A hollowed-out formation is simply weak —
  // combat power scales linearly with personnel — and rebuilds in place via the
  // per-turn reinforcement flow.
  const ops = units
    .filter((u) => fought.has(String(u._id)))
    .map((u) => ({
      updateOne: {
        filter: { _id: u._id, countryId: side.country as CountryId },
        update: {
          $set: {
            personnel: u.personnel,
            readiness: u.readiness,
            // Materiel destroyed in the fighting. Without this the loss `applyOutcome`
            // computed would be discarded on write and a war would cost a nation men but
            // not a single tank — the drain the arsenal exists to be refilled against.
            equipment: u.equipment,
            xp: u.xp,
            vet: u.vet,
          },
        },
      },
    }));
  if (ops.length) {
    await getMilitaryUnitsCollection(db).bulkWrite(ops, session ? { session } : undefined);
  }

  // Generals level on their own profile (characterGenerals), the single source of
  // truth for their stats. Generals who led units at this front earn, and so does the
  // Theater Commander who directed it — at a share, and whether or not they led any.
  const genOps = Object.entries(generalXp)
    .map(([characterId, xp]) => {
      const current = side.generalsById[characterId];
      if (!current) return null;
      return {
        updateOne: {
          filter: { characterId },
          update: { $set: { general: levelGeneral(current, xp) } },
        },
      };
    })
    .filter((op): op is NonNullable<typeof op> => op !== null);
  if (genOps.length) {
    await getCharacterGeneralsCollection(db).bulkWrite(genOps, session ? { session } : undefined);
  }
  return units;
}

async function mark(
  db: Db,
  decl: BattleDeclarationDoc,
  status: "resolved" | "fizzled",
  resolvedTurn: number,
  session?: ClientSession
) {
  const declarations = getBattleDeclarationsCollection(db);
  const filter = { _id: decl._id };
  const update = { $set: { status, resolvedTurn } };
  if (session) await declarations.updateOne(filter, update, { session });
  else await declarations.updateOne(filter, update);
}

/** Enrol a country on the side it fought for, so later turns resolve by roster. */
/**
 * Move the front after an engagement: shift `control`, re-derive both supplies
 * from the front's displacement, track the winding-down threshold, and stand
 * the conflict down at a pole. Returns the resulting `control` (unchanged when
 * nothing moved) and whether this engagement ended the war.
 *
 * `standDown` is reported rather than read back off `conflict.status` because
 * the caller has already narrowed that field, so the compiler cannot see this
 * function widens it again.
 *
 * Mutates the in-memory `conflict`, exactly as `joinSide` mutates the roster,
 * so the rest of the tick sees a consistent document. Load-bearing: a tick can
 * resolve SEVERAL offensives at one front, and without the write-back each one
 * shifted from the tick's opening `control`, so a front fought over twice moved
 * as if once.
 */
async function applyOccupation(
  db: Db,
  conflict: ConflictDoc,
  winner: Side,
  margin: number,
  loserRetreated: boolean,
  currentTurn: number,
  session?: ClientSession,
  opts?: { frontId?: string; resistancePenalty?: number; advanceMult?: number }
): Promise<{ control: number; signedControl: number; poleVictor: Side | null }> {
  const hostSide =
    conflict.type === "interstate"
      ? hostSideOf(conflict.hostCountry, conflict.sideA, conflict.sideB)
      : undefined;
  const isSigned = conflict.occupationScale === "signed_100";
  const scaledMargin =
    opts?.advanceMult != null && Number.isFinite(opts.advanceMult)
      ? margin * Math.max(0.5, Math.min(1.5, opts.advanceMult))
      : margin;
  const prevSigned = toSignedControl({
    occupationScale: conflict.occupationScale,
    signedControl: conflict.signedControl,
    control: conflict.control,
    hostSide,
  });

  let nextSigned = prevSigned;
  let control = conflict.control;
  let nextFronts = conflict.fronts;

  if (isSigned) {
    if (opts?.frontId && conflict.fronts?.length) {
      const idx = conflict.fronts.findIndex((f) => f.id === opts.frontId);
      if (idx >= 0) {
        const targetFront = conflict.fronts[idx];
        const shifted = signedOccupationShift({
          signedControl: targetFront.control,
          winner,
          margin: scaledMargin,
          loserRetreated,
          turnsElapsed: currentTurn - conflict.startTurn,
          resistancePenalty: opts?.resistancePenalty,
        });
        nextFronts = conflict.fronts.map((f, i) => (i === idx ? { ...f, control: shifted } : f));
        nextSigned = weightedConflictControl(nextFronts);
      } else {
        nextSigned = signedOccupationShift({
          signedControl: prevSigned,
          winner,
          margin: scaledMargin,
          loserRetreated,
          turnsElapsed: currentTurn - conflict.startTurn,
          resistancePenalty: opts?.resistancePenalty,
        });
      }
    } else {
      nextSigned = signedOccupationShift({
        signedControl: prevSigned,
        winner,
        margin: scaledMargin,
        loserRetreated,
        turnsElapsed: currentTurn - conflict.startTurn,
        resistancePenalty: opts?.resistancePenalty,
      });
      if (conflict.fronts?.length) {
        nextFronts = shiftAllFronts(conflict.fronts, nextSigned - prevSigned, true);
        nextSigned = weightedConflictControl(nextFronts);
      }
    }
    control = signedToLegacyControl(nextSigned, hostSide);
  } else {
    control = occupationShift({
      control: conflict.control,
      winner,
      margin: scaledMargin,
      loserRetreated,
      turnsElapsed: currentTurn - conflict.startTurn,
      hostSide,
    });
    nextSigned = toSignedControl({ control, hostSide });
    if (opts?.frontId && conflict.fronts?.length) {
      const idx = conflict.fronts.findIndex((f) => f.id === opts.frontId);
      if (idx >= 0) {
        nextFronts = conflict.fronts.map((f, i) => (i === idx ? { ...f, control } : f));
        control = weightedConflictControl(nextFronts);
        nextSigned = toSignedControl({ control, hostSide });
      }
    } else if (conflict.fronts?.length) {
      nextFronts = shiftAllFronts(conflict.fronts, control - conflict.control, false);
      control = weightedConflictControl(nextFronts);
      nextSigned = toSignedControl({ control, hostSide });
    }
  }

  // Age out the war-approval momentum sample BEFORE the no-move early return.
  // A front that stops moving must still let its sample expire, or the next
  // advance is measured against a reading from arbitrarily long ago and diluted
  // to nothing. Written on its own so the no-move path costs one small update
  // and nothing else.
  const sample = nextControlSample(conflict.controlSample, currentTurn, conflict.control);
  if (sample) {
    conflict.controlSample = sample;
    await getConflictsCollection(db).updateOne(
      { _id: conflict._id },
      { $set: { controlSample: sample } },
      session ? { session } : undefined
    );
  }

  if (control === conflict.control && nextSigned === prevSigned) {
    return { control: conflict.control, signedControl: prevSigned, poleVictor: null };
  }

  // Pin the front's starting line and supply baselines on the first write. A conflict
  // document predating these fields would otherwise re-derive supply off its own
  // already-penalised live values, turning the derivation into an accumulation.
  const controlStart = conflict.controlStart ?? conflict.control;
  const supplyBaseA = conflict.supplyBaseA ?? conflict.supplyA;
  const supplyBaseB = conflict.supplyBaseB ?? conflict.supplyB;

  const moved = { ...conflict, control, controlStart, supplyBaseA, supplyBaseB };
  const { supplyA, supplyB } = derivedSupplies(moved);

  const deep = isSigned
    ? Math.abs(nextSigned) / 100 >= OCCUPATION.deepPushDepth
    : frontProgress(control, controlStart) >= OCCUPATION.deepPushDepth;
  const tracksDepth = conflict.status === "active" || conflict.status === "winding_down";
  const status = deep ? ("winding_down" as const) : ("active" as const);

  const poleSide: Side | null = isSigned
    ? signedPoleSide(nextSigned)
    : control === 0
      ? "A"
      : control === 100
        ? "B"
        : null;
  const atPole = poleSide !== null;
  const poleFields: Partial<Pick<ConflictDoc, "poleSide" | "poleSinceTurn">> = atPole
    ? conflict.poleSide === poleSide
      ? {}
      : { poleSide, poleSinceTurn: currentTurn }
    : { poleSide: null, poleSinceTurn: null };

  await getConflictsCollection(db).updateOne(
    { _id: conflict._id },
    {
      $set: {
        control,
        ...(isSigned ? { signedControl: nextSigned } : {}),
        ...(nextFronts ? { fronts: nextFronts } : {}),
        controlStart,
        supplyA,
        supplyB,
        supplyBaseA,
        supplyBaseB,
        ...(tracksDepth && { status }),
        ...poleFields,
      },
    },
    session ? { session } : undefined
  );

  conflict.control = control;
  if (isSigned) conflict.signedControl = nextSigned;
  if (nextFronts) conflict.fronts = nextFronts;
  conflict.controlStart = controlStart;
  conflict.supplyA = supplyA;
  conflict.supplyB = supplyB;
  conflict.supplyBaseA = supplyBaseA;
  conflict.supplyBaseB = supplyBaseB;
  if (tracksDepth) conflict.status = status;
  Object.assign(conflict, poleFields);

  const victor = isSigned
    ? occupationPoleVictor({ ...conflict, currentTurn })
    : eligiblePoleVictor({ ...conflict, currentTurn });
  return { control, signedControl: nextSigned, poleVictor: victor };
}

function transactionConflict(conflict: ConflictDoc): ConflictDoc {
  return {
    ...conflict,
    sideA: { ...conflict.sideA, countries: [...conflict.sideA.countries] },
    sideB: { ...conflict.sideB, countries: [...conflict.sideB.countries] },
  };
}

async function finalizeCommittedPole(
  db: Db,
  conflict: ConflictDoc,
  victor: Side | null,
  currentTurn: number
): Promise<boolean> {
  if (!victor) return false;
  const finalStatus = await finalizePoleVictory(db, conflict, victor, currentTurn);
  if (finalStatus) conflict.status = finalStatus;
  // A lost claim means another turn runner already finalized the same pole. Stop
  // this runner's remaining offensives too; the war is over in either case.
  return true;
}

export async function resolveBattleDeclarations(
  db: Db,
  currentTurn: number
): Promise<{ resolved: number; fizzled: number }> {
  const pending = await listPendingDeclarations(db);
  let resolved = 0;
  let fizzled = 0;
  // Most ticks have no offensives filed at all; the bloc roll below costs two reads,
  // so do not pay for them on a quiet turn.
  if (pending.length === 0) return { resolved, fizzled };

  // The era's bloc roll, read ONCE for the whole tick. Every conflict resolved here
  // places its outsiders against the same roll, and a per-conflict read would be the
  // global lookup this replaced in a new costume.
  const blocs = await loadMilitaryBlocs(db);

  // Naval and air state, read ONCE for the whole tick for the same reason as the bloc
  // roll above. Every front resolved here reads the same dispositions, and a per battle
  // load would be hundreds of round trips inside a phase that already has a turn time
  // budget. `navairOperations` wrote this earlier in the same turn.
  const navairChannels = await loadNavairChannels(db);
  const navairUnits = await getMilitaryUnitsCollection(db)
    .find<NavairUnit>({ domain: { $in: ["naval", "air"] } })
    .toArray();

  // Who fights an offensive here without declaring one: player standing orders, plus
  // the countries the NPP join switch opts in wholesale. Read ONCE for the whole tick
  // for the same reason as the bloc roll above — neither answer can change between
  // fronts, and a per-front read would be a query per theatre inside a phase that
  // already has a turn time budget. The same loader answers the cabinet forecast, so
  // a prediction cannot disagree with the roster that then fights.
  const optInSources = await loadOffensiveOptInSources(db);

  // Group by front so each conflict document is loaded once no matter how many
  // allies declared against it.
  const byTheater = new Map<string, BattleDeclarationDoc[]>();
  for (const d of pending) {
    const list = byTheater.get(d.theaterId) ?? [];
    list.push(d);
    byTheater.set(d.theaterId, list);
  }

  const occupationWrites: AnyBulkWriteOperation<ConflictDoc>[] = [];

  for (const [theaterId, decls] of byTheater) {
    // The conflict must still be live. `getConflict` returns concluded documents
    // too, so without the status check a stale declaration would keep fighting a war
    // that is already over. `isConflictConcluded` rather than a bare "resolved"
    // check: a war awaiting terms has already stood its rosters down, and an
    // offensive queued against it would fight with troops that have gone home.
    const conflict = await getConflict(db, theaterId);
    const eligible = decls.filter((d) => d.declaredTurn < currentTurn);
    if (!conflict || isConflictConcluded(conflict.status)) {
      for (const d of eligible) {
        await mark(db, d, "fizzled", currentTurn);
        fizzled++;
      }
      continue;
    }

    const offensives = mergeOffensives(conflict, decls, currentTurn, blocs);
    // Anything eligible that no offensive claimed could not be resolved to opposing
    // sides, so it fizzles rather than sitting pending forever.
    const claimed = new Set(offensives.flatMap((o) => o.declarations.map((d) => String(d._id))));
    for (const d of eligible) {
      if (claimed.has(String(d._id))) continue;
      await mark(db, d, "fizzled", currentTurn);
      fizzled++;
    }

    const fronts: Record<string, Front> = { [theaterId]: conflictToFront(conflict) };
    const unitsCol = getMilitaryUnitsCollection(db);
    // One query for the whole front. Every belligerent's units are here, and both
    // coalitions are cut from it — a query per contingent would scale with allies.
    const atFront = (await unitsCol.find({ theaterId }).toArray())
      .filter((u) => u.readyAtTurn == null || u.readyAtTurn <= currentTurn)
      .sort(compareBattleUnits);
    // Two views of the same force, and they diverge once the first offensive of the
    // tick is fought. `atFront` stays the opening ROSTER — who was here, which is all
    // `resolveDefendingSides` asks of it, and `countryId`/`theaterId` do not change in
    // battle. `unitsByCountry` is the LIVE pool each offensive builds its sides from,
    // and every battle replaces a contingent's entry with its survivors. Read strength
    // from the map, never from `atFront`.
    const unitsByCountry = new Map<string, typeof atFront>();
    for (const u of atFront) {
      const list = unitsByCountry.get(u.countryId) ?? [];
      list.push(u);
      unitsByCountry.set(u.countryId, list);
    }

    // Allies who fight in an offensive here without declaring one of their own. Cut
    // from the tick-wide sources, because the set cannot change between offensives
    // inside a tick.
    const optedIn = offensiveOptInsAtFront(optInSources, conflict, theaterId);
    if (optedIn.size > 0) {
      for (const off of offensives) {
        // A matchup that resolves to no side enrols nobody -- the same rule that stops
        // it moving ground. Auto-join must not become the way around that.
        if (!off.side) continue;
        for (const c of autoJoinersAtFront(
          conflict,
          atFront,
          theaterId,
          off.side,
          blocs,
          optedIn
        )) {
          if (!off.attackers.includes(c)) off.attackers.push(c);
        }
        // Re-apply `mergeOffensives`' ordering. Auto-joiners arrive in whatever order
        // Mongo returned the theatre states, and the roster is written into the battle
        // report, so leaving it unsorted would make the report vary between ticks on
        // identical input.
        const lead = off.principal.declarerCountry;
        off.attackers = [lead, ...off.attackers.filter((c) => c !== lead).sort()];
      }
    }

    // Step active partisan resistance once per conflict per turn when supported.
    let activeResistanceStep: ReturnType<typeof stepOccupationResistance> | null = null;
    if (
      conflict.type === "interstate" &&
      (conflict.occupationScale === "signed_100" || conflict.occupationState != null) &&
      conflict.occupationState?.lastStepTurn !== currentTurn
    ) {
      const hostSide = hostSideOf(conflict.hostCountry, conflict.sideA, conflict.sideB);
      const signedNow = toSignedControl({
        occupationScale: conflict.occupationScale,
        signedControl: conflict.signedControl,
        control: conflict.control,
        hostSide,
      });
      const summary = summarizeSignedFront(signedNow);
      const rearGarrisonCount = (conflict.fronts ?? []).reduce((acc, f) => {
        const occupier = summary.invadingSide;
        const orders = occupier ? f.frontOrders?.[occupier] : undefined;
        return (
          acc + (orders ? Object.values(orders).filter((o) => o === "rear_garrison").length : 0)
        );
      }, 0);
      activeResistanceStep = stepOccupationResistance({
        current: conflict.occupationState,
        depthPct: summary.depthPct,
        occupiedSide: summary.occupiedSide,
        currentTurn,
        frontSuppressionMult: rearGarrisonCount > 0 ? 1.5 : 1,
      });
      conflict.occupationState = activeResistanceStep.nextState;
      const prunedPenalties = (conflict.activeStrategicPenalties ?? []).filter(
        (p) => p.expiresTurn > currentTurn
      );
      conflict.activeStrategicPenalties = prunedPenalties;
      occupationWrites.push({
        updateOne: {
          filter: { _id: conflict._id },
          update: {
            $set: {
              occupationState: activeResistanceStep.nextState,
              activeStrategicPenalties: prunedPenalties,
            },
          },
        },
      });
    }

    // Set once an offensive drives the front to a pole and ends the war, which can
    // happen partway through a tick that has more offensives queued behind it.
    let standDown = false;

    for (const off of offensives) {
      // Everything still queued after that fizzles: `resolveConflict` has already
      // walked every belligerent out of the theater, so there is no army left here to
      // fight with, and the war it was declared against is over.
      if (standDown) {
        for (const d of off.declarations) await mark(db, d, "fizzled", currentTurn);
        fizzled++;
        continue;
      }
      const principal = off.principal;
      // A resolvable offensive pools every ally defending that side. An unresolvable
      // one has no sides to pool, so it fights the named target alone and moves no
      // ground — the long-standing behaviour for a matchup that cannot be placed.
      // Both arms go through the shared helper — the `length === 0` walkover test
      // below is the same question the forecast asks, and a second copy of it is how
      // a forecast comes to disagree with the outcome it predicts.
      const defending = resolveDefendingSides({
        conflict,
        atFront,
        theaterId,
        enemySide: off.enemySide,
        blocs,
        namedTarget: principal.targetCountry,
        unitsByCountry,
      });
      const defenders = defending.defenderCountries;

      // Each side fights on its own derived supply — occupation degrades whoever is
      // being pushed back. An unplaced side fights at neutral supply.
      const supplyFor = (side: Side | null) =>
        side === "A" ? conflict.supplyA : side === "B" ? conflict.supplyB : undefined;

      if (defending.unopposed) {
        // Nobody home: the offensive walks forward. Without this, a nation that never
        // deploys anything is permanently immune to invasion.
        const walkoverBefore = conflict.control;
        let walkoverAfter = walkoverBefore;
        if (off.side) {
          for (const c of off.attackers) await joinSide(db, conflict, c, off.side, currentTurn);
          const committed = await persistBattleResult(async (session) => {
            const workingConflict = transactionConflict(conflict);
            const occupied = await applyOccupation(
              db,
              workingConflict,
              off.side!,
              OCCUPATION.decisiveMargin,
              false,
              currentTurn,
              session
            );
            const advanced = occupied.control !== walkoverBefore;
            await getBattleReportsCollection(db).insertOne(
              {
                theaterId,
                declarerCountry: principal.declarerCountry,
                targetCountry: principal.targetCountry,
                attackers: off.attackers,
                defenders: [],
                turn: currentTurn,
                result: null,
                noContact: true,
                unopposedAdvance: advanced,
                controlBefore: walkoverBefore,
                controlAfter: occupied.control,
              } as never,
              { session }
            );
            for (const d of off.declarations) {
              await mark(db, d, advanced ? "resolved" : "fizzled", currentTurn, session);
            }
            return { workingConflict, occupied };
          });
          Object.assign(conflict, committed.workingConflict);
          walkoverAfter = committed.occupied.control;
          standDown = await finalizeCommittedPole(
            db,
            conflict,
            committed.occupied.poleVictor,
            currentTurn
          );
        } else {
          await persistBattleResult(async (session) => {
            await getBattleReportsCollection(db).insertOne(
              {
                theaterId,
                declarerCountry: principal.declarerCountry,
                targetCountry: principal.targetCountry,
                attackers: off.attackers,
                defenders: [],
                turn: currentTurn,
                result: null,
                noContact: true,
                unopposedAdvance: false,
                controlBefore: walkoverBefore,
                controlAfter: walkoverBefore,
              } as never,
              { session }
            );
            for (const d of off.declarations) {
              await mark(db, d, "fizzled", currentTurn, session);
            }
          });
        }
        const advanced = walkoverAfter !== walkoverBefore;
        if (advanced) resolved++;
        else fizzled++;
        continue;
      }

      // Enrol every belligerent BEFORE resolution, so the roster the report is
      // written against matches the army that actually fought. An unplaced matchup
      // enrols nobody: there is no side to enrol them onto.
      if (off.side && off.enemySide) {
        for (const c of off.attackers) await joinSide(db, conflict, c, off.side, currentTurn);
        for (const c of defenders) {
          // A faction is never enrolled into a roster: it IS the side, named by
          // `factionEntity`. Writing it into `sideX.countries` would list North
          // Vietnam as a member country of its own side, and would put a
          // non-CountryId into a field every belligerent list reads as one.
          if (isFactionEntity(conflict, c)) continue;
          await joinSide(db, conflict, c as CountryId, off.enemySide, currentTurn);
        }
      }

      const [attackerSides, defenderSides] = await Promise.all([
        buildCoalitionSide(
          db,
          off.attackers,
          unitsByCountry,
          fronts,
          supplyFor(off.side),
          off.side ?? undefined
        ),
        buildCoalitionSide(
          db,
          defenders,
          unitsByCountry,
          fronts,
          supplyFor(off.enemySide),
          off.enemySide ?? undefined
        ),
      ]);

      // A faction owns no unit rows, so without this its side reaches the battle math
      // empty and the attacker walks through it every single turn.
      const factionSide = defending.factionDefends
        ? buildFactionSide(conflict, defending.factionDefends, fronts[theaterId]!)
        : null;
      if (factionSide && factionSide.units.length > 0) {
        factionSide.conflictSupply = supplyFor(defending.factionDefends);
        defenderSides.push(factionSide);
      }

      // What the naval and air layer delivered to each side at this front. Computed
      // from state `navairOperations` already wrote this turn, so a battle reads
      // current dispositions rather than producing them.
      const frontRegion = conflict.region;
      const supportA = frontSupportFor(
        navairUnits,
        navairChannels,
        attackerSides.map((c) => c.country),
        frontRegion
      );
      const supportD = frontSupportFor(
        navairUnits,
        navairChannels,
        defenderSides.map((c) => c.country),
        frontRegion
      );

      const frontKey = principal.frontId ?? "_main";
      const frontObj = principal.frontId
        ? conflict.fronts?.find((f) => f.id === principal.frontId)
        : undefined;
      const attOrderMod = resolveSideFrontOrderModifier(
        off.side ? frontObj?.frontOrders?.[off.side] : undefined
      );
      const defOrderMod = resolveSideFrontOrderModifier(
        off.enemySide ? frontObj?.frontOrders?.[off.enemySide] : undefined
      );
      const defTacticEntry = off.enemySide
        ? (conflict.pendingDefensiveTactics?.[off.enemySide]?.[frontKey] ??
          conflict.pendingDefensiveTactics?.[off.enemySide]?._main)
        : undefined;
      const tacticMatchup = resolveTacticMatchup(
        principal.tactic ?? "standard",
        defTacticEntry?.tactic ?? "standard",
        principal.reconLevel ?? 0,
        defTacticEntry?.reconLevel ?? 0
      );
      const hostSideNow = hostSideOf(conflict.hostCountry, conflict.sideA, conflict.sideB);
      const invadingSideNow = summarizeSignedFront(
        toSignedControl({
          occupationScale: conflict.occupationScale,
          signedControl: conflict.signedControl,
          control: conflict.control,
          hostSide: hostSideNow,
        })
      ).invadingSide;
      const drainFor = (side: Side | null) =>
        side && side === invadingSideNow ? (activeResistanceStep?.supplyDrainPct ?? 0) : 0;
      for (const s of attackerSides) {
        s.frontOrderSupplyMult = attOrderMod.supplyMult;
        s.resistanceDrainPct = drainFor(off.side);
      }
      for (const s of defenderSides) {
        s.frontOrderSupplyMult = defOrderMod.supplyMult;
        s.resistanceDrainPct = drainFor(off.enemySide);
      }

      const result = resolvePvpBattle(
        attackerSides,
        defenderSides,
        theaterId,
        hashStr(String(principal._id) + currentTurn),
        supportA,
        supportD,
        undefined,
        {
          attackerMult: tacticMatchup.attackerMult * attOrderMod.attackMult,
          defenderMult: tacticMatchup.defenderMult * defOrderMod.defenseMult,
        }
      );

      const hasAirOrMissilePower = attackerSides.some((s) =>
        s.units.some((u) => u.domain === "air" || u.domain === "rocket")
      );
      const hasNavalPower = attackerSides.some((s) => s.units.some((u) => u.domain === "naval"));
      const missionOutcome = principal.targetMission
        ? resolveStrategicMissionEffect({
            mission: principal.targetMission,
            win: result.win,
            margin: result.margin,
            hasAirOrMissilePower,
            hasNavalPower,
          })
        : undefined;

      // Territory: the winner pushes the front toward the loser's pole. A side that
      // broke off yields ground more cheaply than one broken in place. A matchup that
      // could not be placed fights, but moves nothing.
      const controlBefore = conflict.control;
      const signedBefore = toSignedControl({
        occupationScale: conflict.occupationScale,
        signedControl: conflict.signedControl,
        control: conflict.control,
        hostSide: hostSideNow,
      });
      let winner: Side | null = null;
      let loserRetreated = false;
      if (off.side && off.enemySide) {
        winner = result.win ? off.side : off.enemySide;
        // battle.ts picks the breaking side as the one with the lower round track, and
        // the higher track wins — so a retreat is always the loser's.
        loserRetreated =
          result.retreat !== null && (result.retreat.side === "attacker") !== result.win;
      }

      // Casualties, equipment, general XP, token strength, the report, declarations,
      // and front movement are one result. Replica-set deployments commit all of them
      // together. Standalone local worlds use the established sequential fallback so
      // combat remains available on their unsupported topology.
      const committed = await persistBattleResult(async (session) => {
        const workingConflict = transactionConflict(conflict);
        const survivors: Array<[string, BattleSide["units"]]> = [];

        for (const c of attackerSides) {
          survivors.push([
            c.country,
            await persistSide(db, c, result.attacker, result.win, session),
          ]);
        }
        for (const c of defenderSides) {
          // The synthetic side has no `militaryUnits` rows and no generals. Its
          // casualties land on the conflict's token strength below instead.
          if (factionSide && c.country === factionSide.country) continue;
          survivors.push([
            c.country,
            await persistSide(db, c, result.defender, !result.win, session),
          ]);
        }

        if (factionSide && factionSide.units.length > 0) {
          const lost = factionLoss(result.defender, factionSide.country);
          if (lost > 0) {
            const key = defending.factionDefends === "A" ? "sideA" : "sideB";
            const before = workingConflict[key].tokenStrength ?? 0;
            const after = Math.max(0, before - lost);
            await getConflictsCollection(db).updateOne(
              { _id: workingConflict._id },
              { $set: { [`${key}.tokenStrength`]: after } },
              { session }
            );
            workingConflict[key].tokenStrength = after;
          }
        }

        const occupied = winner
          ? await applyOccupation(
              db,
              workingConflict,
              winner,
              result.margin,
              loserRetreated,
              currentTurn,
              session,
              {
                frontId: principal.frontId,
                resistancePenalty: activeResistanceStep?.advancePenaltyPct,
                advanceMult:
                  winner === off.side ? attOrderMod.advanceMult : defOrderMod.advanceMult,
              }
            )
          : { control: controlBefore, signedControl: signedBefore, poleVictor: null };

        if (
          missionOutcome?.applied &&
          (missionOutcome.kind === "bomb_defense" || missionOutcome.kind === "bomb_energy") &&
          missionOutcome.targetStateId
        ) {
          const nextPenalties = [
            ...(workingConflict.activeStrategicPenalties ?? []).filter(
              (p) => p.expiresTurn > currentTurn
            ),
            {
              stateId: missionOutcome.targetStateId.toUpperCase(),
              kind: missionOutcome.kind,
              penaltyPct: missionOutcome.capacityPenaltyPct,
              expiresTurn: currentTurn + missionOutcome.durationTurns,
            },
          ].slice(-20);
          workingConflict.activeStrategicPenalties = nextPenalties;
          await getConflictsCollection(db).updateOne(
            { _id: workingConflict._id },
            { $set: { activeStrategicPenalties: nextPenalties } },
            session ? { session } : undefined
          );
        }

        await getBattleReportsCollection(db).insertOne(
          {
            theaterId,
            declarerCountry: principal.declarerCountry,
            targetCountry: principal.targetCountry,
            attackers: off.attackers,
            defenders,
            turn: currentTurn,
            result,
            controlBefore,
            controlAfter: occupied.control,
            ...(principal.frontId ? { frontId: principal.frontId } : {}),
            ...(conflict.occupationScale === "signed_100"
              ? { signedControlBefore: signedBefore, signedControlAfter: occupied.signedControl }
              : {}),
            tacticMatchup,
            ...(missionOutcome ? { missionOutcome } : {}),
          } as never,
          { session }
        );
        for (const d of off.declarations) {
          await mark(db, d, "resolved", currentTurn, session);
        }
        return { workingConflict, survivors, occupied };
      });

      for (const [country, units] of committed.survivors) {
        unitsByCountry.set(country, units);
      }
      Object.assign(conflict, committed.workingConflict);
      standDown = await finalizeCommittedPole(
        db,
        conflict,
        committed.occupied.poleVictor,
        currentTurn
      );
      resolved++;
    }
  }

  if (occupationWrites.length > 0) {
    await getConflictsCollection(db).bulkWrite(occupationWrites, { ordered: false });
  }

  return { resolved, fizzled };
}
