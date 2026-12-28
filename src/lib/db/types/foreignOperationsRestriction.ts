import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import type {
  BanJustification,
  LicenceAction,
} from "@/lib/corporations/rules/foreignOperatingLicense";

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
  /** Absent on a plain restriction. */
  action?: LicenceAction;
  /** The reason the record supports, which may be weaker than the one stated. */
  justification?: BanJustification;
}
