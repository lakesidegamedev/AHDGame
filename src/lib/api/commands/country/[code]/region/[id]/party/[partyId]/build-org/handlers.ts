import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { errorResponse } from "@/lib/api/errors";
import { logger } from "@/lib/observability/logger";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { crossCountryActionGuard } from "@/lib/api/crossCountryGuard";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isNonPartyOrganizationUsRegion } from "@/lib/constants/states";
import type { OrgRegLedger } from "@/lib/db/types/orgRegLedger";
import { findPartyBySequentialId, findStatePartyOrgRow } from "@/lib/db/partyLookup";
import { checkPartyPresence } from "@/lib/turn/partyOrg/presence";
import { ensureStatePartyOrgRow } from "@/lib/turn/partyOrg/ensureStatePartyOrgRow";
import { getGameState } from "@/lib/gameState";
import { spendPoliticalStrength } from "@/lib/parties/commands/spendPoliticalStrength";
import {
  canSpendOnStateParty,
  resolveBuildOrgScope,
  resolveBuildOrgScopeEligibility,
  canProxyVacantStateBuildOrg,
  resolveSpenderScopeEligibility,
} from "@/lib/parties/access";
import { BUILD_ORG_BASE_PS_COST, effectivePsCost } from "@/lib/politicalStrength/strengthConstants";
import {
  clampFundedFraction,
  orgBuildCashPrice,
  resolveOrgBuildFunding,
} from "@/lib/politicalStrength/buildOrgFunding";
import { chargeOrgBuildFunds } from "@/lib/parties/commands/chargeOrgBuildFunds";
import { resolveOrgBuildSizeMultiplier } from "@/lib/politicalStrength/orgBuildStateSize";
import { computeBuildOrgPreview } from "@/lib/turn/politicalStrength/computeBuildOrgPreview";
import { buildOrganizationBucket } from "@/lib/parties/commands/buildOrganizationBucket";
import { invalidateStateOverviewCache } from "@/lib/states/overview/getStateOverview";
import { invalidateRegionPartyOrgCache } from "@/lib/states/regionPartyOrgCache";
import { afterCommit } from "@/lib/db/sessionDb";
import { organizationOpeningRefusal } from "@/lib/parties/rules/organizationOpening";
import { ORG_BUILD_UNITS_PER_CLICK } from "@/lib/constants/partyOrg";
import { partyStrengthPressureCollection } from "@/lib/db/repositories/partyStrengthPressure";
import { orgRegLedgerCollection } from "@/lib/db/repositories/orgRegLedger";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { charactersCollection } from "@/lib/db/repositories/characters";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

/**
 * POST /api/country/[code]/region/[id]/party/[partyId]/build-org —
 * spend PS to deposit one fixed contribution unit in the party's regional Org
 * bucket. Org% is derived from accumulated units, so new investment dilutes
 * established shares proportionally instead of directly poaching points.
 *
 * Acceptance:
 *  - PS debit + per-state pressure ladder via `spendPoliticalStrength`
 *  - One fixed contribution unit and inactivity-clock reset per successful click
 *  - Every resulting cached Org-share change is written to `orgRegLedger`
 *  - Auth: state chair / vice-chair / national chair / vice-chair / admin
 */
const buildOrgBodySchema = z.object({
  psPool: z.enum(["state", "national"]).optional(),
  count: z.number().int().min(1).max(10).optional(),
});

