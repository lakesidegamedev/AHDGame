import type { CountryId } from "./countries";
import type { OrgMemberId } from "@/lib/db/types/internationalOrganization";
import type { OrganizationCategory } from "./orgCategory";
import type { CustomAlignmentPoleId, CustomAlignmentPoleToken } from "./alignmentEras";
import { JP_CABINET_SEAT_IDS } from "@/lib/countries/jp/institutionsFacts";
import { US_CABINET_SEAT_IDS } from "@/lib/countries/us/institutionsFacts";
import { UK_CABINET_SEAT_IDS } from "@/lib/countries/uk/institutionsFacts";
import { DE_CABINET_SEAT_IDS } from "@/lib/countries/de/institutionsFacts";
import { CN_CABINET_SEAT_IDS } from "@/lib/countries/cn/institutionsFacts";
import { IE_CABINET_SEAT_IDS } from "@/lib/countries/ie/institutionsFacts";
import { RU_CABINET_SEAT_IDS } from "@/lib/countries/ru/institutionsFacts";
import { DD_CABINET_SEAT_IDS } from "@/lib/countries/dd/institutionsFacts";
import { NG_CABINET_SEAT_IDS } from "@/lib/countries/ng/institutionsFacts";
import { BR_CABINET_SEAT_IDS } from "@/lib/countries/br/institutionsFacts";
import { FR_CABINET_SEAT_IDS } from "@/lib/countries/fr/institutionsFacts";
import { IT_CABINET_SEAT_IDS } from "@/lib/countries/it/institutionsFacts";
import { ES_CABINET_SEAT_IDS } from "@/lib/countries/es/institutionsFacts";
import { SE_CABINET_SEAT_IDS } from "@/lib/countries/se/institutionsFacts";
import { TR_CABINET_SEAT_IDS } from "@/lib/countries/tr/institutionsFacts";
import { GR_CABINET_SEAT_IDS } from "@/lib/countries/gr/institutionsFacts";
import { AT_CABINET_SEAT_IDS } from "@/lib/countries/at/institutionsFacts";
import { FI_CABINET_SEAT_IDS } from "@/lib/countries/fi/institutionsFacts";
import { PL_CABINET_SEAT_IDS } from "@/lib/countries/pl/institutionsFacts";
import { HU_CABINET_SEAT_IDS } from "@/lib/countries/hu/institutionsFacts";
import { RO_CABINET_SEAT_IDS } from "@/lib/countries/ro/institutionsFacts";
import { YU_CABINET_SEAT_IDS } from "@/lib/countries/yu/institutionsFacts";
import { BG_CABINET_SEAT_IDS } from "@/lib/countries/bg/institutionsFacts";
import { CS_CABINET_SEAT_IDS } from "@/lib/countries/cs/institutionsFacts";
import { SCO_CABINET_SEAT_IDS } from "@/lib/countries/sco/institutionsFacts";
import { WAL_CABINET_SEAT_IDS } from "@/lib/countries/wal/institutionsFacts";
import { BLR_CABINET_SEAT_IDS } from "@/lib/countries/blr/institutionsFacts";
import { UKR_CABINET_SEAT_IDS } from "@/lib/countries/ukr/institutionsFacts";
import { BAL_CABINET_SEAT_IDS } from "@/lib/countries/bal/institutionsFacts";
import { CA_CABINET_SEAT_IDS } from "@/lib/countries/ca/institutionsFacts";
import { QC_CABINET_SEAT_IDS } from "@/lib/countries/qc/institutionsFacts";
import { AB_CABINET_SEAT_IDS } from "@/lib/countries/ab/institutionsFacts";
import { RTX_CABINET_SEAT_IDS } from "@/lib/countries/rtx/institutionsFacts";
import { NEN_CABINET_SEAT_IDS } from "@/lib/countries/nen/institutionsFacts";
import { RCA_CABINET_SEAT_IDS } from "@/lib/countries/rca/institutionsFacts";
import { IN_CABINET_SEAT_IDS } from "@/lib/countries/in/institutionsFacts";
import { AU_CABINET_SEAT_IDS } from "@/lib/countries/au/institutionsFacts";
import { KR_CABINET_SEAT_IDS } from "@/lib/countries/kr/institutionsFacts";
import { TW_CABINET_SEAT_IDS } from "@/lib/countries/tw/institutionsFacts";
import { SA_CABINET_SEAT_IDS } from "@/lib/countries/sa/institutionsFacts";
import { IR_CABINET_SEAT_IDS } from "@/lib/countries/ir/institutionsFacts";
import { MX_CABINET_SEAT_IDS } from "@/lib/countries/mx/institutionsFacts";
import { ZA_CABINET_SEAT_IDS } from "@/lib/countries/za/institutionsFacts";
import { AR_CABINET_SEAT_IDS } from "@/lib/countries/ar/institutionsFacts";

/**
 * The built-in organizations seeded at game start. Player-created orgs use
 * arbitrary slug IDs and are typed as the broader `InternationalOrganizationId`
 * (string) — runtime validation distinguishes the two.
 */
export type BuiltInInternationalOrganizationId =
  | "EU"
  | "NATO"
  | "UN"
  | "COMMONWEALTH"
  | "WARSAW_PACT"
  | "NON_ALIGNED"
  | "COMECON"
  | "CRITICAL_MINERALS_CLUB"
  | "CLIMATE_ADAPTATION_PACT"
  | "AI_SAFETY_ACCORD"
  | "ARCTIC_AGREEMENT"
  | "SPACE_TRAFFIC_RULES"
  | "G7"
  | "BRICS"
  | "SCO"
  | "G20"
  | "WTO"
  | "WHO"
  | "REFUGEE_COMPACT"
  | "PARIS_ACCORD";

/**
 * Identifier for any international organization — either a built-in literal
 * ("EU", "NATO", "UN") or a player-created slug. Storage layer treats these
 * uniformly; resolve a `def` via `loadOrganizationDef`.
 */
export type InternationalOrganizationId = string;

export type OrganizationLeadershipTitle = string;

