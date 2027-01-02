import { withTurnValueSettlement } from "./withTurnValueSettlement";
/**
 * Committee meetings collect ballots and execute carried motions only while
 * current monetary policy permits the move. processFomcMeetings advances the
 * deadline; castFomcBallot records a player's vote using the same rules.
 */
import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CentralBank, FomcSeat, FomcBallot } from "@/lib/db/types/centralBank";

import type { Character } from "@/lib/db/types";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { getEraMonetaryBaseline } from "@/lib/constants/monetaryEra";
import { getInflationTarget } from "@/lib/budget/inflation";
import { resolveEffectiveInflationTarget } from "@/lib/centralBank/rules/policyTarget";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { isBankGovernmentControlledLive } from "@/lib/centralBank/governance";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { createSystemNewsPost } from "@/lib/news";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { NPP_CHAIR_TARGET_GROWTH, COC_SMOOTHING_TURNS } from "@/lib/db/types/centralBank";
import { boardCanCarryMotions, type FomcMacroContext } from "@/lib/centralBank/fomc";
import { isFomcEnabled } from "@/lib/centralBank/rules/fomcSystem";
import { logger } from "../observability/logger";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { sendMultiCountryGameEvent } from "@/lib/discordWebhooks";
import { buildPrimeRateChangeEmbed } from "@/lib/centralBankWebhook";
import { getBankId, getConfiguredSharedBankMemberCountries } from "@/lib/centralBank/helpers";
import { resolveJurisdiction } from "@/lib/monetaryGovernance/jurisdiction";
import {
  bankToJurisdictionState,
  materializeTransitionSet,
  stateToSeat,
} from "@/lib/monetaryGovernance/governanceShell";
import { loadExecutionPolicies } from "@/lib/monetaryGovernance/executionPolicy";
import { loadInflationVsTarget } from "@/lib/monetaryGovernance/inflationGap";
import { decideGovernance } from "@/lib/monetaryGovernance/rules/machine";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Load the macro inputs every seat reasons over for one meeting. Mirrors nppChairAutoRate. */
async function loadMacroContext(
  db: Db,
  bank: Pick<CentralBank, "primeRate" | "targetInflationOverride">,
  countryId: CountryId,
  currentYear: number | null | undefined
): Promise<FomcMacroContext> {
  const targetInflation = resolveEffectiveInflationTarget(
    getInflationTarget(countryId, currentYear),
    bank.targetInflationOverride
  );

  const nationalDocId = getNationalDocId(countryId);
  const [budget, nationalMetrics, gc] = await Promise.all([
    getFederalBudgetCollection(db).then((col) =>
      col.findOne(
        { _id: getNationalBudgetId(countryId) },
        {
          projection: {
            "economicFactors.inflationRate": 1,
            "economicFactors.expectedInflation": 1,
            lawLevers: 1,
          },
        }
      )
    ),
    nationalDocId
      ? macroMetricsCollection(db).findOne(
          { _id: nationalDocId },
          { projection: { "economic.gdpGrowth.value": 1, "economic.unemploymentRate.value": 1 } }
        )
      : Promise.resolve(null),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { consumerInflationExpectationsEnabled: 1 } }
    ),
  ]);
  const inflationRate = finiteOr(budget?.economicFactors?.inflationRate, targetInflation);
  const gdpGrowth = finiteOr(nationalMetrics?.economic?.gdpGrowth?.value, NPP_CHAIR_TARGET_GROWTH);
  const expectationsOn = gc?.consumerInflationExpectationsEnabled === true;
  const expectedInflation = expectationsOn
    ? finiteOr(budget?.economicFactors?.expectedInflation, inflationRate)
    : undefined;
  const unemploymentRate = nationalMetrics?.economic?.unemploymentRate?.value;
  const activity =
    expectationsOn && typeof unemploymentRate === "number" && Number.isFinite(unemploymentRate)
      ? { outputGap: null, unemploymentRate }
      : undefined;

  const neutralRate =
    getEraMonetaryBaseline(countryId, currentYear)?.neutralPrimeRate ??
    COUNTRY_CONFIGS[countryId].centralBank.defaultPrimeRate;

  const cbInflationWeightMult = lawLever(budget?.lawLevers, "cbInflationWeightMult");

  return {
    neutralRate,
    inflationRate,
    targetInflation,
    gdpGrowth,
    currentRate: bank.primeRate,
    ...(expectedInflation !== undefined ? { expectedInflation } : {}),
    ...(activity ? { activity } : {}),
    ...(cbInflationWeightMult !== 1 ? { cbInflationWeightMult } : {}),
  };
}