async function buildOnce(
  body: z.infer<typeof buildOrgBodySchema>,
  { params }: RouteParams,
  skipRateLimit: boolean,
  includePreview: boolean
) {
  const { code, id: regionId, partyId } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) {
    return errorResponse(400, "Invalid country code");
  }

  const authResult = await requireAuthWithCharacter();
  if (!authResult.ok) return authResult.response;
  const authUser = authResult.user;

  // Party sequentialId is unique per country, so foreign party ids collide with same-id parties here. Block cross-country actors (admins included) first.
  const crossCountry = crossCountryActionGuard(authUser.character, countryId);
  if (crossCountry) return crossCountry;

  const rateLimit = skipRateLimit
    ? { ok: true as const }
    : checkRateLimit(
        `api/country/[code]/region/[id]/party/[partyId]/build-org:${authUser.userId}`,
        60,
        60_000
      );
  if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

  const psPool = body.psPool;

  const upperRegionId = regionId.toUpperCase();
  const rootDb = await getDb();
  return withAtomicEconomicCommand(rootDb, async (db) => {
    const gameState = await getGameState(db);
    const openingRefusal = organizationOpeningRefusal(
      gameState?.currentTurn,
      gameState?.preIteration?.active
    );
    if (openingRefusal) return errorResponse(409, openingRefusal);
    // Resolve spender party + its state-party row. The row MAY be absent: the
    // seed deliberately omits some (Land, party) pairs that don't organize
    // there historically (e.g. CDU stays out of Bayern under the CDU/CSU Union
    // pact). Presence, not row-existence, is the real gate, so we bootstrap the
    // row below once presence + auth pass.
    const spenderParty = await findPartyBySequentialId(db, partyId, countryId);
    if (!spenderParty) return errorResponse(404, "Party not found");
    // Resolve by the `{countryId, stateId, partyId}` triple with a compound-`_id`
    // fallback. A field-triple-only read here is what let Build Org poach a
    // drifted row's org from the WRONG party's balance (ticket #1256): the row
    // the party page displayed (`_id NW_1`, partyId "6" = SPD) counted as a
    // rival while SED's own numbers sat on a stale `_id NW_7`.
    let spenderRow = await findStatePartyOrgRow(db, countryId, upperRegionId, spenderParty);

    // Organizational Foothold rule (plan §"Glossary"): a party may only
    // grow Org in a state once it has at least one player or NPP / elected
    // official there. Checked LIVE rather than via the cached
    // `statePartyOrg.hasPresence` flag, which only refreshes on membership
    // events and can lag — leaving a real player/official wrongly blocked.
    const hasPresence = await checkPartyPresence(
      db,
      upperRegionId,
      String(spenderParty.sequentialId)
    );
    if (!hasPresence) {
      return errorResponse(
        400,
        "Cannot build org without presence in this state. Establish a player or elected official here first."
      );
    }

    // Reject US regions outside the party-organization jurisdiction set before
    // reaching the SSOT chokepoint. DC is supported even though it elects no
    // congressional or state offices.
    if (isNonPartyOrganizationUsRegion(countryId, upperRegionId)) {
      return errorResponse(400, "This US region does not support a party organization.");
    }

    // Auth: state chair / state vice / state campaigner / national chair /
    // national vice / national campaigner / admin. (Treasurer excluded.)
    // `canSpendOnStateParty` tolerates a null row — with no row there are no
    // state-tier officers, so a missing-row state is authorized only for
    // national-tier roles (chair / vice / campaigner) or admin.
    if (!canSpendOnStateParty(spenderParty, spenderRow, authUser)) {
      return errorResponse(
        403,
        "Only the party chair, vice chair, an assigned campaigner, or admin can build org"
      );
    }

    // Presence confirmed + authorized but no seeded row → bootstrap it at 0%
    // Org so the party can begin organizing in this state. Idempotent upsert.
    if (!spenderRow) {
      spenderRow = await ensureStatePartyOrgRow(db, {
        countryId,
        stateId: upperRegionId,
        party: spenderParty,
        hasPresence: true,
      });
    }

    const ownId = String(spenderParty.sequentialId);
    const currentTurn = gameState?.currentTurn ?? 0;
    const now = new Date();

    // National-tier roles (chair / vice / campaigner) pay from the national
    // party PS pool; state-tier roles pay from the per-state PS pool. A dual-role
    // officer (national + state) may pick a pool via `psPool`. Honor an explicit
    // choice only when the spender is actually eligible for that tier; reject a
    // tampered / ineligible choice rather than silently charging the wrong pool.
    const eligibility = resolveBuildOrgScopeEligibility(spenderParty, spenderRow, authUser);
    if (psPool === "national" && !eligibility.national) {
      return errorResponse(
        403,
        "Spending the national pool is limited to the party's national officers. You need to be its national chair, vice chair or campaigner. Switch to the state pool, or ask a party leader to appoint you."
      );
    }
    if (psPool === "state" && !eligibility.state) {
      return errorResponse(
        403,
        "Spending a state pool is limited to that state's party officers. You need to be its state chair, vice chair or campaigner. Ask a party leader to appoint you from the party's management page."
      );
    }
    const preferred =
      psPool === "national" ? "national-targeted" : psPool === "state" ? "state" : undefined;
    const scope = resolveBuildOrgScope(spenderParty, spenderRow, authUser, preferred);
    const proxySpend =
      psPool === "state" &&
      canProxyVacantStateBuildOrg(spenderParty, spenderRow, authUser) &&
      !resolveSpenderScopeEligibility(spenderParty, spenderRow, authUser).state;
    if (proxySpend) {
      if (
        spenderRow.countryId !== countryId ||
        spenderRow.stateId !== upperRegionId ||
        spenderRow.partyId !== ownId
      )
        return errorResponse(409, "The state party record does not match this region and party.");
      if (!(await checkPartyPresence(db, upperRegionId, ownId, countryId)))
        return errorResponse(400, "This party has no presence in this region.");
      const actorId = authUser.character._id;
      const partyFence = await politicalPartiesCollection(db).updateOne(
        { _id: spenderParty._id, $or: [{ chairId: actorId }, { viceChairId: actorId }] },
        { $inc: { stateProxyBuildRevision: 1 } }
      );
      const characterFence = await charactersCollection(db).updateOne(
        { _id: actorId, party: ownId, countryId: authUser.character.countryId ?? null },
        { $inc: { stateProxyBuildRevision: 1 } }
      );
      if (partyFence.matchedCount !== 1 || characterFence.matchedCount !== 1)
        return errorResponse(409, "Party leadership or membership changed. Refresh and try again.");
    }

    // Cash gate: price the build before spending PS so an unaffordable click is refused free, with no PS debit or pressure escalation. Read the pressure ladder here so the quote matches what spendPoliticalStrength will charge.
    const pressureRow = await partyStrengthPressureCollection(db).findOne({
      _id: `${countryId}_${spenderParty.sequentialId}_${upperRegionId}`,
    });
    const quotedPsCost = effectivePsCost(BUILD_ORG_BASE_PS_COST, pressureRow?.value ?? 0);
    // Organizing a large state costs more than a small one — see
    // `ORG_BUILD_SIZE_MULTIPLIER_MIN`. Resolved once and reused for the charge
    // below so the gate and the debit price the click identically.
    const sizeMultiplier = await resolveOrgBuildSizeMultiplier(db, countryId, upperRegionId);
    const quotedPrice = orgBuildCashPrice(countryId, scope, quotedPsCost, sizeMultiplier);
    const payingTreasury =
      scope === "state" ? (spenderRow.treasury ?? 0) : (spenderParty.treasury ?? 0);
    const funding = resolveOrgBuildFunding({ price: quotedPrice, treasury: payingTreasury });
    if (!funding.ok) {
      return errorResponse(
        400,
        scope === "state"
          ? "This state party cannot afford to organize here. Build Org costs money as well as Political Strength; top up the state treasury or ask the national party for a transfer."
          : "The national party cannot afford to organize here. Build Org costs money as well as Political Strength; raise funds before building again."
      );
    }

    // Spend PS via the shared command (debits PS, escalates pressure, writes ledger).
    const spendResult = await spendPoliticalStrength(
      {
        countryId,
        partyId: String(spenderParty.sequentialId),
        scope,
        requireVacantStateOffices: proxySpend,
        stateId: upperRegionId,
        baseCost: BUILD_ORG_BASE_PS_COST,
        action: "build-org",
        now,
        turn: currentTurn,
      },
      db
    );
    if (!spendResult.ok) {
      if (spendResult.reason === "vacancy-changed")
        return errorResponse(409, "A state party officer has taken office. Refresh and try again.");
      if (spendResult.reason === "insufficient-ps") {
        return errorResponse(
          400,
          `Insufficient PS: need ${spendResult.effectiveCost}, have ${spendResult.currentPoliticalStrength.toFixed(2)}`
        );
      }
      return errorResponse(400, `Spend failed: ${spendResult.reason}`);
    }

    // Charge the cash. Priced off the PS cost the spend ACTUALLY paid, so the two
    // halves of the bill always agree even if a concurrent click nudged the ladder
    // between the quote above and the debit. `chargeOrgBuildFunds` never
    // overdraws: it takes what is there and reports it.
    const chargePrice = orgBuildCashPrice(
      countryId,
      scope,
      spendResult.effectiveCost,
      sizeMultiplier
    );
    const { charged } = await chargeOrgBuildFunds(
      {
        countryId,
        partyId: String(spenderParty.sequentialId),
        scope,
        stateRowId: String(spenderRow._id),
        amount: chargePrice,
        memo: `Build Org (${upperRegionId})`,
        initiatedBy: {
          type: "character",
          id: String(authUser.character._id),
          label: authUser.character.name,
        },
        turn: currentTurn,
        now,
      },
      db
    );

    // Realized funded share. Floored at `ORG_BUILD_MIN_FUNDED_FRACTION` because the
    // PS is already spent by this point — a treasury drained by a concurrent debit
    // must still leave the click worth something rather than turning committed PS
    // into zero Org.
    const fundedFraction = chargePrice > 0 ? clampFundedFraction(charged / chargePrice) : 1;

    const bucketResult = await buildOrganizationBucket(db, {
      countryId,
      stateId: upperRegionId,
      partyId: ownId,
      stateRowId: spenderRow._id,
      currentTurn,
      now,
    });
    if (!bucketResult) {
      return errorResponse(500, "Organization bucket update failed");
    }
    // The region page and the State Overview tab cache party shares for 30
    // seconds. A refresh straight after a build must not serve the snapshot
    // taken before the click, which would show the builder's share falling and
    // every rival's share rising until the cache expired.
    await afterCommit(db, () => {
      invalidateStateOverviewCache(db, { countryId, stateId: upperRegionId });
      invalidateRegionPartyOrgCache(db, countryId, upperRegionId);
    });
    const rowById = new Map(bucketResult.sourceRows.map((row) => [row._id, row]));
    const ownResult = bucketResult.rows.find((row) => row.id === spenderRow._id);
    if (!ownResult) {
      return errorResponse(500, "Organization bucket update failed");
    }

    const changedRows = bucketResult.rows.filter(
      (row) => row.id === spenderRow._id || Math.abs(row.delta) >= 0.00005
    );
    if (changedRows.length > 0) {
      await orgRegLedgerCollection(db).insertMany(
        changedRows.map((row) => {
          const stored = rowById.get(row.id);
          const isSpender = row.id === spenderRow._id;
          return {
            _id: new ObjectId(),
            turn: currentTurn,
            countryId,
            stateId: upperRegionId,
            partyId: stored?.partyId ?? ownId,
            metric: "org" as const,
            delta: row.delta,
            value: row.organization,
            source: isSpender ? ("action" as const) : ("passive" as const),
            actorId: isSpender ? authUser.character._id : null,
            note: isSpender
              ? scope === "national-targeted"
                ? "action:build-org:national"
                : "action:build-org:state"
              : `dilution:build-org:by:${spenderParty.sequentialId}`,
            createdAt: now,
          } satisfies OrgRegLedger;
        })
      );
    }

    const dilutionRows = bucketResult.rows
      .filter((row) => row.id !== spenderRow._id && row.delta < 0)
      .map((row) => ({
        partyId: rowById.get(row.id)?.partyId ?? row.id,
        loss: Math.abs(row.delta),
        newOrg: row.organization,
      }));
    const dilutedPartyIds = [
      ...new Set(dilutionRows.map((row) => parseInt(row.partyId, 10)).filter(Number.isInteger)),
    ];
    const dilutedParties = dilutedPartyIds.length
      ? await politicalPartiesCollection(db)
          .find(
            { countryId, sequentialId: { $in: dilutedPartyIds } },
            { projection: { _id: 0, sequentialId: 1, name: 1, abbreviation: 1 } }
          )
          .toArray()
      : [];
    const dilutedPartyById = new Map(dilutedParties.map((party) => [party.sequentialId, party]));
    const dilutions = dilutionRows.map((row) => {
      const party = dilutedPartyById.get(parseInt(row.partyId, 10));
      return party ? { ...row, partyName: party.name, abbreviation: party.abbreviation } : row;
    });

    const quote = includePreview
      ? {
          nextPreview: await computeBuildOrgPreview(db, {
            countryId,
            upperRegionId,
            spenderParty: (await findPartyBySequentialId(db, partyId, countryId)) ?? spenderParty,
            authUser,
            preferredScope: scope,
            world: gameState,
          }),
        }
      : { previewScope: scope };

    return NextResponse.json({
      ok: true,
      psCost: spendResult.effectiveCost,
      newPS: spendResult.newPoliticalStrength,
      newPressure: spendResult.newPressure,
      cashPrice: chargePrice,
      cashCost: charged,
      fundedFraction,
      contributionUnits: ORG_BUILD_UNITS_PER_CLICK,
      organizationUnits: ownResult.organizationUnits,
      orgGain: ownResult.delta,
      newOrg: ownResult.organization,
      dilutions,
      ...quote,
    });
  });
}

