import { isGovernmentContractsEnabled } from "@/lib/governmentContracts/featureFlag";
import { maxTechTierForPreset } from "@/lib/admin/seed/seedMilitaryUnits";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { ObjectId } from "mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { lotPrice } from "@/lib/military/arsenal";
import { loadDefencePriceRatios } from "@/lib/military/defencePriceRatios";
import {
  defenceLiveLotFloor,
  suggestedDefenceMaximumPricePerLot,
} from "@/lib/governmentContracts/defenceLiveFloor";
import { militaryPriceAnchor } from "@/lib/military/procurement";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { contractContext, contractRouteError, privateJson } from "@/lib/governmentContracts/api";
import { managementAuthority } from "@/lib/governmentContracts/authority";
import { getResourceContractAuthority } from "@/lib/extraction/contractAuthority";
import { loadContractIssuanceSettings } from "@/lib/extraction/featureFlag";
import { contractCurrencyQuotes } from "@/lib/governmentContracts/presentation";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { extractionCapacityQuote } from "@/lib/governmentContracts/rules/presentation";
import { defenceContractWindow } from "@/lib/military/defenceContractLimits";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import type { Document } from "mongodb";
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const { db, countryId, turn, game } = await contractContext(code);
    const enabled = await isGovernmentContractsEnabled(db);
    const user = await getAuthUserWithCharacter();
    const currency = await contractCurrencyQuotes(
      db,
      countryId,
      game?.preset ?? DEFAULT_SEED_PRESET
    );
    const states = await stateResourceCapacityCollection<Document>(db)
      .find({ countryId }, { projection: { stateId: 1, resources: 1 } })
      .toArray();
    const settings = await loadContractIssuanceSettings(db);
    const authority = await getResourceContractAuthority(db, countryId);
    const defence =
      !!user &&
      !!(await managementAuthority(
        db,
        countryId,
        { type: "defence", component: "ground", lots: 1, grade: 0, maximumPricePerLot: 1 },
        user
      ));
    const national =
      !!user &&
      settings.contractIssuanceEnabled &&
      authority !== "state" &&
      !!(await managementAuthority(
        db,
        countryId,
        {
          type: "extraction",
          stateId: "",
          resource: "oil",
          share: 0.01,
          termTurns: 24,
          royaltyRatePerTurn: 0,
          minimumSigningFeeAnchor: 0,
        },
        user,
        "national"
      ));
    const regional =
      user && settings.contractIssuanceEnabled && authority !== "national"
        ? await Promise.all(
            states.map(async (s) => ({
              stateId: s.stateId,
              allowed: !!(await managementAuthority(
                db,
                countryId,
                {
                  type: "extraction",
                  stateId: s.stateId,
                  resource: "oil",
                  share: 0.01,
                  termTurns: 24,
                  royaltyRatePerTurn: 0,
                  minimumSigningFeeAnchor: 0,
                },
                user,
                "state"
              )),
            }))
          )
        : [];
    const regionalStateIds = new Set(regional.filter((s) => s.allowed).map((s) => s.stateId));
    const budget = defence
      ? await federalBudgetCollection(db).findOne(
          { countryId },
          { projection: { gdp: 1, militaryPriceBaselineGdp: 1, defenseAppropriation: 1 } }
        )
      : null;
    const defenceAnchorPrice = budget
      ? lotPrice(countryId, militaryPriceAnchor(budget.gdp, budget.militaryPriceBaselineGdp))
      : null;
    const defencePriceRatios =
      defence && defenceAnchorPrice != null ? await loadDefencePriceRatios(db) : null;
    const defenceComponents = ["ground", "naval", "air", "rocket", "space", "marine"] as const;
    const defenceSuggestedMaximumByGrade =
      defence && defenceAnchorPrice != null && defencePriceRatios
        ? Object.fromEntries(
            ([0, 1, 2, 3] as const).map((grade) => {
              let liveFloor: number | null = null;
              for (const component of defenceComponents) {
                const floor = defenceLiveLotFloor({
                  component,
                  grade,
                  anchor: defenceAnchorPrice,
                  ratios: defencePriceRatios,
                });
                if (floor != null)
                  liveFloor = liveFloor == null ? floor : Math.max(liveFloor, floor);
              }
              return [
                grade,
                suggestedDefenceMaximumPricePerLot({
                  anchor: defenceAnchorPrice,
                  grade,
                  liveFloor,
                }),
              ];
            })
          )
        : null;
    const corps = user
      ? await corporationsCollection(db)
          .find(
            { userId: new ObjectId(user.userId), ceoVacant: { $ne: true } },
            {
              projection: {
                name: 1,
                countryId: 1,
                type: 1,
                sequentialId: 1,
                liquidCurrencyCode: 1,
              },
            }
          )
          .toArray()
      : [];
    const sectors = corps.length
      ? await corporateSectorsCollection(db)
          .find(
            { corporationId: { $in: corps.map((c) => c._id) } },
            { projection: { corporationId: 1, stateId: 1, sectorType: 1, strategyId: 1 } }
          )
          .toArray()
      : [];
    return privateJson({
      enabled,
      currentTurn: turn,
      currencyQuote: currency.government,
      defence,
      defenceAnchorPrice,
      defenceSuggestedMaximumByGrade,
      maximumGrade: maxTechTierForPreset(game?.preset ?? DEFAULT_SEED_PRESET),
      uncommittedAppropriation: budget
        ? Math.max(
            0,
            (budget.defenseAppropriation?.balance ?? 0) -
              (budget.defenseAppropriation?.encumbered ?? 0)
          )
        : null,
      nationalExtraction: national,
      extractionEnabled: settings.contractIssuanceEnabled,
      regionalExtraction: regionalStateIds.size > 0,
      window: defenceContractWindow(countryId, turn),
      states: states
        .filter((s) => national || regionalStateIds.has(s.stateId))
        .map((s) => ({
          stateId: s.stateId,
          resources: Object.keys(s.resources ?? {}).filter((r) => s.resources[r] > 0),
          capacity: Object.fromEntries(
            Object.entries(s.resources ?? {}).map(([r, units]) => [
              r,
              extractionCapacityQuote(units as number, 1)?.totalDailyUnits ?? null,
            ])
          ),
        })),
      corporations: corps.map((c) => ({
        _id: c._id.toHexString(),
        name: c.name,
        countryId: c.countryId,
        type: c.type,
        currencyQuote: currency.quote(resolveCorpLiquidCurrencyCode(c)),
        sectors: sectors
          .filter((s) => s.corporationId.equals(c._id))
          .map((s) => ({
            _id: s._id.toHexString(),
            stateId: s.stateId,
            type: s.sectorType,
            strategyId: s.strategyId,
          })),
      })),
    });
  } catch (e) {
    return contractRouteError(e, request);
  }
}