/**
 * Player characters who currently hold a member country's nominating executive
 * office (the same office the FOMC nominate route authorizes, e.g. the US
 * President). These are the only players who can fill vacant committee seats.
 */
async function findNominationExecutives(
  db: Db,
  countryId: CountryId
): Promise<Array<{ userId: ObjectId; characterName: string }>> {
  // Committee banks are single-country institutions (FOMC_COMMITTEE_COUNTRY_IDS
  // gates the whole vacancy path on bank.countryId), so one exec key suffices.
  const execKey = COUNTRY_CONFIGS[countryId]?.officeTypes.find((o) => o.isExecutive)?.key;
  if (!execKey) return [];

  const chars = await (
    await getCharactersCollection(db)
  )
    .find({ countryId, userId: { $exists: true }, "currentOffice.type": execKey })
    .project<Pick<Character, "name" | "userId">>({ name: 1, userId: 1 })
    .toArray();
  return chars.map((char) => ({ userId: char.userId, characterName: char.name }));
}

/**
 * Notify that a committee board has vacant seats. Vacants are by design:
 * the engine never seats a machine candidate. The chair fallback applies only
 * when no governor is seated.
 */
async function notifyFomcVacancy(
  db: Db,
  bank: Pick<CentralBank, "_id" | "countryId">,
  board: FomcSeat[],
  now: Date
): Promise<void> {
  const countryId = bank.countryId as CountryId;
  const config = COUNTRY_CONFIGS[countryId];
  const bankLabel = config?.centralBank.name ?? "the central bank";
  const execTitle =
    config?.officeTypes.find((o) => o.isExecutive)?.label.toLowerCase() ?? "the executive";
  const vacantCount = board.filter((s) => s.occupantType === "vacant").length;
  // A board with at least one seated governor can carry a motion by unanimous
  // vote. Only a board with no seated governors is dead and uses the chair
  // fallback.
  const chairHoldsRate = !boardCanCarryMotions(board);
  const message = chairHoldsRate
    ? `${vacantCount} of ${board.length} committee seats are vacant and no governors are seated. The chair sets the rate directly until at least one governor is confirmed. Nominate replacements from the central bank's committee page; the Senate confirms them.`
    : `${vacantCount} of ${board.length} committee seats are vacant. Nominate governors from the central bank's committee page; the Senate confirms them.`;

  const notifications: NotificationInput[] = [];
  const executives = await findNominationExecutives(db, countryId);
  for (const exec of executives) {
    notifications.push({
      userId: exec.userId,
      type: "system",
      title: `${bankLabel}: board seats vacant`,
      message,
      metadata: { type: "central_bank_fomc_vacancy", countryId, bankId: bank._id, at: now },
    });
  }
  await createNotifications(notifications);

  createSystemNewsPost(
    chairHoldsRate
      ? `${vacantCount} of ${board.length} seats on the ${bankLabel}'s rate-setting board are vacant and no governors are seated. The chair is setting the rate directly until the ${execTitle} nominates at least one governor and the Senate confirms them.`
      : `${vacantCount} of ${board.length} seats on the ${bankLabel}'s rate-setting board are vacant. The board can still carry motions; the ${execTitle} should nominate governors and the Senate confirm them.`,
    "executive"
  ).catch((err) => logger.error("FomcMeetingTurn", "vacancy news post failed", err));
}

export type CastBallotResult =
  | { ok: false; reason: "no-meeting" | "not-seated" | "already-voted" }
  | { ok: true; resolved: boolean; motion: string; moved: boolean };

/** Shape of the governance events this shell inspects after a transition. */
type RateChangeEventLike = {
  kind: string;
  outcome?: string;
  meta?: { previousRate?: unknown; newRate?: unknown; motion?: unknown };
};