export interface InternationalOrganizationDef {
  id: InternationalOrganizationId;
  name: string;
  shortName: string;
  description: string;
  /** Path under /public for the org's logo SVG, or null for player-created orgs without one. */
  logoPath: string | null;
  /**
   * Founding members. For built-ins, the seed list; for custom orgs, the
   * creator's country.
   *
   * `OrgMemberId`, not `CountryId`: membership is entity-wide, so an alliance
   * can seat the countries it historically seated even where the game does not
   * simulate them as playable. NATO without Canada and the Benelux was an
   * artifact of this type, not of history.
   */
  foundingMembers: OrgMemberId[];
  /**
   * Era-specific member overrides keyed by preset string (e.g. "1953-default").
   * When set, seedInternationalOrganizations uses this list instead of
   * foundingMembers for the matching preset. Handles historical cases like
   * DE not in NATO pre-1955, EU not existing pre-1993, etc.
   */
  foundingMembersByEra?: Partial<Record<string, OrgMemberId[]>>;
  /**
   * Real-world founding year. An org whose foundedYear is after the game's
   * live year does not exist yet: not seeded at reset, hidden from the world
   * list, not joinable. It auto-founds EMPTY when the live year reaches this
   * value (foundDueOrganizations) — membership is never automatic. Custom
   * player orgs never set this; they are founded live at creation.
   */
  foundedYear?: number;
  /**
   * Real-world dissolution year (e.g. Warsaw Pact 1991). Combined with
   * foundedYear it bounds the org's existence window for seeding/founding:
   * not seeded at presets starting at/after this year, never auto-founded
   * past it. It does NOT force-dissolve a running game's org — an org with
   * members persists as alternate history (member presence overrides all
   * year math); an org emptied by withdrawals past this year vanishes for
   * good.
   */
  dissolvedYear?: number;
  /**
   * Permanent leadership: the office is automatically held by this country's
   * sitting head of government — derived at read time, never elected. The
   * nominate route rejects these orgs, so leadership elections cannot exist
   * for them. The stored leadership row stays a vacant placeholder.
   */
  permanentLeadership?: { countryId: CountryId };
  /** Leadership office offered by this organization. */
  leadership: {
    title: OrganizationLeadershipTitle;
    /** Term length in turns (48 turns = 1 year). */
    termTurns: number;
  };
  /** Optional human-readable charter blurb shown on the org page. */
  charter: string;
  /** Shared classification driving powers, flagship, and group label. */
  category: OrganizationCategory;
  /**
   * The charter itself binds members to defend each other, at every alert posture.
   * Honoured only where the org's EFFECTIVE category allows a standing charter
   * (`ORGANIZATION_CATEGORY_META[category].mutualDefence.honoursStandingCharter`),
   * which today means NATO and the Warsaw Pact in a world where they are blocs.
   * Everywhere else mutual defence comes from the Article 5 posture.
   */
  standingMutualDefence?: boolean;
  /** Independent alignment identity for a player-founded Bloc. */
  alignment?: {
    poleId: CustomAlignmentPoleId;
    accentToken: CustomAlignmentPoleToken;
  };
  /** True for player-created orgs so the UI can badge / filter them. */
  isCustom?: boolean;
}

/**
 * Voting window length for any org-level proposal (membership, FTA legislation,
 * leadership election). 24 turns = 24 real hours.
 */
export const ORG_PROPOSAL_VOTING_TURNS = 24;

/**
 * Expedited voting window for military intervention resolutions (`declare_war`,
 * `join_conflict`) and their mirrored player-country war-entry bills. 6 turns =
 * 6 real hours (~1.5 game months) so blocs respond promptly while still giving
 * players across time zones time to vote.
 */
export const ORG_MILITARY_INTERVENTION_VOTING_TURNS = 6;

/**
 * Expedited chamber clock for mirrored `join_conflict` bills in NPP/autonomous
 * member countries so AI members reach a war-entry decision within 2 turns.
 */
export const ORG_AUTONOMOUS_WAR_ENTRY_VOTE_TURNS = 2;

/**
 * Per-country diplomatic-action budget for the International Organizations page.
 * Proposing/initiating an action costs 1; voting is free. Resets each turn.
 */
export const DIPLOMATIC_ACTIONS_PER_TURN = 4;

/**
 * Personal agenda pool of an organisation's head: accrues this many a turn, up
 * to {@link ORG_HEAD_AGENDA_ACTION_CAP}, and pays only for proposals inside the
 * organisation they lead. Spent before the country's diplomatic budget.
 */
export const ORG_HEAD_AGENDA_ACTIONS_PER_TURN = 2;

/** Most agenda actions an organisation head can bank. */
export const ORG_HEAD_AGENDA_ACTION_CAP = 4;

/**
 * How long a passed sanctions resolution stays in force (turns) before the turn
 * phase auto-lifts its embargoes and marks the resolution terminated.
 * 48 turns ≈ one game year.
 */
export const SANCTIONS_DURATION_TURNS = 48;
/** How long a suspended member goes without a vote (one game year). */
export const MEMBER_SUSPENSION_TURNS = 48;

/** Turns per game year (48 turns ≈ 1 year), for prorating annual org dues. */
export const ORG_DUES_TURNS_PER_YEAR = 48;

/**
 * `states.gdp` is stored in local-currency *millions*, but treasuries and the
 * org fund hold *absolute* currency units. Multiply GDP by this when assessing
 * money (dues) against those balances so the scales line up.
 */
export const GDP_MILLIONS_TO_USD = 1_000_000;

/**
 * Default annual org-fund dues rate: a member is assessed this fraction of its
 * (USD-normalized) GDP per game year, prorated per turn into the org fund.
 * Conservative (~0.006%/yr ≈ a realistic UN-scale budget); each org's rate is
 * member-voted via a `set_dues` resolution and stored on its fund.
 */
export const DEFAULT_ORG_DUES_RATE_ANNUAL = 0.00006;

/*
 * Annual tribute, as a share of GDP, owed by members who cannot vote, per
 * organisation because the two blocs levy different rates.
 *
 * Fixed rather than member-voted: tribute payers have no say, so letting
 * voters set it would be taxation without representation.
 *
 * One table so an organisation cannot be added without a price. Membership
 * of anything not listed costs nothing.
 *
 * WHY THE PACT PAYS MORE. The playable countries are US, UK, DD and RU, so
 * every other member of either bloc is a tribute payer; the client-wealth gap
 * favours the West. A flat rate would hand NATO a structurally deeper pool for
 * nothing; the higher Pact rate narrows NATO's lead to about 1.5x. It
 * deliberately does NOT equalise: parity would mean extracting more from the
 * poorer economies, buying balance with a fiction.
 */
