import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";

/** A host's restriction on a named corporation and its controlled group. */
export interface ForeignOperationsRestrictionRecord {
  /** Deterministic host, corporation and industry key. */
  _id: string;
  hostCountryId: CountryId;
  corporationId: ObjectId;
  sectorType: OperatingSectorType;
  createdBy: ObjectId;
  createdTurn: number;
  expiresTurn?: number;
}