/**
 * A rate change resolved inside a meeting is a public policy event. Post it with
 * the same embed the chair's manual rate route uses, so the country channel (and
 * every member of a shared central bank) reports it. Turn phases must never fail
 * on a webhook, so transport errors are absorbed by the sender.
 */
async function notifyRateChangeCountryChannel(
  bank: Pick<CentralBank, "_id" | "countryId">,
  events: readonly RateChangeEventLike[]
): Promise<void> {
  const countryId = bank.countryId as CountryId;
  for (const event of events) {
    if (event.kind !== "policy.rate_changed" || event.outcome !== "ok") continue;
    const previousRate = Number(event.meta?.previousRate);
    const newRate = Number(event.meta?.newRate);
    if (!Number.isFinite(previousRate) || !Number.isFinite(newRate)) continue;
    if (previousRate === newRate) continue;
    const motion = typeof event.meta?.motion === "string" ? event.meta.motion : "decision";
    const shared = getConfiguredSharedBankMemberCountries(getBankId(countryId));
    const recipients = shared.length > 0 ? shared : [countryId];
    await sendMultiCountryGameEvent(
      recipients,
      buildPrimeRateChangeEmbed({
        countryId,
        previousRate,
        newRate,
        changedByName: "FOMC",
        reason: `FOMC ${motion} carried`,
      })
    );
  }
}

/** Compare the bank snapshot before a meeting write so cancellation cannot be overwritten. */
async function writeMeetingTransition(
  db: Db,
  bank: CentralBank,
  set: Record<string, unknown>,
  now: Date
) {
  const result = await centralBanksCollection(db).updateOne(
    { _id: bank._id, updatedAt: bank.updatedAt ?? null },
    {
      $set: {
        ...set,
        updatedAt: new Date(Math.max(now.getTime(), (bank.updatedAt?.getTime() ?? 0) + 1)),
      },
    }
  );
  return result.matchedCount !== 0;
}

/**
 * Record a live player board member's ballot on the active meeting and, per the
 * "auto-pass before the timer" rule, resolve immediately once the outcome is
 * decided and no other player seat is still waiting to ballot. Idempotent per
 * seat per meeting: a seat that has already voted is rejected.
 */
export async function castFomcBallot(
  db: Db,
  bankId: string,
  characterId: ObjectId,
  vote: FomcBallot["vote"],
  currentTurn: number,
  now: Date,
  currentYear: number | null = null
): Promise<CastBallotResult> {
  const bank = await centralBanksCollection(db).findOne({ _id: bankId });
  const meeting = bank?.activeFomcMeeting;
  const board = bank?.fomcBoard ?? [];
  const refuse = (reason: "no-meeting" | "not-seated" | "already-voted"): CastBallotResult => {
    emitBankingAuditEvent(
      {
        kind: "meeting.voted",
        command: "monetary.meeting.vote",
        turn: currentTurn,
        outcome: "rejected",
        reason,
        bankId,
        subjectType: "meeting",
        ...(meeting ? { subjectId: meeting.meetingId } : {}),
        meta: { vote },
      },
      db
    );
    return { ok: false, reason };
  };
  if (!bank || !meeting || meeting.status !== "voting") return refuse("no-meeting");

  const seat = board.find((s) => s.occupantType === "player" && s.characterId?.equals(characterId));
  const clockMs = now.getTime();
  const jurisdiction = await resolveJurisdiction(db, bank.countryId);
  const config = await gameConfigCollection<{
    _id: string;
    commandEconomyEnabled?: boolean;
    fomcEnabled?: boolean;
  }>(db).findOne({ _id: "default" }, { projection: { commandEconomyEnabled: 1, fomcEnabled: 1 } });
  const [policies, inflationVsTarget] = await Promise.all([
    loadExecutionPolicies(
      db,
      [jurisdiction.anchorCountryId],
      currentYear,
      config?.commandEconomyEnabled === true
    ),
    loadInflationVsTarget(db, jurisdiction.anchorCountryId, currentYear),
  ]);
  const state = bankToJurisdictionState(bank, {
    jurisdiction,
    governmentControlled: await isBankGovernmentControlledLive(bank, bank.countryId),
    fomcEnabled: isFomcEnabled(config),
    ...policies.get(jurisdiction.anchorCountryId)!,
    inflationGap: inflationVsTarget?.gap ?? null,
    neutralRate: inflationVsTarget?.neutralRate ?? null,
  });
  const decision = decideGovernance(
    state,
    { type: "cast_ballot", seatId: seat?.seatId ?? "", vote, countryId: bank.countryId },
    {
      kind: "governor",
      ...(seat ? { seatId: seat.seatId } : {}),
      characterId: characterId.toString(),
      countryId: bank.countryId,
    },
    { turn: currentTurn, now: clockMs, currentYear }
  );
  if (!decision.allowed) {
    // A closed window reads as no meeting; a foreign or committee-less
    // viewpoint reads as not seated. Both keep the route's status mapping.
    if (decision.reason === "no-meeting" || decision.reason === "deadline-passed") {
      return refuse("no-meeting");
    }
    if (decision.reason === "already-voted") return refuse("already-voted");
    return refuse("not-seated");
  }

  const set = materializeTransitionSet(bank, decision.transition, now);
  if (!(await writeMeetingTransition(db, bank, set, now))) return refuse("no-meeting");
  for (const event of decision.transition.events) emitBankingAuditEvent(event, db);
  await notifyRateChangeCountryChannel(bank, decision.transition.events);
  const resolved = decision.next.activeMeeting == null;
  const moved = decision.transition.events.some(
    (e) => e.kind === "policy.rate_changed" && e.outcome === "ok"
  );
  return { ok: true, resolved, motion: meeting.motion, moved };
}

