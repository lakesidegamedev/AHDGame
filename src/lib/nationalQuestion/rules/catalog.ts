import type { CountryId } from "@/lib/constants/countriesCore";
import type { QuestionChapterDef } from "./chapters";
import { FRANCE_CHAPTERS } from "./countries/france";
import { ITALY_CHAPTERS } from "./countries/italy";
import { UNITED_KINGDOM_CHAPTERS } from "./countries/unitedKingdom";
import { UNITED_STATES_CHAPTERS } from "./countries/unitedStates";
import { POLAND_CHAPTERS } from "./countries/poland";
import { YUGOSLAVIA_CHAPTERS } from "./countries/yugoslavia";

export const NATIONAL_QUESTIONS: Partial<Record<CountryId, readonly QuestionChapterDef[]>> = {
  FR: FRANCE_CHAPTERS,
  IT: ITALY_CHAPTERS,
  PL: POLAND_CHAPTERS,
  UK: UNITED_KINGDOM_CHAPTERS,
  US: UNITED_STATES_CHAPTERS,
  YU: YUGOSLAVIA_CHAPTERS,
};
