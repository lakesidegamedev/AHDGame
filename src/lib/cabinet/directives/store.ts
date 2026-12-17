import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { DirectiveAction } from "./rules";
import type { DirectiveHeadIdentity } from "./headFence";
import { cabinetDirectivesCollection } from "@/lib/db/repositories/cabinetDirectives";

export interface CabinetDirective {
  _id: ObjectId;
  requestId: string;
  countryId: CountryId;
  positionId: string;
  headCharacterId: ObjectId;
  headOffice: DirectiveHeadIdentity;
  memberId: ObjectId;
  ministerCharacterId: ObjectId;
  action: DirectiveAction;
  status: "proposed" | "accepted" | "completed" | "cancelled";
  createdAt: Date;
  acceptedAt?: Date;
  completedAt?: Date;
}

export function cabinetDirectives(db: Db) {
  return cabinetDirectivesCollection(db);
}