export type SetFomcMotionResult =
  | { ok: false; reason: string; message: string }
  | { ok: true; motion: FomcBallot["vote"]; proposedDelta: number };

/**
 * A player chair replaces the automatic motion on the active meeting with
 * their own Raise, Cut or Hold before any player governor has voted. The pure
 * machine owns every rule; this shell loads the bank and persists the result.
 */
export async function setFomcMotion(
  db: Db,
  bankId: string,
  characterId: ObjectId,
  motion: FomcBallot["vote"],
  delta: number | undefined,
  currentTurn: number,
  now: Date,
  currentYear: number | null = null
): Promise<SetFomcMotionResult> {
  const bank = await centralBanksCollection(db).findOne({ _id: bankId });
  const meeting = bank?.activeFomcMeeting;
  if (!bank || !meeting || meeting.status !== "voting") {
    return { ok: false, reason: "no-meeting", message: "No meeting is currently taking votes." };
  }
  const jurisdiction = await resolveJurisdiction(db, bank.countryId);
  const config = await gameConfigCollection<{
    _id: string;
    commandEconomyEnabled?: boolean;
    fomcEnabled?: boolean;
  }>(db).findOne({ _id: "default" }, { projection: { commandEconomyEnabled: 1, fomcEnabled: 1 } });
  const [policies, inflationVsTarget] = await Promise.all([
    loadExecutionPolicies(
      db,
      [jurisdiction.anchorCountryId],
      currentYear,
      config?.commandEconomyEnabled === true
    ),
    loadInflationVsTarget(db, jurisdiction.anchorCountryId, currentYear),
  ]);
  const state = bankToJurisdictionState(bank, {
    jurisdiction,
    governmentControlled: await isBankGovernmentControlledLive(bank, bank.countryId),
    fomcEnabled: isFomcEnabled(config),
    ...policies.get(jurisdiction.anchorCountryId)!,
    inflationGap: inflationVsTarget?.gap ?? null,
    neutralRate: inflationVsTarget?.neutralRate ?? null,
  });
  const decision = decideGovernance(
    state,
    {
      type: "set_motion",
      motion,
      ...(delta !== undefined ? { delta } : {}),
      countryId: bank.countryId,
    },
    { kind: "governor", characterId: characterId.toString(), countryId: bank.countryId },
    { turn: currentTurn, now: now.getTime(), currentYear }
  );
  if (!decision.allowed) {
    emitBankingAuditEvent(
      {
        kind: "meeting.transitioned",
        command: "monetary.meeting.set_motion",
        turn: currentTurn,
        outcome: "rejected",
        reason: decision.reason,
        bankId,
        subjectType: "meeting",
        subjectId: meeting.meetingId,
        meta: { motion, delta: delta ?? null },
      },
      db
    );
    return { ok: false, reason: decision.reason, message: decision.message };
  }
  const set = materializeTransitionSet(bank, decision.transition, now);
  set.updatedAt = now;
  // Guard against a ballot landing between read and write: only swap the
  // motion on the same meeting while it is still voting.
  const res = await centralBanksCollection(db).updateOne(
    {
      _id: bankId,
      "activeFomcMeeting.meetingId": meeting.meetingId,
      "activeFomcMeeting.status": "voting",
      "activeFomcMeeting.ballots": { $not: { $elemMatch: { auto: false } } },
    },
    { $set: set }
  );
  if (res.matchedCount === 0) {
    return {
      ok: false,
      reason: "ballots-cast",
      message: "Governors have already voted on this motion.",
    };
  }
  for (const event of decision.transition.events) emitBankingAuditEvent(event, db);
  const updated = decision.next.activeMeeting!;
  return { ok: true, motion: updated.motion, proposedDelta: updated.proposedDelta };
}

