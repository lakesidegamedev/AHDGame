/**
 * Central bank rate changes use the shared bank's home-country policy gates.
 * updatePrimeRate enforces command-economy and FX commitments before persisting
 * an authorized chair, government or administrator rate decision.
 */
import { ObjectId, type Db } from "mongodb";
import { ApiError, conflict, forbidden } from "@/lib/api/errors";
import { withSessionDb } from "@/lib/db/sessionDb";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { loadEuroMonetaryUnion, syncEuroMonetaryPolicy } from "@/lib/currency/euro/service";
import { getBankId } from "@/lib/centralBank/helpers";
import { resolveJurisdiction } from "@/lib/monetaryGovernance/jurisdiction";
import {
  bankToJurisdictionState,
  materializeTransitionSet,
  type RateHistoryAppend,
} from "@/lib/monetaryGovernance/governanceShell";
import { decideGovernance } from "@/lib/monetaryGovernance/rules/machine";
import type { GovernanceActor } from "@/lib/monetaryGovernance/rules/types";
import { isBankGovernmentControlledLive } from "@/lib/centralBank/governance";
import { isFomcEnabled } from "@/lib/centralBank/rules/fomcSystem";
import { isNationalIssuer } from "@/lib/extraction/contractIssuerAuth";
import type { FxRegime } from "@/lib/currency/exchangeRateRegime";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { COMMAND_CEILING } from "@/lib/constants/commandEconomyTables";
import { scheduledMarketizationLevel } from "@/lib/economy/rules/commandEconomy";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { loadInflationVsTarget } from "@/lib/monetaryGovernance/inflationGap";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

const AUTHORITY_FIELDS = [
  "chairCharacterId",
  "chairControlsLocked",
  "chairTermExpiresAtTurn",
  "governmentControlled",
  "updatedAt",
] as const;

export function policySnapshotFields<T extends object>(
  snapshot: T,
  fields: readonly (keyof T)[]
): Record<string, unknown> {
  return Object.fromEntries(
    fields.map((field) => [
      field,
      snapshot[field] === undefined ? { $exists: false } : snapshot[field],
    ])
  );
}

export function nextPolicyTimestamp(observed: Date | undefined, now = new Date()): Date {
  return new Date(Math.max(now.getTime(), (observed?.getTime() ?? 0) + 1));
}

export function staleMonetaryPolicy() {
  return conflict("Central-bank authority or policy changed. Refresh and try again.");
}

/** Write the authority document so a concurrent change conflicts with the policy write. */
export async function fenceCentralBankAuthority(
  db: Db,
  bank: Pick<CentralBank, "_id" | (typeof AUTHORITY_FIELDS)[number]>
): Promise<void> {
  const result = await centralBanksCollection(db).updateOne(
    { _id: bank._id, ...policySnapshotFields(bank, AUTHORITY_FIELDS) },
    { $set: { updatedAt: nextPolicyTimestamp(bank.updatedAt) } }
  );
  if (result.matchedCount !== 1) throw staleMonetaryPolicy();
}

type PrimeRateActor = {
  userId: string;
  username?: string | null;
  isAdmin?: boolean;
  character?: {
    _id: ObjectId;
    name?: string | null;
  } | null;
};

export async function updatePrimeRate(params: {
  db: Db;
  countryId: CountryId;
  actor: PrimeRateActor;
  rate: number;
  reason?: string;
  currentTurn: number;
  currentYear?: number | null;
}) {
  const result = await updatePrimeRateInner(params);
  const bankId = result.ok ? result.bankId : getBankId(params.countryId);
  emitBankingAuditEvent(
    {
      kind: "policy.rate_changed",
      command: "monetary.rate.set",
      turn: params.currentTurn,
      outcome: result.ok ? "ok" : "rejected",
      ...(result.ok ? {} : { reason: describeError(result.error) }),
      actorClass: params.actor.isAdmin ? "admin" : "player",
      currency: COUNTRY_CURRENCY_MAP[params.countryId],
      bankId,
      subjectType: "centralBank",
      subjectId: bankId,
      ...(result.ok
        ? { statusBefore: String(result.previousRate), statusAfter: String(result.primeRate) }
        : { statusAfter: String(params.rate) }),
      meta: result.ok
        ? {
            previousRate: result.previousRate,
            newRate: result.primeRate,
            scrutinyApplied: result.scrutinyApplied,
            interferenceApplied: result.interferenceApplied,
          }
        : { requestedRate: params.rate, status: result.status },
    },
    params.db
  );
  return result;
}

