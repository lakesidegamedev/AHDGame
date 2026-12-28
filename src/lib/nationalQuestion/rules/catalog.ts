import type { CountryId } from "@/lib/constants/countriesCore";
import type { QuestionChapterDef } from "./chapters";
import { FRANCE_CHAPTERS } from "./countries/france";
import { ITALY_CHAPTERS } from "./countries/italy";
import { POLAND_CHAPTERS } from "./countries/poland";
import { YUGOSLAVIA_CHAPTERS } from "./countries/yugoslavia";

export const NATIONAL_QUESTIONS: Partial<Record<CountryId, readonly QuestionChapterDef[]>> = {
  FR: FRANCE_CHAPTERS,
  IT: ITALY_CHAPTERS,
  PL: POLAND_CHAPTERS,
  YU: YUGOSLAVIA_CHAPTERS,
};
