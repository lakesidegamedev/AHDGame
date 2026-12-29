import type { NationalQuestionState } from "@/lib/nationalQuestion/rules/chapters";

export interface StoredNationalQuestion extends NationalQuestionState {
  /** Last turn that advanced it; a repeated turn changes nothing. */
  turn: number;
  /** Rises with every change, so a decision never overwrites a newer state. */
  revision: number;
}
