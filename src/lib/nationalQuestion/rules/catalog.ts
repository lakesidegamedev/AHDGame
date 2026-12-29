import type { CountryId } from "@/lib/constants/countriesCore";
import type { QuestionChapterDef } from "./chapters";
import { FRANCE_CHAPTERS } from "@/lib/countries/fr/nationalQuestion";
import { ITALY_CHAPTERS } from "@/lib/countries/it/nationalQuestion";
import { UNITED_KINGDOM_CHAPTERS } from "@/lib/countries/uk/nationalQuestion";
import { UNITED_STATES_CHAPTERS } from "@/lib/countries/us/nationalQuestion";
import { POLAND_CHAPTERS } from "@/lib/countries/pl/nationalQuestion";
import { YUGOSLAVIA_CHAPTERS } from "@/lib/countries/yu/nationalQuestion";

export const NATIONAL_QUESTIONS: Partial<Record<CountryId, readonly QuestionChapterDef[]>> = {
  FR: FRANCE_CHAPTERS,
  IT: ITALY_CHAPTERS,
  PL: POLAND_CHAPTERS,
  UK: UNITED_KINGDOM_CHAPTERS,
  US: UNITED_STATES_CHAPTERS,
  YU: YUGOSLAVIA_CHAPTERS,
};
