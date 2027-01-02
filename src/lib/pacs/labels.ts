import {
  OPERATING_SECTOR_TYPE_LABELS,
  isOperatingSectorType,
} from "@/lib/constants/corporationsClient";

const POLICY_AREA_LABELS: Record<string, string> = {
  gun_rights: "Gun rights",
  labour: "Labor",
  labor: "Labor",
  party: "Party politics",
  business: "Business",
  environment: "Environment",
  agriculture: "Agriculture",
  healthcare: "Healthcare",
  education: "Education",
  taxes: "Taxes",
  foreign_policy: "Foreign policy",
  civil_rights: "Civil rights",
  immigration: "Immigration",
  housing: "Housing",
  transport: "Transport",
  infrastructure: "Infrastructure",
  technology: "Technology",
  defense: "Defense",
  energy: "Energy",
};

const BILL_STATUS_LABELS: Record<string, string> = {
  proposed: "Proposed",
  active: "Voting in the first chamber",
  passed_origin: "Passed the first chamber",
  floor_denied: "Denied floor time",
  active_other: "Voting in the second chamber",
  active_both: "Both chambers voting",
  enrolled: "Sent for signature",
  signed: "Signed into law",
  vetoed: "Vetoed",
  veto_override: "Veto override vote",
  override_failed: "Veto override failed",
  failed: "Failed",
  withdrawn: "Withdrawn",
  cabinet_review: "Cabinet review",
  override_shugiin: "Lower-house override vote",
  filibustered: "Filibustered",
  ratifying: "Ratifying",
  ratified: "Ratified",
};

const OFFICE_TYPE_LABELS: Record<string, string> = {
  house: "House",
  senate: "Senate",
  commons: "Commons",
  lords: "Lords",
  joint: "Joint session",
  president: "President",
  governor: "Governor",
  assembly: "Assembly",
  parliament: "Parliament",
  congress: "Congress",
};

const LEDGER_TYPE_LABELS: Record<string, string> = {
  contribution: "Contribution",
  npp_affiliate_income: "Aligned company support",
  sponsor_gift: "Sponsor gift",
  disbursement: "Member payout",
  ad_spend: "Campaign ad",
  sway_escrow: "Lobby offer held",
  sway_payment: "Lobby payment",
  sway_refund: "Lobby offer refunded",
  sway_forfeited: "Lobby funds forfeited",
  audit_fine: "Scrutiny audit fine",
  audit_refund: "Audit fine refunded",
};

const SWAY_STATUS_LABELS: Record<string, string> = {
  pending: "Waiting for response",
  active: "Offer active",
  completed: "Pledge completed",
  refunded: "Refunded",
  broken: "Pledge broken",
  rejected: "Rejected",
  expired: "Expired",
};

const SWAY_DIRECTION_LABELS: Record<string, string> = {
  for: "Vote for",
  against: "Vote against",
};

const SWAY_MODE_LABELS: Record<string, string> = {
  conditional: "Paid on vote",
  upfront: "Paid upfront",
};

const SWAY_MODE_DESCRIPTIONS: Record<string, string> = {
  conditional:
    "The money waits in escrow and is paid only if the final recorded vote matches the pledge.",
  upfront:
    "The money is paid now. Breaking the pledge damages the relationship and weakens future lobbying.",
};

const COUNTRY_LABELS: Record<string, string> = {
  US: "United States",
  UK: "United Kingdom",
  CA: "Canada",
  AU: "Australia",
  DE: "Germany",
  FR: "France",
  JP: "Japan",
  IT: "Italy",
  ES: "Spain",
  BR: "Brazil",
  IN: "India",
  MX: "Mexico",
  RU: "Russia",
  CN: "China",
};

