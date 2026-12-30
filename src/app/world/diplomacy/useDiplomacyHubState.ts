import { useCallback, useReducer } from "react";
import type { DiplomacyHubSnapshot } from "@/lib/diplomacy/queries/loadDiplomacyHub";
import type { DiplomacyPreviewResult } from "@/lib/diplomacy/rules/diplomacyPreview";

export type HubTab = "situation" | "threads" | "relations" | "wars" | "sanctions" | "orgs";

export const THREAD_INTENT_OPTIONS = [
  "note",
  "assurance",
  "protest",
  "ultimatum",
  "ceasefire_proposal",
  "non_aggression_pact",
  "bilateral_defense_pact",
  "sanctions_relief_offer",
  "mediation_offer",
] as const;

export const ULTIMATUM_CONSEQUENCE_OPTIONS = [
  "embargo_all",
  "embargo_commodity",
  "raise_tariff",
  "condemn_on_wire",
  "war_escalation_warning",
] as const;

export const ORG_ACTION_OPTIONS = [
  "peacekeeping_mission",
  "arms_embargo",
  "financial_sanctions",
  "ceasefire_demand",
  "joint_exercise",
  "suspend_member",
  "expel_member",
] as const;

export interface DiplomacyHubState {
  data: DiplomacyHubSnapshot;
  tab: HubTab;
  search: string;
  refreshing: boolean;
  previewAction: "declare_war" | "impose_embargo";
  previewActor: string;
  previewTarget: string;
  previewLoading: boolean;
  previewError: string | null;
  previewResult: DiplomacyPreviewResult | null;
  threadTo: string;
  threadIntent: (typeof THREAD_INTENT_OPTIONS)[number];
  threadSubject: string;
  threadBody: string;
  ultimatumTurns: number;
  ultimatumConsequence: (typeof ULTIMATUM_CONSEQUENCE_OPTIONS)[number];
  actionBusy: boolean;
  actionFeedback: { tone: "success" | "error"; text: string } | null;
  speechOrg: string;
  speechBallot: string;
  speechStance: "yes" | "no" | "abstain" | "veto";
  speechText: string;
  orgActionId: string;
  orgActionKind: (typeof ORG_ACTION_OPTIONS)[number];
  orgActionTitle: string;
  orgActionRationale: string;
  orgActionTarget: string;
}

type HubAction = { type: "patch"; patch: Partial<DiplomacyHubState> };

function hubReducer(state: DiplomacyHubState, action: HubAction): DiplomacyHubState {
  return { ...state, ...action.patch };
}

export function useDiplomacyHubState(initialData: DiplomacyHubSnapshot) {
  const defaultTarget =
    initialData.countryIds.find((c) => c !== initialData.countryIds[0]) ??
    initialData.countryIds[1] ??
    "RU";
  const [state, dispatch] = useReducer(hubReducer, {
    data: initialData,
    tab: "situation",
    search: "",
    refreshing: false,
    previewAction: "declare_war",
    previewActor: initialData.countryIds[0] ?? "US",
    previewTarget: defaultTarget,
    previewLoading: false,
    previewError: null,
    previewResult: null,
    threadTo: defaultTarget,
    threadIntent: "note",
    threadSubject: "",
    threadBody: "",
    ultimatumTurns: 24,
    ultimatumConsequence: "embargo_all",
    actionBusy: false,
    actionFeedback: null,
    speechOrg: "UN",
    speechBallot: "",
    speechStance: "yes",
    speechText: "",
    orgActionId: "UN",
    orgActionKind: "peacekeeping_mission",
    orgActionTitle: "",
    orgActionRationale: "",
    orgActionTarget: "",
  });

  const patch = useCallback(
    (partial: Partial<DiplomacyHubState>) => dispatch({ type: "patch", patch: partial }),
    []
  );

  return { state, patch };
}