function describeError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

async function updatePrimeRateInner(params: {
  db: Db;
  countryId: CountryId;
  actor: PrimeRateActor;
  rate: number;
  reason?: string;
  currentTurn: number;
  currentYear?: number | null;
}) {
  const { db, countryId, actor, rate, reason, currentTurn, currentYear } = params;
  // Canonical jurisdiction: a shared-currency bank has one authoritative
  // document and the URL's country is only a viewpoint onto it.
  const jurisdiction = await resolveJurisdiction(db, countryId);
  const bank = await centralBanksCollection(db).findOne({ _id: jurisdiction.institutionId });
  if (!bank) {
    return { ok: false as const, status: 404, error: "Central bank not found" };
  }

  const myChar = actor.character ?? null;
  const isChair = !!myChar && !!bank.chairCharacterId && myChar._id.equals(bank.chairCharacterId);
  const isAdmin = actor.isAdmin === true;

  // Governance keys on the jurisdiction's ANCHOR country (a sterlingized SCO
  // reaches the same BoE doc through its own URL), and authority belongs to
  // that home country's government too.
  const bankHomeCountryId = jurisdiction.anchorCountryId;
  const gameConfig = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { commandEconomyEnabled: 1, fomcEnabled: 1 } }
  );
  const commandEconomyEnabled = gameConfig?.commandEconomyEnabled === true;
  // API processes do not hydrate the turn engine's marketization registry.
  // Read the anchor's persisted level, falling back to its era schedule.
  const rateBudget = commandEconomyEnabled
    ? await federalBudgetCollection(db).findOne(
        { _id: getNationalBudgetId(bankHomeCountryId) },
        { projection: { "economicFactors.marketizationLevel": 1 } }
      )
    : null;
  const persistedLevel = rateBudget?.economicFactors?.marketizationLevel;
  const resolvedLevel =
    typeof persistedLevel === "number" && Number.isFinite(persistedLevel)
      ? persistedLevel
      : scheduledMarketizationLevel(bankHomeCountryId, currentYear);
  const commandEconomy = commandEconomyEnabled && resolvedLevel < COMMAND_CEILING;
  // Preserve the passive-monobank gate for every caller, including admins.
  if (commandEconomy) {
    return {
      ok: false as const,
      status: 409,
      error: conflict(
        "This country runs a command economy; the central bank does not set an independent policy rate."
      ).toJson().error,
    };
  }
  const governmentControlled = await isBankGovernmentControlledLive(bank, bankHomeCountryId);
  const isGovernment =
    governmentControlled && !!myChar && (await isNationalIssuer(db, bankHomeCountryId, myChar._id));

  // B6, the impossible trinity, feeds the machine as plain data. An active
  // intervention band counts as a commitment even when the regime field was
  // never set: the promise to defend a corridor is the commitment.
  const fxQuery = { countryId: bankHomeCountryId };
  const fxProjection = {
    fxRegime: 1,
    capitalControls: 1,
    interventionPolicy: 1,
    updatedAt: 1,
  };
  const fxDoc = isAdmin
    ? null
    : await exchangeRatesCollection(db).findOne(fxQuery, { projection: fxProjection });
  const regime: FxRegime = fxDoc?.fxRegime ?? (fxDoc?.interventionPolicy ? "band" : "float");
  const fxCommitment = fxDoc ? { regime, capitalControls: fxDoc.capitalControls === true } : null;

  // Thin shell over the governance machine: the machine owns authority,
  // committee and FX gates, grid normalization, caps, cooldown and deltas.
  const machineActor: GovernanceActor = {
    kind: isAdmin ? "admin" : isGovernment ? "government" : isChair ? "chair" : "governor",
    ...(myChar ? { characterId: myChar._id.toString() } : {}),
    countryId: bankHomeCountryId,
  };
  const inflationVsTarget = isAdmin
    ? null
    : await loadInflationVsTarget(db, bankHomeCountryId, currentYear);
  const now = new Date();
  const decision = decideGovernance(
    bankToJurisdictionState(bank, {
      jurisdiction,
      governmentControlled,
      fxCommitment,
      commandEconomy,
      inflationGap: inflationVsTarget?.gap ?? null,
      neutralRate: inflationVsTarget?.neutralRate ?? null,
      fomcEnabled: isFomcEnabled(gameConfig),
    }),
    { type: "set_rate", rate, countryId },
    machineActor,
    { turn: currentTurn, now: now.getTime(), currentYear: currentYear ?? null }
  );
  if (!decision.allowed) {
    return {
      ok: false as const,
      status: statusForReason(decision.reason),
      error: messageForRefusal({
        reason: decision.reason,
        message: decision.message,
        governmentControlled,
        isChair,
        countryId,
      }),
    };
  }

  const changedByName =
    isAdmin && !isChair
      ? `${myChar?.name ?? actor.username ?? "Admin"} (admin)`
      : (myChar?.name ?? actor.username ?? "Unknown");
  const append = decision.transition.set.rateHistoryAppend as RateHistoryAppend;
  if (append) {
    append.changedBy = myChar ? myChar._id.toString() : actor.userId;
    append.changedByName = changedByName;
    if (reason) append.reason = reason;
    else delete append.reason;
  }
  const set = materializeTransitionSet(bank, decision.transition, now);
  set.updatedAt = nextPolicyTimestamp(bank.updatedAt, now);
  const bankFilter = {
    _id: bank._id,
    ...policySnapshotFields(bank, [
      ...AUTHORITY_FIELDS,
      "primeRate",
      "rateHistory",
      "lastRateChangeTurn",
      "rateChangesThisTerm",
      "chairInfamy",
      "fomcBoard",
      "chairSelectionPending",
    ]),
  };
  try {
    await withSessionDb(db, async (transactionDb) => {
      if (
        machineActor.kind === "government" &&
        myChar &&
        !(await isNationalIssuer(transactionDb, bankHomeCountryId, myChar._id))
      ) {
        throw staleMonetaryPolicy();
      }
      const result = await centralBanksCollection(transactionDb).updateOne(bankFilter, {
        $set: set,
      });
      if (result.matchedCount !== 1) throw staleMonetaryPolicy();

      if (fxDoc) {
        const fxFence = await exchangeRatesCollection(transactionDb).updateOne(
          {
            ...fxQuery,
            _id: fxDoc._id,
            ...policySnapshotFields(fxDoc, [
              "fxRegime",
              "capitalControls",
              "interventionPolicy",
              "updatedAt",
            ]),
          },
          { $set: { updatedAt: nextPolicyTimestamp(fxDoc.updatedAt, now) } }
        );
        if (fxFence.matchedCount !== 1) throw staleMonetaryPolicy();
      } else if (
        !isAdmin &&
        (await exchangeRatesCollection(transactionDb).findOne(fxQuery, { projection: { _id: 1 } }))
      ) {
        throw staleMonetaryPolicy();
      }

      if (bank._id === "ECB") {
        const union = await loadEuroMonetaryUnion(transactionDb);
        if (union) await syncEuroMonetaryPolicy(transactionDb, union);
      }
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return { ok: false as const, status: error.status, error: error.message };
    }
    throw error;
  }

  const rateEvent = decision.transition.events.find((e) => e.kind === "policy.rate_changed");
  const previousRate = bank.primeRate;
  return {
    ok: true as const,
    bankId: bank._id,
    previousRate,
    changedByName,
    reason,
    primeRate: decision.next.primeRate,
    scrutinyApplied: rateEvent?.meta?.scrutinyApplied === true,
    interferenceApplied: rateEvent?.meta?.interferenceApplied === true,
  };
}