export const ORG_TRIBUTE_RATES_ANNUAL: Readonly<
  Partial<Record<BuiltInInternationalOrganizationId, number>>
> = {
  NATO: 0.005,
  WARSAW_PACT: 0.0075,
};

/**
 * The only world tribute exists in. Scoped by PRESET rather than by live year: a
 * world that begins in 1953 keeps this arrangement as it runs forward, which is
 * the point. Gating on the live year would switch tribute off after one game
 * year.
 */
export const ORG_TRIBUTE_PRESET = "1953-default";

/**
 * The single authority on whether an organisation levies tribute in this world,
 * and at what rate. Returns 0 when it does not — callers gate on that rather
 * than repeating the scope rule.
 */
export function orgTributeRateAnnual(organizationId: string, preset: string): number {
  if (preset !== ORG_TRIBUTE_PRESET) return 0;
  return ORG_TRIBUTE_RATES_ANNUAL[organizationId as BuiltInInternationalOrganizationId] ?? 0;
}
export const MIN_ORG_DUES_RATE_ANNUAL = 0;
/** Ceiling so a runaway vote can't assess more than 1%/yr of GDP. */
export const MAX_ORG_DUES_RATE_ANNUAL = 0.01;

/**
 * Term length for elected org leadership; same for all current orgs (~2 game years).
 */
const DEFAULT_LEADERSHIP_TERM_TURNS = 96;

/** UN members seeded in the 2019 and 2023 presets (2027 adds CA). */
const MODERN_UN_ROSTER: OrgMemberId[] = [
  "US",
  "UK",
  "JP",
  "DE",
  "IE",
  "BR",
  "CN",
  "NG",
  "HU",
  "PL",
  "RO",
  "BG",
  "RU",
  "FR",
  "IT",
  "ES",
  "SE",
  "TR",
  "GR",
  "AT",
  "FI",
];

/** NATO members from the 1999 accession of Poland and Hungary. */
const NATO_MODERN_1999: OrgMemberId[] = [
  "US",
  "UK",
  "DE",
  "FR",
  "IT",
  "ES",
  "TR",
  "GR",
  "CA",
  "NL",
  "BE",
  "LU",
  "NO",
  "DK",
  "PT",
  "IS",
  "PL",
  "HU",
  "CZ2",
];

/** Adds the seven 2004 accessions. */
const NATO_MODERN_2004: OrgMemberId[] = [
  ...NATO_MODERN_1999,
  "BG",
  "RO",
  "EE",
  "LV",
  "LT",
  "SK",
  "SI",
];

/** Adds the 2009 accessions (AL, HR). */
const NATO_MODERN_2009: OrgMemberId[] = [...NATO_MODERN_2004, "AL", "HR"];

/** Adds Montenegro (2017); North Macedonia follows in 2020. */
const NATO_MODERN_2017: OrgMemberId[] = [...NATO_MODERN_2009, "ME"];

/**
 * The Non-Aligned Movement's chair passes to the host of each summit, which
 * convened roughly every three years. 144 turns = 3 game years.
 */
const NAM_CHAIR_TERM_TURNS = 144;

/** Permanent five UN Security Council veto holders (human and AI/NPP alike). */
export const UN_SECURITY_COUNCIL_P5: readonly CountryId[] = ["US", "UK", "FR", "RU", "CN"];

export const INTERNATIONAL_ORGANIZATIONS: Record<
  BuiltInInternationalOrganizationId,
  InternationalOrganizationDef