export interface FomcMeetingTurnResult {
  banksProcessed: number;
  meetingsOpened: number;
  meetingsResolved: number;
  ratesChanged: number;
  seatsReplaced: number;
}

/**
 * Per-turn FOMC committee phase. For every bank carrying a committee board,
 * this is a thin shell: it loads the bank into a JurisdictionState, feeds one
 * turn_start deadline event through the governance machine (seat expiry, term
 * rollover, deadline resolution, cadence opening), and persists the returned
 * transition. The machine owns every branch; see the rules for the order.
 *
 * No-op for banks without a `fomcBoard` (legacy single-chair banks are untouched).
 * Turns are never paused: an unresolved meeting is force-resolved at its deadline
 * with any no-show player seats counting as abstentions.
 */
export async function processFomcMeetings(
  db: Db,
  currentTurn: number,
  currentYear: number | null | undefined,
  now: Date
): Promise<FomcMeetingTurnResult> {
  const result: FomcMeetingTurnResult = {
    banksProcessed: 0,
    meetingsOpened: 0,
    meetingsResolved: 0,
    ratesChanged: 0,
    seatsReplaced: 0,
  };

  // Advance the cost-of-capital EMA for EVERY bank, every turn — including
  // dormant/government-controlled ones the meeting loop below skips. The
  // share-price formula reads primeRateSmoothed; leaving a bank out would pin
  // its market's discount rate at whatever the EMA last was.
  await withTurnValueSettlement(db, "central-bank-rate-smoothing", currentTurn, async (db) => {
    const allBanks = await centralBanksCollection(db)
      .find({}, { projection: { primeRate: 1, primeRateSmoothed: 1 } })
      .toArray();
    const emaOps = allBanks
      .filter((b) => typeof b.primeRate === "number" && Number.isFinite(b.primeRate))
      .map((b) => {
        const prev =
          typeof b.primeRateSmoothed === "number" && Number.isFinite(b.primeRateSmoothed)
            ? b.primeRateSmoothed
            : b.primeRate;
        const next = prev + (b.primeRate - prev) / COC_SMOOTHING_TURNS;
        return {
          updateOne: {
            filter: { _id: b._id },
            update: { $set: { primeRateSmoothed: Math.round(next * 1e6) / 1e6 } },
          },
        };
      });
    if (emaOps.length > 0) {
      await centralBanksCollection(db).bulkWrite(emaOps);
    }
  });

  const candidates = await centralBanksCollection(db)
    .find({ fomcBoard: { $exists: true, $ne: [] } })
    .toArray();

  const gameConfig = await gameConfigCollection<{
    _id: string;
    commandEconomyEnabled?: boolean;
    fomcEnabled?: boolean;
  }>(db).findOne({ _id: "default" }, { projection: { commandEconomyEnabled: 1, fomcEnabled: 1 } });
  const commandEconomyEnabled = gameConfig?.commandEconomyEnabled === true;
  const fomcEnabled = isFomcEnabled(gameConfig);

  const banks: CentralBank[] = [];
  for (const bank of candidates) {
    if ((bank.fomcBoard ?? []).length === 0) continue;
    // Preserve dormant meetings while government control suspends the committee.
    if (await isBankGovernmentControlledLive(bank, bank.countryId as CountryId)) continue;
    banks.push(bank);
  }
  const jurisdictions = await Promise.all(
    banks.map((bank) => resolveJurisdiction(db, bank.countryId))
  );
  const policies = await loadExecutionPolicies(
    db,
    jurisdictions.map((j) => j.anchorCountryId),
    currentYear,
    commandEconomyEnabled
  );
  for (const [index, bank] of banks.entries()) {
    const board = bank.fomcBoard ?? [];
    result.banksProcessed++;
    const countryId = bank.countryId;

    // Thin shell over the governance machine: load the bank into a
    // JurisdictionState, feed one turn_start deadline event, persist the
    // returned mutations with one updateOne, and emit its events.
    const macro = await loadMacroContext(db, bank, countryId, currentYear);
    const effectiveMacroInfl =
      macro.expectedInflation !== undefined
        ? macro.inflationRate > macro.targetInflation &&
          macro.expectedInflation > macro.targetInflation
          ? Math.max(macro.inflationRate, macro.expectedInflation)
          : macro.inflationRate < macro.targetInflation &&
              macro.expectedInflation < macro.targetInflation
            ? Math.min(macro.inflationRate, macro.expectedInflation)
            : macro.inflationRate
        : macro.inflationRate;
    const jurisdiction = jurisdictions[index];
    const state = bankToJurisdictionState(bank, {
      jurisdiction,
      governmentControlled: false,
      fomcEnabled,
      ...policies.get(jurisdiction.anchorCountryId)!,
      inflationGap: effectiveMacroInfl - macro.targetInflation,
      neutralRate: macro.neutralRate,
    });
    let hasActiveNomination = false;
    if (board.some((s) => s.occupantType === "vacant")) {
      const activeNominations = await fomcNominationsCollection(db)
        .find({ bankId: bank._id, status: "active" })
        .project<{ _id: ObjectId }>({ _id: 1 })
        .toArray();
      hasActiveNomination = activeNominations.length > 0;
    }
    const clockMs = now.getTime();
    const decision = decideGovernance(
      state,
      {
        type: "turn_start",
        turn: currentTurn,
        now: clockMs,
        macro,
        countryId,
        hasActiveNomination,
      },
      { kind: "system" },
      { turn: currentTurn, now: clockMs, currentYear: currentYear ?? null }
    );
    if (!decision.allowed) continue;

    const set = materializeTransitionSet(bank, decision.transition, now);
    // Vacancy exposure stays gated on the jurisdiction: a legacy board doc on
    // a non-committee bank still processes mechanically, but the notice that
    // names the nominating executive only goes out for committee institutions.
    const exposed = jurisdiction.committeeBank;
    if (!exposed) delete set.lastFomcVacancyNoticeAtTurn;
    if (!fomcEnabled && Object.keys(set).length === 0) continue;
    if (!(await writeMeetingTransition(db, bank, set, now))) continue;
    const wasVacant = new Set(
      board.filter((s) => s.occupantType === "vacant").map((s) => s.seatId)
    );
    result.seatsReplaced += decision.next.board.filter(
      (s) => s.occupantType === "vacant" && !wasVacant.has(s.seatId)
    ).length;
    for (const event of decision.transition.events) {
      if (event.command === "monetary.meeting.open") result.meetingsOpened++;
      if (event.kind === "meeting.transitioned" && event.command === "monetary.meeting.resolve") {
        result.meetingsResolved++;
      }
      if (event.kind === "policy.rate_changed" && event.outcome === "ok") result.ratesChanged++;
      emitBankingAuditEvent(event, db);
    }
    for (const notification of decision.transition.notifications) {
      if (notification.kind === "vacancy_notice" && exposed) {
        await notifyFomcVacancy(db, bank, decision.next.board.map(stateToSeat), now);
      }
    }
    await notifyRateChangeCountryChannel(bank, decision.transition.events);
  }

  return result;
}
