import type { ResetCabinetAction } from "@/lib/resetCabinet/catalog";

export const US_HOUSING_CABINET_ACTIONS: readonly ResetCabinetAction[] = [
  {
    id: "US:secretary_of_hud:5",
    country: "US",
    seatId: "secretary_of_hud",
    slot: 5,
    title: "Public Housing Rehabilitation",
    target: "M26+M25",
    targetNames: ["Infrastructure condition", "Development"],
    strength: 0.14,
    costClass: "Surge",
    scope: "Nat",
    brief: "Help housing authorities repair existing public housing and return units to use.",
    description:
      "Use available department funding to coordinate repairs with public housing authorities. Improves infrastructure condition and supports development for 24 turns.",
  },
  {
    id: "US:secretary_of_hud:6",
    country: "US",
    seatId: "secretary_of_hud",
    slot: 6,
    title: "Fair Housing Case Resolution",
    target: "M34+M43",
    targetNames: ["Due process", "Social integration"],
    strength: 0.14,
    costClass: "Ops",
    scope: "Nat",
    brief: "Resolve fair housing complaints and help applicants navigate the appeals process.",
    description:
      "Use department operating funds to review housing complaints and support access to appeals. Improves due process and social integration for 24 turns.",
  },
];
