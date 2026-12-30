/**
 * POST /api/character/relocate-with-corp
 *
 * Combined character + corporation relocation. CEO only.
 * - Character pipeline runs via performRelocation with skipCeoResignForCorpId
 *   so the CEO role is preserved.
 * - Corp HQ + countryId updated; cost 7% in-country, 14% cross-country.
 * - Imperial CEO flows as `paymentMethod: "imperial-free"` with cost 0.
 */

import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { runWithDbSession, afterCommit } from "@/lib/db/sessionDb";
import type { Corporation } from "@/lib/db/types/corporation";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { performRelocation } from "@/lib/character/performRelocation";
import { relocationLeavesParty, PARTY_DEPARTURE_WARNING } from "@/lib/character/relocationParty";
import { PartyTerritoryError } from "@/lib/parties/relocationTerritory";
import { withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import { getCountryAccessFromDb } from "@/lib/countryAccess";
import { getGameStateCore } from "@/lib/gameState";
import { claimCountryPlace, COUNTRY_FULL_CODE } from "@/lib/players/countryLimit";
import { getGameTime } from "@/lib/time/gameTime";
import { logWireEvent } from "@/lib/wireEvent";
import { formatFundsCompact } from "@/lib/utils/formatters";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { computeCorpRelocationCost } from "@/lib/corporations/relocationCost";
import { previewRelocationBond, issueRelocationBond } from "@/lib/corporations/issueRelocationBond";
import {
  acquireRelocationBondFundingLease,
  hasProtectedRelocationProperty,
  relocationBondSourceSnapshotFilter,
  relocationTransitionSectors,
  releaseRelocationBondFundingLease,
} from "@/lib/corporations/relocationBondFunding";
import {
  convertCorpCurrency,
  type ConvertCorpCurrencySuccess,
} from "@/lib/corporations/convertCorpCurrency";
import { findActiveResidentCeoCorporation } from "@/lib/corporations/ceoResidency";
import {
  reserveSectorsForTransition,
  releaseConstructionPropertyTransition,
} from "@/lib/corporations/securedConstructionProperty";
import { commandEconomyRelocationBlock } from "@/lib/corporations/relocationCommandEconomyGate";
import {
  getRelocationCooldownStatus,
  RELOCATION_COOLDOWN_TURNS,
} from "@/lib/character/relocationCooldown";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { isUsResidentPoliticalRegion } from "@/lib/elections/statehoodAdmission";
import {
  loadUsPoliticalStateIds,
  unplayableTerritoryHomeError,
} from "@/lib/countries/us/politicalHome";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

class RelocationUnderwritingLeaseConflict extends Error {}

const bodySchema = z.object({
  targetStateId: z.string().min(1, "Target state/region ID required"),
  // Optional for back-compat; falls back to the character's current country
  // when omitted (in-country relocations). Required for cross-country moves
  // when state-IDs could collide (e.g. CN HB / DE HB).
  targetCountryId: z.string().min(2).max(3).optional(),
  paymentMethod: z.enum(["cash", "bond", "imperial-free"]),
  confirmPartyDeparture: z.boolean().optional(),
});

// POST /api/character/relocate-with-corp
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 429
export async function handleRelocateWithCorp(request: Request) {
  try {
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const auth = authResult.user;

    if (auth.character.federationPendingResidenceId) {
      return errorResponse(
        409,
        "Choose a playable residence through your federation settlement first."
      );
    }

    const rateLimit = checkRateLimit(`api/character/relocate-with-corp:${auth.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { targetStateId, targetCountryId, paymentMethod } = parsed.data;
    const normalizedTarget = targetStateId.trim();
    const db = await getDb();
    const authenticatedUser = auth;
    return await withAtomicEconomicCommand(db, async (db) => {
      const character = await charactersCollection(db).findOne({
        _id: authenticatedUser.character._id,
      });
      if (!character) return errorResponse(404, "Character not found");
      if (character.federationPendingResidenceId)
        return errorResponse(409, "Complete the pending residence settlement before relocating.");
      const auth = { ...authenticatedUser, character };
      const resolvedTargetCountryId = (
        targetCountryId ?? character.countryId
      ).toUpperCase() as import("@/lib/constants/countries").CountryId;
      return await withPartyTerritoryMutation(
        db,
        [{ countryId: auth.character.countryId ?? "US", partyId: auth.character.party }],
        async () => {
          const targetState = await statesCollection(db).findOne({
            _id: normalizedTarget,
            countryId: resolvedTargetCountryId,
          });
          if (!targetState) {
            return errorResponse(400, "Invalid target state or region");
          }
          if (countryHasFeature("usLib", resolvedTargetCountryId)) {
            const { admittedIds, preset } = await loadUsPoliticalStateIds(db);
            if (!isUsResidentPoliticalRegion(normalizedTarget, preset, admittedIds)) {
              return errorResponse(400, unplayableTerritoryHomeError(targetState.name));
            }
          }
          if (
            auth.character.homeState === normalizedTarget &&
            (auth.character.countryId ?? "US") === targetState.countryId
          ) {
            return errorResponse(400, "Already in this state/region");
          }
          // Turn-first relocation cooldown (72 turns); legacy Date fallback in helper.
          const cooldownGameTime = await getGameTime();
          const cooldown = getRelocationCooldownStatus(
            auth.character,
            cooldownGameTime.currentTurn,
            cooldownGameTime.effectiveNow.getTime(),
            Date.now()
          );
          if (cooldown.onCooldown) {
            return errorResponse(
              429,
              `Relocation cooldown active. You can relocate again in ${cooldown.cooldownRemainingDays} day(s).`,
              { extra: { cooldownRemainingDays: cooldown.cooldownRemainingDays } }
            );
          }
          const currentCountryId = auth.character.countryId ?? "US";
          const isChangingCountry = targetState.countryId !== currentCountryId;
          if (isChangingCountry && auth.isAdmin !== true) {
            const { enabledForPlayers } = await getCountryAccessFromDb(db, targetState.countryId);
            if (!enabledForPlayers) {
              return errorResponse(403, "Relocation to this country is not currently available.");
            }
            // Inside the command's transaction and ahead of any corporate charge.
            const full = await claimCountryPlace(
              db,
              targetState.countryId,
              cooldownGameTime.effectiveNow
            );
            if (full) {
              return errorResponse(409, full.message, {
                code: COUNTRY_FULL_CODE,
                extra: { suggestedCountryIds: full.suggestedCountryIds },
              });
            }
          }

          // Consent must precede any corporation charge, bond, lease or relocation write.
          const leaveParty = await relocationLeavesParty(db, auth.character, targetState);
          if (leaveParty && !parsed.data.confirmPartyDeparture) {
            return errorResponse(409, PARTY_DEPARTURE_WARNING, {
              extra: { partyDepartureRequired: true },
            });
          }

          const corp = await findActiveResidentCeoCorporation(
            db,
            auth.character._id,
            auth.character.homeState
          );
          if (!corp) {
            return errorResponse(
              400,
              "You are not a CEO. Use the character relocation option instead."
            );
          }
          if (corp.primaryUnderwritingIncomingFunding || corp.bankUnderwritingFunding) {
            return errorResponse(
              409,
              "Primary underwriting cash is settling; retry relocation after settlement"
            );
          }
          const propertySectors = await corporateSectorsCollection(db)
            .find({ corporationId: corp._id })
            .toArray();

          // The CEO may still move alone; taking a private corporation along would
          // found private enterprise inside a command economy.
          const commandEconomyBlock = await commandEconomyRelocationBlock(
            db,
            corp,
            corp.countryId,
            targetState.countryId
          );
          if (commandEconomyBlock) {
            return errorResponse(400, commandEconomyBlock);
          }

          const isImperial = corp.ceoType === "imperial";
          if (paymentMethod === "imperial-free" && !isImperial) {
            return errorResponse(400, "Imperial-free payment only valid for imperial CEOs.");
          }

          const gameState = await getGameStateCore(db);
          const existingBondLease = corp.headquartersRelocationBondFunding;
          if (
            existingBondLease &&
            (existingBondLease.targetStateId !== normalizedTarget ||
              existingBondLease.targetCountryId !== targetState.countryId)
          ) {
            return errorResponse(
              409,
              "A relocation bond is awaiting publication; retry its original headquarters move"
            );
          }
          if (existingBondLease && paymentMethod !== "bond") {
            return errorResponse(
              409,
              "A relocation bond is awaiting publication; retry its original payment method"
            );
          }
          const currentTurn = existingBondLease?.turn ?? gameState?.currentTurn ?? 1;
          const fxByCurrency = await loadFxRatesByCurrency(db);
          const corpFxRate = fxRateForCorpFromMap(corp, fxByCurrency);

          // Helper returns cost in ₳; pass corpFxRate so JPY/GBP corps are normalized.
          const computedCost = computeCorpRelocationCost(corp, targetState.countryId, corpFxRate);
          const relocationCost = existingBondLease?.relocationCostAnchor ?? computedCost.cost;
          const crossCountry = existingBondLease?.crossCountry ?? computedCost.crossCountry;
          const effectiveCost = paymentMethod === "imperial-free" ? 0 : relocationCost;
          const now = new Date();

          let bondFaceValue: number | undefined;
          let couponRate: number | undefined;
          let creditRating: string | undefined;

          const baseCorpSet: Partial<Corporation> = {
            headquartersState: normalizedTarget,
            countryId: targetState.countryId,
            updatedAt: now,
          };

          // Cross-country cross-currency moves convert the corp's treasury + sectors
          // before cost is deducted; see player-relocate route for the full contract.
          const newCurrency = COUNTRY_CURRENCY_MAP[targetState.countryId] as
            CurrencyCode | undefined;
          const oldCurrency = resolveCorpLiquidCurrencyCode(corp);
          const needsCurrencyConversion =
            crossCountry && newCurrency !== undefined && newCurrency !== oldCurrency;

          // A construction loan is secured on its site, which stays where it is when
          // only the headquarters moves. An in-country or same-currency move leaves
          // the claimed sector rows untouched, so the loan may keep servicing.
          const allowFinancedConstructionClaims = !needsCurrencyConversion;
          if (
            hasProtectedRelocationProperty(
              propertySectors,
              corp._id,
              corp.headquartersRelocationBondFunding,
              { allowFinancedConstructionClaims }
            )
          ) {
            return errorResponse(
              409,
              "A site carries a construction loan repaid in this corporation's current currency. Moving headquarters to another currency must wait until the loan is repaid or the site is sold."
            );
          }

          // ── No-mutation validations first ──
          let currencyConversion: ConvertCorpCurrencySuccess | null = null;
          if (paymentMethod === "cash") {
            const capitalAnchor = corpLiquidCapitalToAnchor(corp.liquidCapital, corp, corpFxRate);
            if (capitalAnchor < effectiveCost) {
              return errorResponse(
                400,
                `Insufficient cash. Need ${effectiveCost.toLocaleString()}, have ${Math.round(corp.liquidCapital).toLocaleString()}.`
              );
            }
          }

          let bondPreflight: Awaited<ReturnType<typeof previewRelocationBond>> | null = null;
          if (paymentMethod === "bond" && existingBondLease) {
            bondPreflight = existingBondLease.preflight;
          } else if (paymentMethod === "bond") {
            bondPreflight = await previewRelocationBond(
              db,
              corp,
              effectiveCost,
              currentTurn,
              fxByCurrency
            );
            if (bondPreflight.cooldownTurnsRemaining != null) {
              return errorResponse(
                400,
                `Bond issuance on cooldown. ${bondPreflight.cooldownTurnsRemaining} turns remaining.`
              );
            }
            if (!bondPreflight.ok) {
              return errorResponse(
                400,
                `Bond issuance would exceed leverage limit. Current debt: ${Math.round(bondPreflight.existingDebt).toLocaleString()}, equity: ${Math.round(bondPreflight.totalEquity).toLocaleString()}.`
              );
            }
          }

          // ── Mutations ──
          let workingCorp: Corporation = corp;
          let workingFxRate = corpFxRate;
          let frozenBondLease = existingBondLease;
          if (needsCurrencyConversion && newCurrency) {
            const forexEnabled = await isForexEnabled();
            const convResult = await convertCorpCurrency(
              db,
              corp,
              newCurrency,
              fxByCurrency,
              now,
              forexEnabled,
              propertySectors
            );
            if (!convResult.ok) {
              return errorResponse(convResult.rateUnavailable ? 503 : 400, convResult.error);
            }
            currencyConversion = convResult;
            if (convResult.converted) {
              const refreshed = await corporationsCollection(db).findOne({ _id: corp._id });
              if (!refreshed) {
                return errorResponse(500, "Corporation not found after currency conversion");
              }
              workingCorp = refreshed;
              workingFxRate = fxRateForCorpFromMap(workingCorp, fxByCurrency);
            }
          }

          if (paymentMethod === "bond" && needsCurrencyConversion && !existingBondLease) {
            const postConversionPreflight = await previewRelocationBond(
              db,
              workingCorp,
              effectiveCost,
              currentTurn,
              fxByCurrency
            );
            if (
              postConversionPreflight.cooldownTurnsRemaining != null ||
              !postConversionPreflight.ok
            ) {
              return errorResponse(
                409,
                "Relocation bond capacity changed during currency conversion; retry"
              );
            }
            bondPreflight = postConversionPreflight;
          }

          const transitionSectors = relocationTransitionSectors(
            propertySectors,
            allowFinancedConstructionClaims
          );
          const hqTransitionKeys = needsCurrencyConversion
            ? null
            : await reserveSectorsForTransition(
                db,
                transitionSectors,
                "headquarters_relocation",
                `headquarters:${corp._id.toHexString()}:${targetState.countryId}:${normalizedTarget}`,
                true
              );
          if (!needsCurrencyConversion && !hqTransitionKeys) {
            return errorResponse(
              409,
              "A sector changed or acquired secured construction during relocation"
            );
          }

          try {
            if (paymentMethod === "cash") {
              const deltaInCorp = anchorToCorpLiquidCapital(
                effectiveCost,
                workingCorp,
                workingFxRate
              );
              const updateResult = await corporationsCollection(db).updateOne(
                {
                  _id: workingCorp._id,
                  liquidCapital: { $gte: deltaInCorp },
                  headquartersState: workingCorp.headquartersState,
                  liquidCurrencyCode: Object.hasOwn(workingCorp, "liquidCurrencyCode")
                    ? workingCorp.liquidCurrencyCode
                    : { $exists: false },
                  primaryUnderwritingIncomingFunding: { $exists: false },
                  bankUnderwritingFunding: { $exists: false },
                  headquartersRelocationBondFunding: { $exists: false },
                },
                { $set: baseCorpSet, $inc: { liquidCapital: -deltaInCorp } }
              );
              if (updateResult.matchedCount !== 1) {
                return errorResponse(
                  409,
                  "Primary underwriting cash is settling; retry relocation after settlement"
                );
              }
            } else if (paymentMethod === "bond") {
              if (!bondPreflight) {
                return errorResponse(500, "Internal bond-path error");
              }
              if (!frozenBondLease) {
                const operationKey = `hq-bond:${workingCorp._id.toHexString()}:${targetState.countryId}:${normalizedTarget}:${currentTurn}`;
                const acquiredLease = await acquireRelocationBondFundingLease(db, workingCorp, {
                  operationKey,
                  targetStateId: normalizedTarget,
                  targetCountryId: targetState.countryId,
                  turn: currentTurn,
                  relocationCostAnchor: effectiveCost,
                  crossCountry,
                  relocationSpreadAnchor: 0,
                  currencyCode: resolveCorpLiquidCurrencyCode(workingCorp) ?? "USD",
                  nativeFxRate: workingFxRate,
                  sourceCountryIdPresent: Object.hasOwn(workingCorp, "countryId"),
                  ...(Object.hasOwn(workingCorp, "countryId")
                    ? { sourceCountryId: workingCorp.countryId }
                    : {}),
                  sourceLiquidCurrencyCodePresent: Object.hasOwn(workingCorp, "liquidCurrencyCode"),
                  ...(Object.hasOwn(workingCorp, "liquidCurrencyCode")
                    ? { sourceLiquidCurrencyCode: workingCorp.liquidCurrencyCode }
                    : {}),
                  bondId: new ObjectId(),
                  preflight: bondPreflight,
                  ceoVacated: false,
                  ...(workingCorp.ceoId ? { ceoId: workingCorp.ceoId } : {}),
                  ...(workingCorp.ceoType ? { ceoType: workingCorp.ceoType } : {}),
                });
                if (!acquiredLease) {
                  return errorResponse(
                    409,
                    "Corporate funding changed during relocation; retry the move"
                  );
                }
                frozenBondLease = acquiredLease;
              }
              if (frozenBondLease.currencyCode !== resolveCorpLiquidCurrencyCode(workingCorp)) {
                return errorResponse(
                  409,
                  "The frozen relocation bond quote no longer matches corporate currency"
                );
              }
              const bondCommit = await runWithDbSession(db, async (session) => {
                if (!session) return { status: "transactions_unavailable" as const };
                const leaseFreeFilter = {
                  _id: workingCorp._id,
                  "headquartersRelocationBondFunding.operationKey": frozenBondLease!.operationKey,
                  ...relocationBondSourceSnapshotFilter(frozenBondLease!),
                  ...(frozenBondLease!.ceoId
                    ? {
                        ceoId: frozenBondLease!.ceoId,
                        ...(frozenBondLease!.ceoType !== undefined
                          ? { ceoType: frozenBondLease!.ceoType }
                          : { ceoType: { $exists: false } }),
                      }
                    : { ceoId: { $exists: false }, ceoType: { $exists: false } }),
                  primaryUnderwritingIncomingFunding: { $exists: false },
                  bankUnderwritingFunding: { $exists: false },
                };
                const leaseFree = await corporationsCollection(db).findOne(leaseFreeFilter, {
                  projection: { _id: 1 },
                  session,
                });
                if (!leaseFree) return { status: "underwriting_busy" as const };

                const frozenFxByCurrency = new Map(fxByCurrency);
                frozenFxByCurrency.set(
                  frozenBondLease!.currencyCode,
                  frozenBondLease!.nativeFxRate
                );
                const bondResult = await issueRelocationBond(
                  db,
                  workingCorp,
                  frozenBondLease!.relocationCostAnchor,
                  frozenBondLease!.turn,
                  frozenBondLease!.preflight,
                  frozenFxByCurrency,
                  session,
                  frozenBondLease!.bondId
                );
                if (!bondResult.ok)
                  return { status: "bond_refused" as const, response: bondResult.response };
                const netDelta = anchorToCorpLiquidCapital(
                  bondResult.data.bondFaceValue - frozenBondLease!.relocationCostAnchor,
                  workingCorp,
                  frozenBondLease!.nativeFxRate
                );
                const updateResult = await corporationsCollection(db).updateOne(
                  leaseFreeFilter,
                  {
                    $set: baseCorpSet,
                    $unset: { headquartersRelocationBondFunding: "" },
                    $inc: { liquidCapital: netDelta },
                  },
                  { session }
                );
                if (updateResult.matchedCount !== 1)
                  throw new RelocationUnderwritingLeaseConflict();
                return { status: "committed" as const, data: bondResult.data };
              }).catch((error: unknown) => {
                if (error instanceof RelocationUnderwritingLeaseConflict) {
                  return { status: "underwriting_busy" as const };
                }
                throw error;
              });
              if (bondCommit.status === "transactions_unavailable") {
                return errorResponse(
                  503,
                  "Bond relocation requires atomic database transactions; try again later"
                );
              }
              if (bondCommit.status === "underwriting_busy") {
                return errorResponse(
                  409,
                  "Primary underwriting cash is settling; retry relocation after settlement"
                );
              }
              if (bondCommit.status === "bond_refused") {
                await releaseRelocationBondFundingLease(
                  db,
                  workingCorp._id,
                  frozenBondLease.operationKey
                );
                return bondCommit.response;
              }
              bondFaceValue = bondCommit.data.bondFaceValue;
              couponRate = bondCommit.data.couponRate;
              creditRating = bondCommit.data.creditRating;
            } else {
              // imperial-free — no payment, no bond, just move
              const updateResult = await corporationsCollection(db).updateOne(
                {
                  _id: workingCorp._id,
                  primaryUnderwritingIncomingFunding: { $exists: false },
                  bankUnderwritingFunding: { $exists: false },
                  headquartersRelocationBondFunding: { $exists: false },
                },
                { $set: baseCorpSet }
              );
              if (updateResult.matchedCount !== 1) {
                return errorResponse(
                  409,
                  "Primary underwriting cash is settling; retry relocation after settlement"
                );
              }
            }
          } finally {
            if (hqTransitionKeys) {
              await Promise.all(
                transitionSectors.map((sector, index) =>
                  releaseConstructionPropertyTransition(db, sector._id, hqTransitionKeys[index])
                )
              );
            }
          }

          const outcome = await performRelocation(db, auth.character, targetState, {
            skipCeoResignForCorpId: corp._id,
            leaveParty,
          });

          await afterCommit(db, () =>
            logWireEvent(
              "corporation_relocated",
              `RELOCATION: ${corp.name} and CEO move to ${targetState.name}, ${formatFundsCompact(Math.round(effectiveCost))}`,
              { href: `/corporation/${corp.sequentialId ?? corp._id}` }
            )
          );

          const notes: string[] = [];
          if (outcome.resignedFromOffice)
            notes.push(`Resigned from ${outcome.resignedFromOffice}.`);
          if (outcome.chairResignedFrom)
            notes.push(`Resigned as central bank chair (${outcome.chairResignedFrom}).`);
          if (outcome.leftPartyName) notes.push(`Left ${outcome.leftPartyName}; now independent.`);
          // A general who moves abroad loses the command, and the move has to say so:
          // it is the one consequence with units and a war attached to it.
          if (outcome.relinquishedCommands.length > 0)
            notes.push(`Gave up command of ${outcome.relinquishedCommands.join(", ")}.`);

          // Cooldown begins now (72 turns). Project from real time → drift-immune.
          return NextResponse.json({
            success: true,
            character: {
              homeState: normalizedTarget,
              homeStateName: targetState.name,
              cooldownUntil: new Date(
                Date.now() + RELOCATION_COOLDOWN_TURNS * MS_PER_TURN
              ).toISOString(),
              notes,
              countryChanged: outcome.countryChanged,
              withdrawnGeneralElections: outcome.withdrawnGeneralElections,
              withdrawnStatePartyElections: outcome.withdrawnStatePartyElections,
              withdrawnNationalPartyElections: outcome.withdrawnNationalPartyElections,
              withdrawnCommitteeElections: outcome.withdrawnCommitteeElections,
              resignedFromOffice: outcome.resignedFromOffice,
              chairResignedFrom: outcome.chairResignedFrom,
              leftPartyName: outcome.leftPartyName,
            },
            corporation: {
              corpId: corp._id.toString(),
              corpName: corp.name,
              newHeadquarters: normalizedTarget,
              newHeadquartersName: targetState.name,
              newCountryId: targetState.countryId,
              cost: effectiveCost,
              crossCountry,
              paymentMethod,
              ...(bondFaceValue !== undefined ? { bondFaceValue, couponRate, creditRating } : {}),
              currencyConversion: currencyConversion?.converted
                ? {
                    from: currencyConversion.fromCurrency,
                    to: currencyConversion.toCurrency,
                    scale: currencyConversion.scale,
                    sectorsConverted: currencyConversion.sectorsConverted,
                    ordersCancelled: currencyConversion.ordersCancelled,
                    listingsCancelled: currencyConversion.listingsCancelled,
                  }
                : null,
            },
          });
        },
        auth.character
      );
    });
  } catch (error) {
    if (error instanceof PartyTerritoryError) return errorResponse(409, error.message);
    return handleRouteError(error);
  }
}