/** A bounded batch reuses each single spend, including its live pressure and funding checks. */
export async function POST(request: Request, context: RouteParams) {
  let raw: unknown;
  try {
    const text = await request.text();
    raw = text.trim() ? JSON.parse(text) : {};
  } catch {
    return errorResponse(400, "Invalid JSON body");
  }
  const parsed = buildOrgBodySchema.safeParse(raw);
  if (!parsed.success) return errorResponse(400, parsed.error.issues[0]?.message ?? "Invalid body");
  const count = parsed.data.count ?? 1;
  let completed = 0;
  let psCost = 0;
  let cashCost = 0;
  let cashPrice = 0;
  const dilutions = new Map<string, { partyId: string; loss: number; newOrg: number }>();
  let orgGain = 0;
  let contributionUnits = 0;
  let last: Record<string, unknown> = {};
  let stopReason: string | undefined;
  for (let index = 0; index < count; index++) {
    const response = await buildOnce(parsed.data, context, index > 0, index === count - 1);
    if (count === 1) return response;
    const result = await response.json();
    if (!response.ok) {
      if (completed === 0) return NextResponse.json(result, { status: response.status });
      stopReason = result.error ?? "The next build could not be completed.";
      break;
    }
    completed++;
    last = result;
    psCost += result.psCost;
    cashCost += result.cashCost;
    cashPrice += result.cashPrice;
    for (const row of result.dilutions ?? []) {
      const previous = dilutions.get(row.partyId);
      dilutions.set(row.partyId, { ...row, loss: row.loss + (previous?.loss ?? 0) });
    }
    orgGain += result.orgGain;
    contributionUnits += result.contributionUnits;
  }
  const { previewScope, ...lastBuild } = last;
  let nextPreview = lastBuild.nextPreview;
  // A partial batch stopped before the final click could quote the next build.
  // Read that estimate once, after preserving the charges that already committed.
  if (previewScope === "state" || previewScope === "national-targeted") {
    try {
      const auth = await requireAuthWithCharacter();
      if (auth.ok) {
        const { code, id, partyId } = await context.params;
        const countryId = code.toUpperCase() as CountryId;
        const db = await getDb();
        const spenderParty = await findPartyBySequentialId(db, partyId, countryId);
        if (spenderParty) {
          nextPreview = await computeBuildOrgPreview(db, {
            countryId,
            upperRegionId: id.toUpperCase(),
            spenderParty,
            authUser: auth.user,
            preferredScope: previewScope,
          });
        }
      }
    } catch (error) {
      // The client can refetch the estimate. A preview failure cannot undo the batch.
      logger.warn("build-org", "Could not load the next Organization build estimate", { error });
    }
  }
  return NextResponse.json({
    ...lastBuild,
    nextPreview,
    requested: count,
    completed,
    stopReason,
    psCost,
    cashCost,
    orgGain,
    contributionUnits,
    cashPrice,
    fundedFraction: cashPrice > 0 ? cashCost / cashPrice : 1,
    dilutions: [...dilutions.values()],
  });
}