function fallbackLabel(value: string): string {
  const cleaned = value.replace(/[_-]+/g, " ").trim();
  if (!cleaned) return "Unspecified";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function countryLabel(countryId: string | null | undefined): string {
  if (!countryId) return "Unknown country";
  return COUNTRY_LABELS[countryId.toUpperCase()] ?? fallbackLabel(countryId);
}

export function politicalGroupKindLabel(kind: string): string {
  switch (kind) {
    case "player":
      return "Member-founded group";
    case "established":
      return "Established PAC";
    case "party":
      return "Party PAC";
    case "union":
      return "Union PAC";
    default:
      return "Political group";
  }
}

export function politicalGroupKindDescription(kind: string): string {
  switch (kind) {
    case "player":
      return "Founded and run by its members. The head is chosen by a dollar-weighted member vote.";
    case "established":
      return "A long-standing advocacy group funded by companies in aligned industries. Members elect its head.";
    case "party":
      return "A party-sponsored PAC. Its head follows the party's current chair or vice chair.";
    case "union":
      return "A union-sponsored PAC. Its head follows the union's current player owner.";
    default:
      return "A political group that raises and spends money to influence politics.";
  }
}

export function policyAreaLabel(policyArea: string | null | undefined): string {
  if (!policyArea) return "General";
  const key = policyArea.trim().toLowerCase();
  if (POLICY_AREA_LABELS[key]) return POLICY_AREA_LABELS[key];
  if (isOperatingSectorType(key)) return OPERATING_SECTOR_TYPE_LABELS[key];
  return fallbackLabel(key);
}

export function billStatusLabel(status: string): string {
  return BILL_STATUS_LABELS[status] ?? fallbackLabel(status);
}

export function officeTypeLabel(officeType: string): string {
  const key = officeType.trim().toLowerCase();
  return OFFICE_TYPE_LABELS[key] ?? fallbackLabel(officeType);
}

export function swayDirectionLabel(direction: string): string {
  return SWAY_DIRECTION_LABELS[direction] ?? fallbackLabel(direction);
}

export function swayModeLabel(mode: string): string {
  return SWAY_MODE_LABELS[mode] ?? fallbackLabel(mode);
}

export function swayModeDescription(mode: string): string {
  return SWAY_MODE_DESCRIPTIONS[mode] ?? "A disclosed offer to influence one bill vote.";
}

export function swayStatusLabel(status: string): string {
  return SWAY_STATUS_LABELS[status] ?? fallbackLabel(status);
}

export function ledgerTypeLabel(type: string): string {
  return LEDGER_TYPE_LABELS[type] ?? fallbackLabel(type);
}

export function ledgerActorKindLabel(kind: string | null | undefined): string {
  switch (kind) {
    case "character":
      return "Player";
    case "corporation":
      return "Company";
    case "npp":
      return "NPP";
    case "party":
      return "Party";
    case "union":
      return "Union";
    case "system":
      return "System";
    default:
      return "";
  }
}

export function contributionKindLabel(kind: string): string {
  return kind === "corporation" ? "Company" : kind === "character" ? "Player" : fallbackLabel(kind);
}

export function recipientCategoryLabel(
  category: "ad_support" | "ad_oppose" | "lobbying" | "payout" | string
): string {
  switch (category) {
    case "ad_support":
      return "Support ads";
    case "ad_oppose":
      return "Oppose ads";
    case "lobbying":
      return "Bill lobbying";
    case "payout":
      return "Member payout";
    default:
      return fallbackLabel(category);
  }
}

export function entityHref(
  kind: string | null | undefined,
  id: string | null | undefined
): string | null {
  if (!id) return null;
  switch (kind) {
    case "character":
      return `/character/${id}`;
    case "corporation":
      return `/corporation/${id}`;
    case "npp":
      return `/politicians/npp/${id}`;
    case "bill":
      return `/congress/bills/${id}`;
    case "union":
      return `/unions/${id}`;
    default:
      return null;
  }
}

export function groupInitials(name: string): string {
  const words = name
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9]/gi, ""))
    .filter((word) => word.length > 0 && !/^(the|of|for|and|a|an)$/i.test(word));
  if (words.length === 0) return "PG";
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}
