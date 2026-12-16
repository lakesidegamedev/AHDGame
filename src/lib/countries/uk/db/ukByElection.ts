import type { Db } from "mongodb";
import type { UkCommonsVacancy, UkRecallPetition } from "@/lib/countries/uk/db/ukByElectionTypes";
import { ukCommonsVacanciesCollection } from "@/lib/db/repositories/ukCommonsVacancies";
import { ukRecallPetitionsCollection } from "@/lib/db/repositories/ukRecallPetitions";

export function getUkCommonsVacanciesCollection(db: Db) {
  return ukCommonsVacanciesCollection<UkCommonsVacancy>(db);
}

export function getUkRecallPetitionsCollection(db: Db) {
  return ukRecallPetitionsCollection<UkRecallPetition>(db);
}
