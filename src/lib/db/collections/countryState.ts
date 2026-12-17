import type { Db, Document } from "mongodb";
import type { CountryState } from "@/lib/db/types/countryState";

export function getCountryStateCollection<T extends Document = CountryState>(db: Db) {
  return db.collection<T>("countryState");
}
