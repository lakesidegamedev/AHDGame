import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import {
  OPERATING_SECTOR_TYPES,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import type { Corporation } from "@/lib/db/types/corporation";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { opposedBelligerents } from "@/lib/military/occupation";
import type { EthicsCorporation } from "../corporateEthics";
import {
  LICENCE_ACTIONS,
  licenceExpiryTurn,
  supportedJustification,
  type BanEvidence,
  type BanJustification,
  type LicenceAction,
} from "../rules/foreignOperatingLicense";
import { boundSession } from "@/lib/db/sessionDb";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { foreignOperationsRestrictionsCollection } from "@/lib/db/repositories/foreignOperationsRestrictions";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { foreignOperationsRestrictionId } from "./store";

export type ForeignOperationPolicyResult =
  | { ok: true; changed: false }
  | { ok: true; changed: true; company?: SanctionedCompany; justification?: BanJustification }
  | { ok: false; status: number; error: string };

const COMPANY_PROJECTION = {
  name: 1,
  userId: 1,
  sequentialId: 1,
  countryId: 1,
  boardReputation: 1,
  antitrustCase: 1,
  antitrustDivestiture: 1,
  loanDefaultCount: 1,
} as const;

export type SanctionedCompany = EthicsCorporation &
  Pick<Corporation, "name" | "userId" | "sequentialId" | "countryId">;

async function loadBanEvidence(
  db: Db,
  host: CountryId,
  company: SanctionedCompany,
  currentTurn: number
): Promise<BanEvidence> {
  const [conflicts, embargo] = await Promise.all([
    conflictsCollection(db)
      .find({ status: { $ne: "resolved" } }, { projection: { sideA: 1, sideB: 1 } })
      .toArray(),
    tradeEmbargoesCollection(db).findOne(
      {
        sourceCountry: host,
        targetCountry: company.countryId,
        $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }],
      },
      { projection: { _id: 1 } }
    ),
  ]);
  return {
    atWar: conflicts.some((conflict) => opposedBelligerents(conflict, host, company.countryId)),
    embargoed: embargo != null,
    antitrustRecord: company.antitrustCase != null || company.antitrustDivestiture != null,
  };
}

/** The authorized shell must run this and its ministerial charge in one transaction. */
export async function setForeignOperationPolicy(
  db: Db,
  input: {
    hostCountryId: CountryId;
    corporationId: ObjectId;
    /** "all" covers every industry in one order. */
    sectorType: OperatingSectorType | "all";
    actorId: ObjectId;
    enabled: boolean;
    action?: LicenceAction;
    justification?: BanJustification;
    durationTurns?: number;
  }
): Promise<ForeignOperationPolicyResult> {
  if (!boundSession(db)) throw new Error("Foreign operation policy requires a transaction");
  const fence = await fenceEconomicTurn(db);
  if (fence) return fence;
  const sectorTypes = input.sectorType === "all" ? OPERATING_SECTOR_TYPES : [input.sectorType];
  const idFor = (sectorType: OperatingSectorType) =>
    foreignOperationsRestrictionId(input.hostCountryId, sectorType, input.corporationId);
  const ids = sectorTypes.map(idFor);
  const policies = foreignOperationsRestrictionsCollection(db);
  if (!input.enabled) {
    const result = await policies.deleteMany({ _id: { $in: ids } });
    return { ok: true, changed: result.deletedCount > 0 };
  }
  const [corporation, clock, existing] = await Promise.all([
    corporationsCollection(db).findOne<SanctionedCompany>(
      { _id: input.corporationId },
      { projection: COMPANY_PROJECTION }
    ),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    policies.find({ _id: { $in: ids } }).toArray(),
  ]);
  if (!corporation) return { ok: false, status: 404, error: "Corporation not found." };
  if (!corporation.countryId || corporation.countryId === input.hostCountryId)
    return { ok: false, status: 400, error: "Choose a corporation based in another country." };
  if (!clock || !Number.isSafeInteger(clock.currentTurn) || clock.currentTurn < 0)
    return { ok: false, status: 409, error: "The current turn is unavailable." };
  if (
    input.durationTurns != null &&
    (!Number.isSafeInteger(input.durationTurns) || input.durationTurns < 1)
  )
    return { ok: false, status: 400, error: "Invalid restriction duration." };
  const action = input.action ?? "restrict";
  if (action !== "restrict" && !input.justification)
    return { ok: false, status: 400, error: "Give a reason for acting on this licence." };
  const currentTurn = clock.currentTurn;
  const expiresTurn =
    input.durationTurns == null
      ? licenceExpiryTurn(action, currentTurn)
      : currentTurn + input.durationTurns;
  if (expiresTurn != null && !Number.isSafeInteger(expiresTurn))
    return { ok: false, status: 400, error: "Invalid restriction duration." };
  const severity = LICENCE_ACTIONS.indexOf(action);
  const standing = new Set(
    existing
      .filter(
        (row) =>
          (row.expiresTurn == null || row.expiresTurn > currentTurn) &&
          LICENCE_ACTIONS.indexOf(row.action ?? "restrict") >= severity
      )
      .map((row) => row._id)
  );
  const affected = sectorTypes.filter((sectorType) => !standing.has(idFor(sectorType)));
  if (affected.length === 0) return { ok: true, changed: false };
  const justification =
    input.justification &&
    supportedJustification(
      input.justification,
      await loadBanEvidence(db, input.hostCountryId, corporation, currentTurn)
    );
  await policies.bulkWrite(
    affected.map((sectorType) => ({
      replaceOne: {
        filter: { _id: idFor(sectorType) },
        replacement: {
          hostCountryId: input.hostCountryId,
          corporationId: input.corporationId,
          sectorType,
          createdBy: input.actorId,
          createdTurn: currentTurn,
          ...(expiresTurn == null ? {} : { expiresTurn }),
          ...(action === "restrict" ? {} : { action }),
          ...(justification ? { justification } : {}),
        },
        upsert: true,
      },
    }))
  );
  return {
    ok: true,
    changed: true,
    company: corporation,
    ...(justification ? { justification } : {}),
  };
}
