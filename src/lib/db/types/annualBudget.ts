import type { ObjectId } from "mongodb";
import type {
  AnnualAppropriationCountry,
  DepartmentAppropriation,
} from "@/lib/budget/rules/annualAppropriations";

export interface NationalAnnualBudget {
  _id: string;
  worldId: string;
  countryId: AnnualAppropriationCountry;
  fiscalYear: number;
  billId: ObjectId;
  limits: DepartmentAppropriation[];
  status: "tabled" | "enacted";
  effectiveFromTurn?: number;
  governmentFormedAt?: Date | null;
  governmentFormedTurn?: number | null;
}
