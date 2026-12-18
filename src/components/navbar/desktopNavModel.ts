import type { PixelNavIconName } from "./PixelNavIcon";

export interface DesktopNavLink {
  id: string;
  label: string;
  href?: string;
  onSelect?: () => void;
  external?: boolean;
  disabled?: boolean;
  parentId?: string;
  description?: string;
  icon?: PixelNavIconName;
}

export interface DesktopNavGroup {
  id: string;
  label: string;
  items: DesktopNavLink[];
}

export interface DesktopNavMenu {
  title: string;
  overview: DesktopNavLink;
  groups: DesktopNavGroup[];
  shortcuts: DesktopNavLink[];
}

export function menuDestinations(menu: DesktopNavMenu) {
  return [
    menu.overview.href,
    ...menu.shortcuts.map((link) => link.href),
    ...menu.groups.flatMap((group) => group.items.map((link) => link.href)),
  ];
}

// Ranked from authenticated desktop page views in October 2026. Keep the order
// stable between releases without changing the shared mobile navigation.
// Personal destinations lead; nested destinations stay directly after their parent.
const PRIORITY = [
  "myCorporation",
  "subsidiaryGroup",
  "stateParty",
  "myParty",
  "activeElection",
  "presidentialElection",
  "map",
  "myUnion",
  "cabinetOffice",
  "justiceOffice",
  "centralBankSeat",
  "governorOffice",
  "stockMarket",
  "legislature",
  "parties",
  "pacs",
  "elections",
  "centralBank",
  "banking",
  "executive",
  "politicians",
  "economy",
  "unions",
  "nations",
  "overview",
  "sectors",
  "budget",
  "news",
  "forex",
  "trade",
  "governmentContracts",
  "imf",
  "policy",
  "politicalMetrics",
  "metrics",
  "scotus",
  "internationalOrgs",
  "crises",
  "conflicts",
];

export function rankDesktopLinks(items: DesktopNavLink[]): DesktopNavLink[] {
  const rank = (id: string) => {
    const index = PRIORITY.indexOf(id);
    return index < 0 ? PRIORITY.length : index;
  };
  const sorted = [...items].sort((a, b) => rank(a.parentId ?? a.id) - rank(b.parentId ?? b.id));
  const roots = sorted.filter(
    (item) => !item.parentId || !items.some((p) => p.id === item.parentId)
  );
  return roots.flatMap((item) => [item, ...sorted.filter((child) => child.parentId === item.id)]);
}

const LINK_ICONS: Record<string, PixelNavIconName> = {
  // Nation & State
  overview: "capitol",
  executive: "crown",
  legislature: "gavel",
  policy: "scroll",
  scotus: "scales",
  elections: "vote",
  parties: "flag",
  pacs: "megaphone",
  politicians: "people",
  presidentialElection: "medal",
  politicalMetrics: "compass",
  charters: "quill",
  referendums: "check",
  centralBank: "bank",
  banking: "bank",
  economy: "chart",
  budget: "coin",
  metrics: "gauge",
  unions: "handshake",
  myParty: "banner",
  stateParty: "banner",
  map: "map",
  cabinetOffice: "podium",
  justiceOffice: "scales",
  centralBankSeat: "vault",
  governorOffice: "shield",
  politicalOperations: "target",
  homeNation: "house",
  activeElection: "trophy",
  // Campaign
  actions: "bolt",
  campaignManager: "vote",
  // World
  nations: "globe",
  myCorporation: "briefcase",
  subsidiaryGroup: "building",
  myUnion: "handshake",
  stockMarket: "trend",
  forex: "exchange",
  trade: "ship",
  imf: "vault",
  sectors: "factory",
  governmentContracts: "bill",
  news: "newspaper",
  crises: "alert",
  germanQuestion: "flame",
  conflicts: "swords",
  internationalOrgs: "pillars",
  // More & Help
  pendingVotes: "bell",
  contests: "star",
  whatsNew: "sparkle",
  guides: "book",
  playerSurvey: "clipboard",
  about: "info",
  suggestions: "bulb",
  discord: "chat",
  patreon: "heart",
  supporters: "trophy",
  support: "mail",
  privacy: "lock",
  terms: "scroll",
  // Staff
  "menus.staff.localWorld": "globe",
  "menus.staff.controlPanel": "sliders",
  "menus.staff.opsDashboard": "terminal",
  "menus.staff.docs": "book",
  "menus.staff.tickets": "ticket",
  "menus.staff.suggestions": "bulb",
};

export function pixelIconForLink(id: string): PixelNavIconName {
  const exact = LINK_ICONS[id];
  if (exact) return exact;
  if (id.startsWith("menus.staff.")) return "gear";
  return "book";
}