> = {
  EU: {
    id: "EU",
    name: "European Union",
    shortName: "EU",
    description:
      "A political and economic union of European member states pursuing deep integration, a common market, and coordinated foreign policy.",
    logoPath: "/orgs/eu.svg",
    foundingMembers: ["DE", "IE"],
    // Maastricht Treaty. Pre-1993 presets (1953/1979/1991) do not seed the EU
    // at all — it auto-founds (empty) when the live game year reaches
    // foundedYear, and countries accede by choice (no era rosters: an org
    // founding mid-game never gains members automatically).
    foundedYear: 1993,
    leadership: {
      title: "President of the European Council",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Member states commit to the four freedoms — free movement of goods, services, capital, and people — and to common institutions including the Commission, Parliament, and Council.",
    category: "economic",
  },
  NATO: {
    id: "NATO",
    name: "North Atlantic Treaty Organization",
    shortName: "NATO",
    description:
      "A transatlantic military alliance founded on the principle of collective defense: an attack on one is an attack on all.",
    logoPath: "/orgs/nato.svg",
    foundingMembers: ["US", "UK", "DE"],
    foundedYear: 1949,
    // Membership is entity-wide, so the alliance seats members that exist only
    // as background entities (CA/NL/BE/LU/NO/DK/PT/IS/AL) beside the simulated
    // countries; background members carry no economy, pay no tribute and hold
    // no vote.
    // Accessions: GR/TR 1952, DE 1955, ES 1982, PL/HU/CZ 1999, BG/RO/EE/LV/
    // LT/SK/SI 2004, AL/HR 2009, ME 2017, MK 2020, FI 2023, SE 2024. AT, IE,
    // JP, CN, BR and NG never joined.
    foundingMembersByEra: {
      "1953-default": [
        "US",
        "UK",
        "FR",
        "IT",
        "TR",
        "GR",
        "CA",
        "NL",
        "BE",
        "LU",
        "NO",
        "DK",
        "PT",
        "IS",
      ],
      "1979-default": [
        "US",
        "UK",
        "DE",
        "FR",
        "IT",
        "TR",
        "GR",
        "CA",
        "NL",
        "BE",
        "LU",
        "NO",
        "DK",
        "PT",
        "IS",
      ],
      "1991-default": [
        "US",
        "UK",
        "DE",
        "FR",
        "IT",
        "ES",
        "TR",
        "GR",
        "CA",
        "NL",
        "BE",
        "LU",
        "NO",
        "DK",
        "PT",
        "IS",
      ],
      "1999-default": NATO_MODERN_1999,
      "2007-default": NATO_MODERN_2004,
      "2019-default": NATO_MODERN_2017,
      "2023-default": [...NATO_MODERN_2017, "MK"],
      "2027-default": [...NATO_MODERN_2017, "MK", "FI", "SE"],
    },
    leadership: {
      title: "Secretary-General",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Article 5 commits each member to treat an armed attack against any one ally as an attack against all. Members coordinate defense planning, joint exercises, and integrated command structures.",
    category: "security",
    standingMutualDefence: true,
  },
  UN: {
    id: "UN",
    name: "United Nations",
    shortName: "UN",
    description:
      "The premier global forum for diplomacy, peacekeeping, humanitarian coordination, and international law.",
    logoPath: "/orgs/un.svg",
    foundingMembers: ["US", "UK", "DE", "JP"],
    foundedYear: 1945,
    // 1991: the full seeded roster — every 1991-world country was a UN member
    // (DE 1973, JP 1956, IE/IT/ES 1955, NG 1960; the rest founding-era). RU is
    // deliberately absent: the USSR held the seat until Dec 1991 but RU is not
    // a seedable 1991 country (bootstrap gates the bloc to 1953/1979).
    foundingMembersByEra: {
      /**
       * The real UN of 1953: 60 states, of which 58 exist as entities here plus
       * Italy and Ireland, seated by design decision.
       *
       * Two founders have no seat: the Byelorussian and Ukrainian SSRs held their
       * own seats, but Ukraine is inside the soviet-union shard and Byelorussia is
       * a dependency (seating it would give the USSR two votes).
       *
       * The China seat is held by CN, though historically it was the Republic of
       * China on Taiwan.
       *
       * Members admitted December 1955 or later are omitted on purpose. Departures
       * from history are written down as such, never left looking like oversights.
       */
      "1953-default": [
        // Permanent members and Europe
        "US",
        "UK",
        "FR",
        "RU",
        "CN",
        "GR",
        "TR",
        "YU",
        "CS",
        "PL",
        "BE",
        "NL",
        "LU",
        "DK",
        "NO",
        "SE",
        "IS",
        // Seated by DESIGN DECISION, not by history: both were admitted on 14
        // December 1955 in the package deal that broke the admissions deadlock.
        // They are playable-adjacent economies the 1953 board wants in the room,
        // so the divergence is deliberate and kept here rather than silently
        // corrected.
        "IT",
        "IE",
        // The Commonwealth and the Dominions
        "CA",
        "AU",
        "NZ",
        "ZA",
        "IN",
        "PK",
        // Latin America — the largest single bloc in the 1953 Assembly
        "AR",
        "BO",
        "BR",
        "CL",
        "CO",
        "CR",
        "CU",
        "DO",
        "EC",
        "SV",
        "GT",
        "HT",
        "HN",
        "MX",
        "NI",
        "PA",
        "PY",
        "PE",
        "UY",
        "VE",
        // Middle East and Africa
        "EG",
        "ET",
        "IR",
        "IQ",
        "IL",
        "LB",
        "LR",
        "SA",
        "SY",
        "YE",
        "AF",
        // Asia
        "ID",
        "MM",
        "PH",
        "TH",
      ],
      // AT and FI both joined the UN in December 1955 — absent from the 1953
      // roster, present from 1991 (both neutral: never NATO; EU only in 1995).
      "1991-default": [
        "US",
        "UK",
        "FR",
        "IT",
        "ES",
        "SE",
        "TR",
        "AT",
        "FI",
        "DE",
        "JP",
        "CN",
        "BR",
        "IE",
        "NG",
      ],
      // Modern presets: every seeded country is a UN member (RU holds the
      // Soviet seat; CA is a 1945 founder and is seeded from 2027). Without
      // these entries the modern presets fell through to the four-country
      // legacy list. A test pins each roster to the preset's seeded countries.
      "2019-default": MODERN_UN_ROSTER,
      "2023-default": MODERN_UN_ROSTER,
      "2027-default": [
        ...MODERN_UN_ROSTER,
        "CA",
        "UKR",
        "IN",
        "AU",
        "KR",
        "TW",
        "SA",
        "IR",
        "MX",
        "ZA",
        "AR",
      ],
    },
    leadership: {
      title: "Secretary-General",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members pledge to maintain international peace and security, develop friendly relations among nations, and cooperate in solving international problems.",
    category: "political",
  },
  COMMONWEALTH: {
    id: "COMMONWEALTH",
    name: "Commonwealth of Nations",
    shortName: "Commonwealth",
    description:
      "A voluntary association of sovereign states bound by shared history, language, and institutions, coordinating on development, trade, and diplomacy.",
    logoPath: "/orgs/commonwealth.svg",
    foundingMembers: ["UK", "NG"],
    foundedYear: 1949,
    // The 2027 world registers three Commonwealth members: the UK, Canada and
    // Nigeria. Earlier presets fall back to the founding pair, Canada being
    // absent from those worlds.
    foundingMembersByEra: {
      "2027-default": ["UK", "CA", "NG"],
    },
    permanentLeadership: { countryId: "UK" },
    leadership: {
      title: "Head of the Commonwealth",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members are free and equal partners who consult and cooperate in the common interests of their peoples, promoting development, mutual assistance, and consensus diplomacy under the Head of the Commonwealth.",
    category: "political",
  },
  WARSAW_PACT: {
    id: "WARSAW_PACT",
    name: "Warsaw Pact",
    shortName: "Warsaw Pact",
    description:
      "The collective-defense alliance of the socialist states, binding its members under a unified military command.",
    logoPath: "/orgs/warsaw-pact.svg",
    foundingMembers: ["RU", "DD", "PL", "HU", "RO", "BG", "CS"],
    // Albania signed the Warsaw Treaty as one of its eight founders (14 May
    // 1955) but stopped participating after the 1961 Soviet-Albanian split and
    // formally withdrew in September 1968 — so it belongs to a 1953 world and
    // not to a 1979 one. It exists only as a background entity, which
    // entity-wide membership now permits.
    foundingMembersByEra: {
      "1953-default": ["RU", "DD", "PL", "HU", "RO", "BG", "CS", "AL"],
      "1979-default": ["RU", "DD", "PL", "HU", "RO", "BG", "CS"],
    },
    // User decision: pulled earlier than history so the first cold-war preset
    // includes it; dissolved on schedule. A running game's pact is never
    // force-dissolved (member presence overrides the window).
    foundedYear: 1952,
    dissolvedYear: 1991,
    permanentLeadership: { countryId: "RU" },
    leadership: {
      title: "Supreme Commander of the Unified Command",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "An armed attack against any member shall be considered an attack against them all. Members place their forces under a unified command and render immediate assistance by all means deemed necessary.",
    category: "security",
    standingMutualDefence: true,
  },
  NON_ALIGNED: {
    id: "NON_ALIGNED",
    name: "Non-Aligned Movement",
    shortName: "Non-Aligned",
    description:
      "A movement of states that decline alliance with either bloc, coordinating through periodic summits under a rotating chair rather than a permanent secretariat.",
    logoPath: "/orgs/non-aligned-movement.svg",
    // Yugoslavia founded the movement at Belgrade; Nigeria joined after
    // independence. Of every country the game models, those two are the only
    // members it ever had — Brazil and China were observers, never members.
    //
    // NOTE: resolveOrgFundCurrencyCountry denominates an org's fund in
    // foundingMembers[0] — here YU — and reads this list, not the era override
    // below. YU is absent from the 1991/2019/2023 preset rosters, so should a
    // country join the movement in one of those worlds its fund reads in
    // Yugoslav dinar. Harmless today (convertLocal resolves rates from the
    // static COUNTRY_CONFIGS, so no NaN) and unreachable while the roster is
    // empty, but making that resolver era-aware would fix it for every org.
    foundingMembers: ["YU", "NG"],
    // The 1991/2019/2023 presets contain neither YU nor NG (nor any other
    // member), so the movement exists there but seats nobody. Countries may
    // still apply — an empty org waives the member vote at application time.
    foundingMembersByEra: {
      "1991-default": [],
      "2019-default": [],
      "2023-default": [],
    },
    // After the 1953 preset's start, so a 1953 game auto-founds it EMPTY on
    // reaching 1961 via foundDueOrganizations. Never dissolved.
    foundedYear: 1961,
    leadership: {
      title: "Chair of the Non-Aligned Movement",
      termTurns: NAM_CHAIR_TERM_TURNS,
    },
    charter:
      "Members pursue independence from great-power blocs, refusing military alliance with either, and hold to sovereign equality, non-aggression, non-interference, and peaceful coexistence.",
    category: "political",
  },
  COMECON: {
    id: "COMECON",
    name: "Council for Mutual Economic Assistance",
    shortName: "COMECON",
    description:
      "The economic coordination body of the socialist states, organising planned trade, specialisation, and technical cooperation among members.",
    logoPath: "/orgs/comecon.svg",
    // Jan 1949 Moscow founders were USSR, Bulgaria, Czechoslovakia, Hungary,
    // Poland, Romania. East Germany (DD) joined Sept 1950 — included in the
    // default post-1950 roster below. Albania joined Feb 1949 but has no
    // CountryId in this game (never seeded). Yugoslavia was expelled from
    // Cominform in 1948 and only took limited associate status in 1964 —
    // never a full member; omitted from every roster.
    foundingMembers: ["RU", "BG", "CS", "HU", "PL", "RO", "DD"],
    // Real founding (CMEA / Comecon, Moscow, January 1949) — no early pull
    // needed, unlike Warsaw Pact. Dissolved 28 June 1991; same window gate
    // as the pact (not seeded at presets whose starting year ≥ 1991).
    foundedYear: 1949,
    dissolvedYear: 1991,
    // Mongolia 1962, Cuba 1972, Vietnam 1978 joined historically but none
    // are CountryIds here, so the 1953 and 1979 game rosters stay identical.
    // 1991+/2019 presets never reach this list — dissolvedYear blocks seed.
    foundingMembersByEra: {
      "1953-default": ["RU", "BG", "CS", "HU", "PL", "RO", "DD"],
      "1979-default": ["RU", "BG", "CS", "HU", "PL", "RO", "DD"],
    },
    permanentLeadership: { countryId: "RU" },
    leadership: {
      title: "Secretary of the Council",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members coordinate national economic plans, specialise production across the community, and settle mutual trade through clearing arrangements under a common secretariat.",
    category: "economic",
  },
  // Post-2027 treaty organisations (pulled forward for 2027 Statecraft & Steel
  // Day-1 action while preserving empty default rosters for older presets).
  CRITICAL_MINERALS_CLUB: {
    id: "CRITICAL_MINERALS_CLUB",
    name: "Critical Minerals Club",
    shortName: "Minerals Club",
    description:
      "A club of producer and consumer states that pool stockpiles of lithium, cobalt, rare earths and other critical minerals and guarantee supply to one another.",
    logoPath: "/orgs/critical-minerals-club.svg",
    foundingMembers: [],
    foundingMembersByEra: {
      "2027-default": ["US", "CA", "UK", "DE", "FR", "JP", "AU"],
    },
    foundedYear: 2027,
    leadership: {
      title: "Secretary-General of the Minerals Club",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members share mineral stockpiles in a shortage, coordinate purchases and agree not to embargo one another. Its terms run five years and lapse unless members renew them.",
    category: "economic",
  },
  CLIMATE_ADAPTATION_PACT: {
    id: "CLIMATE_ADAPTATION_PACT",
    name: "Climate Adaptation Finance Pact",
    shortName: "Adaptation Pact",
    description:
      "A finance pact that pools money for sea walls, drainage, heat shelters and drought-proof farming in the member states most exposed to a warming climate.",
    logoPath: "/orgs/climate-adaptation-pact.svg",
    foundingMembers: [],
    foundingMembersByEra: {
      "2027-default": ["US", "CA", "UK", "DE", "FR", "JP", "BR", "IN"],
    },
    foundedYear: 2027,
    leadership: {
      title: "Chair of the Adaptation Fund",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members pay into a common adaptation fund and agree shared standards for flood and heat defences. Its terms run five years and lapse unless members renew them.",
    category: "economic",
  },
  AI_SAFETY_ACCORD: {
    id: "AI_SAFETY_ACCORD",
    name: "AI Safety Accord",
    shortName: "AI Accord",
    description:
      "An accord on the testing, incident reporting and limits of advanced artificial intelligence, with a shared evaluation body.",
    logoPath: "/orgs/ai-safety-accord.svg",
    foundingMembers: [],
    foundingMembersByEra: {
      "2027-default": ["US", "CA", "UK", "DE", "FR", "JP"],
    },
    foundedYear: 2027,
    leadership: {
      title: "Director of the AI Safety Board",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members test advanced AI systems before release, report serious incidents to one another and refuse to deploy systems the evaluation body finds unsafe. Its terms run five years and lapse unless members renew them.",
    category: "economic",
  },
  ARCTIC_AGREEMENT: {
    id: "ARCTIC_AGREEMENT",
    name: "Arctic Agreement",
    shortName: "Arctic",
    description:
      "An agreement on shipping lanes, fishing, resource claims and search and rescue in a melting Arctic.",
    logoPath: "/orgs/arctic-agreement.svg",
    foundingMembers: [],
    foundedYear: 2032,
    leadership: {
      title: "Chair of the Arctic Council",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members settle claims through talks, share search and rescue and agree common rules for shipping and drilling in Arctic waters. Its terms run five years and lapse unless members renew them.",
    category: "economic",
  },
  SPACE_TRAFFIC_RULES: {
    id: "SPACE_TRAFFIC_RULES",
    name: "Space Traffic Rules",
    shortName: "Space Traffic",
    description:
      "A treaty body that tracks satellites and debris, coordinates orbits and sets rules against weapons tests that litter orbit.",
    logoPath: "/orgs/space-traffic-rules.svg",
    foundingMembers: [],
    foundedYear: 2034,
    leadership: {
      title: "Director of Space Traffic Coordination",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members share tracking data, give notice of launches and manoeuvres, and refrain from tests that create lasting debris. Its terms run five years and lapse unless members renew them.",
    category: "economic",
  },
  // Day-1 2027 Statecraft & Steel multilateral forums and rival blocs.
  G7: {
    id: "G7",
    name: "Group of Seven",
    shortName: "G7",
    description:
      "Advanced-democracy economic and sanctions coordination group aligning financial, energy, and chip export policy.",
    logoPath: "/orgs/g7.svg",
    foundingMembers: ["US", "UK", "CA", "DE", "FR", "JP", "IT"],
    foundedYear: 1975,
    leadership: {
      title: "G7 Summit Chair",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members coordinate macroeconomic policy, sovereign finance, strategic tech export controls, and sanctions enforcement against international aggressors.",
    category: "economic",
  },
  BRICS: {
    id: "BRICS",
    name: "BRICS Economic Forum",
    shortName: "BRICS",
    description:
      "Major emerging-power coalition building alternative trade settlement, commodity coordination, and diplomatic counterweight to Western blocs.",
    logoPath: "/orgs/brics.svg",
    foundingMembers: ["BR", "RU", "CN", "IN", "ZA"],
    foundedYear: 2009,
    leadership: {
      title: "BRICS Rotating Chair",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members expand non-dollar trade settlement, resist unilateral sanctions, coordinate commodity markets, and advocate multipolar governance.",
    category: "economic",
  },
  SCO: {
    id: "SCO",
    name: "Shanghai Cooperation Organisation",
    shortName: "SCO",
    description:
      "Eurasian security, energy, and counter-sanctions grouping anchoring continental cooperation among Russia, China, and partners.",
    logoPath: "/orgs/sco.svg",
    foundingMembers: ["RU", "CN", "IN", "PK"],
    foundedYear: 2001,
    leadership: {
      title: "SCO Secretary-General",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members coordinate regional security, cross-border energy pipelines, intelligence sharing, and joint exercises across Eurasia.",
    category: "security",
  },
  G20: {
    id: "G20",
    name: "Group of Twenty",
    shortName: "G20",
    description:
      "Global economic steering table where rival blocs negotiate debt relief, climate finance, AI rules, and crisis stabilization.",
    logoPath: "/orgs/g20.svg",
    foundingMembers: [
      "US",
      "CA",
      "UK",
      "DE",
      "FR",
      "IT",
      "JP",
      "CN",
      "RU",
      "BR",
      "IN",
      "AU",
      "KR",
      "TR",
      "SA",
      "MX",
      "ID",
      "ZA",
    ],
    foundedYear: 1999,
    leadership: {
      title: "G20 Presidency",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members negotiate coordinated fiscal responses, global minimum standards, climate transition finance, and multilateral debt restructuring.",
    category: "political",
  },
  WTO: {
    id: "WTO",
    name: "World Trade Organization",
    shortName: "WTO",
    description:
      "Global trade rulebook governing tariff ceilings, supply-chain disputes, retaliatory rulings, and free-trade agreements.",
    logoPath: "/orgs/wto.svg",
    foundingMembers: [
      "US",
      "CA",
      "UK",
      "DE",
      "FR",
      "IT",
      "ES",
      "SE",
      "FI",
      "AT",
      "GR",
      "PL",
      "IE",
      "JP",
      "KR",
      "CN",
      "BR",
      "IN",
      "AU",
      "TR",
      "NG",
    ],
    foundedYear: 1995,
    leadership: {
      title: "Director-General",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members bind tariff schedules, resolve trade disputes, authorize retaliatory remedies against illegal dumping or embargoes, and lower barriers.",
    category: "economic",
  },
  WHO: {
    id: "WHO",
    name: "World Health Organization",
    shortName: "WHO",
    description:
      "Global health and pandemic-preparedness agency pooling vaccine funds, pathogen alerts, and emergency medical supply chains.",
    logoPath: "/orgs/who.svg",
    foundingMembers: [
      "US",
      "CA",
      "UK",
      "DE",
      "FR",
      "IT",
      "ES",
      "SE",
      "FI",
      "AT",
      "GR",
      "PL",
      "IE",
      "JP",
      "CN",
      "RU",
      "BR",
      "IN",
      "AU",
      "NG",
      "TR",
    ],
    foundedYear: 1948,
    leadership: {
      title: "WHO Director-General",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members coordinate pandemic alerts, pool emergency health funding, share vaccine stockpiles, and enforce travel/biosecurity protocols.",
    category: "political",
  },
  REFUGEE_COMPACT: {
    id: "REFUGEE_COMPACT",
    name: "Global Refugee Compact",
    shortName: "Refugee Compact",
    description:
      "Multilateral asylum and displacement treaty managing shared reception quotas, pooled housing funds, and resettlement across war and climate surges.",
    logoPath: "/orgs/refugee-compact.svg",
    foundingMembers: [
      "US",
      "CA",
      "UK",
      "DE",
      "FR",
      "IT",
      "ES",
      "SE",
      "FI",
      "AT",
      "GR",
      "PL",
      "IE",
      "JP",
      "BR",
      "AU",
      "TR",
    ],
    foundedYear: 2018,
    leadership: {
      title: "High Commissioner for Refugees",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members pledge reception quotas, pool emergency housing and integration finance, and coordinate humanitarian corridors during wars and climate shocks.",
    category: "political",
  },
  PARIS_ACCORD: {
    id: "PARIS_ACCORD",
    name: "Paris Climate Accord",
    shortName: "Paris Accord",
    description:
      "Binding global climate treaty tracking emissions pledges, pooled clean-transition finance, and carbon border adjustments against free-riders.",
    logoPath: "/orgs/paris-accord.svg",
    foundingMembers: [
      "US",
      "CA",
      "UK",
      "DE",
      "FR",
      "IT",
      "ES",
      "SE",
      "FI",
      "AT",
      "GR",
      "PL",
      "IE",
      "JP",
      "CN",
      "RU",
      "BR",
      "IN",
      "AU",
      "NG",
      "TR",
    ],
    foundedYear: 2016,
    leadership: {
      title: "COP President",
      termTurns: DEFAULT_LEADERSHIP_TERM_TURNS,
    },
    charter:
      "Members submit emissions-cut commitments, fund green transition and adaptation transfers, and levy carbon border tariffs on non-compliant states.",
    category: "economic",
  },
};

export const INTERNATIONAL_ORGANIZATION_ORDER: BuiltInInternationalOrganizationId[] = [
  "EU",
  "NATO",
  "UN",
  "COMMONWEALTH",
  "WARSAW_PACT",
  "NON_ALIGNED",
  "COMECON",
  "CRITICAL_MINERALS_CLUB",
  "CLIMATE_ADAPTATION_PACT",
  "AI_SAFETY_ACCORD",
  "ARCTIC_AGREEMENT",
  "SPACE_TRAFFIC_RULES",
  "G7",
  "BRICS",
  "SCO",
  "G20",
  "WTO",
  "WHO",
  "REFUGEE_COMPACT",
  "PARIS_ACCORD",
];

export function getOrganizationDef(
  id: BuiltInInternationalOrganizationId
): InternationalOrganizationDef {
  return INTERNATIONAL_ORGANIZATIONS[id];
}

export function isBuiltInInternationalOrganizationId(
  id: string
): id is BuiltInInternationalOrganizationId {
  return id in INTERNATIONAL_ORGANIZATIONS;
}

/**
 * Validates the slug format used for player-created orgs. We restrict to
 * lowercase letters, digits, and hyphens (2-32 chars), require start/end to
 * be alphanumeric so URLs are clean, and reject built-in IDs to avoid
 * collisions.
 */
export function isValidCustomOrganizationSlug(id: string): boolean {
  // Reject built-in ids case-insensitively — org page URLs resolve case-insensitively,
  // so a custom slug "eu" would collide with the built-in "EU".
  const builtinIds = Object.keys(INTERNATIONAL_ORGANIZATIONS).map((k) => k.toLowerCase());
  if (builtinIds.includes(id.toLowerCase())) return false;
  return /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/.test(id);
}

/**
 * Default leadership term length (in turns) for player-created orgs. Matches
 * the built-in default (~2 game years).
 */
export const CUSTOM_ORG_DEFAULT_LEADERSHIP_TERM_TURNS = DEFAULT_LEADERSHIP_TERM_TURNS;

/**
 * Country-by-country mapping from foreign-affairs cabinet seat ID to country.
 * Used by `requireForeignMinister` to authorize diplomatic actions. Only the
 * seated (or acting) holder of the mapped seat may act.
 */
export const FOREIGN_AFFAIRS_POSITION_BY_COUNTRY: Record<CountryId, string | null> = {
  US: US_CABINET_SEAT_IDS.foreignAffairs,
  UK: UK_CABINET_SEAT_IDS.foreignAffairs,
  DE: DE_CABINET_SEAT_IDS.foreignAffairs,
  JP: JP_CABINET_SEAT_IDS.foreignAffairs,
  IE: IE_CABINET_SEAT_IDS.foreignAffairs,
  BR: BR_CABINET_SEAT_IDS.foreignAffairs,
  CN: CN_CABINET_SEAT_IDS.foreignAffairs,
  NG: NG_CABINET_SEAT_IDS.foreignAffairs,
  // The eastern bloc and RU reuse DD_CABINET_POSITIONS, which defines a real
  // `minister_of_foreign_affairs`. These must not be null: a player foreign
  // minister would otherwise go unrecognized and only the head-of-government
  // fallback could act. Note `minister_of_foreign_trade` is NOT this seat.
  HU: HU_CABINET_SEAT_IDS.foreignAffairs,
  PL: PL_CABINET_SEAT_IDS.foreignAffairs,
  RO: RO_CABINET_SEAT_IDS.foreignAffairs,
  YU: YU_CABINET_SEAT_IDS.foreignAffairs,
  BG: BG_CABINET_SEAT_IDS.foreignAffairs,
  // The Ukrainian and Byelorussian SSRs ran their own foreign ministries and
  // held UN seats in their own right from 1945, which is exactly why they are
  // the two union republics with a real seat here rather than a null.
  BLR: BLR_CABINET_SEAT_IDS.foreignAffairs,
  UKR: UKR_CABINET_SEAT_IDS.foreignAffairs,
  CS: CS_CABINET_SEAT_IDS.foreignAffairs,
  BAL: BAL_CABINET_SEAT_IDS.foreignAffairs,
  RU: RU_CABINET_SEAT_IDS.foreignAffairs,
  FR: FR_CABINET_SEAT_IDS.foreignAffairs,
  IT: IT_CABINET_SEAT_IDS.foreignAffairs,
  ES: ES_CABINET_SEAT_IDS.foreignAffairs,
  SE: SE_CABINET_SEAT_IDS.foreignAffairs,
  TR: TR_CABINET_SEAT_IDS.foreignAffairs,
  GR: GR_CABINET_SEAT_IDS.foreignAffairs,
  AT: AT_CABINET_SEAT_IDS.foreignAffairs,
  FI: FI_CABINET_SEAT_IDS.foreignAffairs,
  DD: DD_CABINET_SEAT_IDS.foreignAffairs,
  // Sub-national entities. Both define `externalAffairsSecretary`; neither can be
  // a belligerent (validateDeclareWar refuses any target not enabled for players),
  // and the diplomatic surfaces for a devolved administration are unverified. The
  // completeness test below carries them as named exceptions so this stays visible.
  SCO: SCO_CABINET_SEAT_IDS.foreignAffairs,
  WAL: WAL_CABINET_SEAT_IDS.foreignAffairs,
  CA: CA_CABINET_SEAT_IDS.foreignAffairs,
  QC: QC_CABINET_SEAT_IDS.foreignAffairs,
  AB: AB_CABINET_SEAT_IDS.foreignAffairs,
  RTX: RTX_CABINET_SEAT_IDS.foreignAffairs,
  NEN: NEN_CABINET_SEAT_IDS.foreignAffairs,
  RCA: RCA_CABINET_SEAT_IDS.foreignAffairs,
  IN: IN_CABINET_SEAT_IDS.foreignAffairs,
  AU: AU_CABINET_SEAT_IDS.foreignAffairs,
  KR: KR_CABINET_SEAT_IDS.foreignAffairs,
  TW: TW_CABINET_SEAT_IDS.foreignAffairs,
  SA: SA_CABINET_SEAT_IDS.foreignAffairs,
  IR: IR_CABINET_SEAT_IDS.foreignAffairs,
  MX: MX_CABINET_SEAT_IDS.foreignAffairs,
  ZA: ZA_CABINET_SEAT_IDS.foreignAffairs,
  AR: AR_CABINET_SEAT_IDS.foreignAffairs,
};

/**
 * Cabinet seat that owns trade policy per country (the existing trade-stance
 * holder). Used by `requireTradeMinister` to authorize trade actions such as
 * temporary embargoes. Only the seated (or acting) holder of the mapped seat may
 * act.
 */
export const TRADE_MINISTER_POSITION_BY_COUNTRY: Record<CountryId, string | null> = {
  US: US_CABINET_SEAT_IDS.tradeMinister,
  UK: UK_CABINET_SEAT_IDS.tradeMinister,
  DE: DE_CABINET_SEAT_IDS.tradeMinister,
  JP: JP_CABINET_SEAT_IDS.tradeMinister,
  CN: CN_CABINET_SEAT_IDS.tradeMinister,
  IE: IE_CABINET_SEAT_IDS.tradeMinister, // Minister for Enterprise, Trade and Employment
  BR: BR_CABINET_SEAT_IDS.tradeMinister,
  NG: NG_CABINET_SEAT_IDS.tradeMinister,
  HU: HU_CABINET_SEAT_IDS.tradeMinister,
  PL: PL_CABINET_SEAT_IDS.tradeMinister,
  RO: RO_CABINET_SEAT_IDS.tradeMinister,
  YU: YU_CABINET_SEAT_IDS.tradeMinister,
  BG: BG_CABINET_SEAT_IDS.tradeMinister,
  BLR: BLR_CABINET_SEAT_IDS.tradeMinister,
  UKR: UKR_CABINET_SEAT_IDS.tradeMinister,
  CS: CS_CABINET_SEAT_IDS.tradeMinister,
  BAL: BAL_CABINET_SEAT_IDS.tradeMinister,
  RU: RU_CABINET_SEAT_IDS.tradeMinister,
  FR: FR_CABINET_SEAT_IDS.tradeMinister,
  IT: IT_CABINET_SEAT_IDS.tradeMinister,
  ES: ES_CABINET_SEAT_IDS.tradeMinister,
  SE: SE_CABINET_SEAT_IDS.tradeMinister,
  TR: TR_CABINET_SEAT_IDS.tradeMinister,
  GR: GR_CABINET_SEAT_IDS.tradeMinister,
  AT: AT_CABINET_SEAT_IDS.tradeMinister,
  FI: FI_CABINET_SEAT_IDS.tradeMinister,
  DD: DD_CABINET_SEAT_IDS.tradeMinister,
  // Sub-national entities. Both define `externalAffairsSecretary`; neither can be
  // a belligerent (validateDeclareWar refuses any target not enabled for players),
  // and the diplomatic surfaces for a devolved administration are unverified. The
  // completeness test below carries them as named exceptions so this stays visible.
  SCO: SCO_CABINET_SEAT_IDS.tradeMinister,
  WAL: WAL_CABINET_SEAT_IDS.tradeMinister,
  CA: CA_CABINET_SEAT_IDS.tradeMinister,
  QC: QC_CABINET_SEAT_IDS.tradeMinister,
  AB: AB_CABINET_SEAT_IDS.tradeMinister,
  RTX: RTX_CABINET_SEAT_IDS.tradeMinister,
  NEN: NEN_CABINET_SEAT_IDS.tradeMinister,
  RCA: RCA_CABINET_SEAT_IDS.tradeMinister,
  IN: IN_CABINET_SEAT_IDS.tradeMinister,
  AU: AU_CABINET_SEAT_IDS.tradeMinister,
  KR: KR_CABINET_SEAT_IDS.tradeMinister,
  TW: TW_CABINET_SEAT_IDS.tradeMinister,
  SA: SA_CABINET_SEAT_IDS.tradeMinister,
  IR: IR_CABINET_SEAT_IDS.tradeMinister,
  MX: MX_CABINET_SEAT_IDS.tradeMinister,
  ZA: ZA_CABINET_SEAT_IDS.tradeMinister,
  AR: AR_CABINET_SEAT_IDS.tradeMinister,
};