function statusForReason(reason: string): number {
  if (reason === "not-member" || reason === "not-authorized" || reason === "locked") return 403;
  if (
    reason === "committee-decides" ||
    reason === "fx-committed" ||
    reason === "command-economy" ||
    reason === "government-controlled"
  ) {
    return 409;
  }
  if (reason === "no-such-seat") return 404;
  return 400;
}

function messageForRefusal(params: {
  reason: string;
  message: string;
  governmentControlled: boolean;
  isChair: boolean;
  countryId: CountryId;
}): string {
  // A sidelined chair keeps the message that names the way back: independence
  // takes an act of the legislature.
  if (params.reason === "not-authorized" && params.governmentControlled && params.isChair) {
    const bankName = COUNTRY_CONFIGS[params.countryId]?.centralBank.name ?? "central bank";
    return forbidden(
      `The ${bankName} has no operational independence: the government sets the rate. Independence would take an act of the legislature.`
    ).toJson().error;
  }
  if (params.reason === "not-authorized" && params.governmentControlled) {
    return forbidden(
      "Only the head of government or the finance minister can adjust the rate here."
    ).toJson().error;
  }
  if (params.reason === "not-authorized" || params.reason === "locked") {
    return forbidden(params.message).toJson().error;
  }
  return params.message;
}
