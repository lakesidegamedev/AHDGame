/**
 * Per-country expectations for the admin readiness diagnostic. Drives
 * /api/admin/country/[code]/readiness and the CountryReadinessPanel UI.
 *
 * To add a country: add an entry below. To tighten a check: edit the
 * expected count in place.
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { checkGovernmentFormation } from "@/lib/constants/readinessChecks";
import { JP_READINESS_EXPECTATIONS } from "@/lib/countries/jp/data/jpReadinessExpectations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { landeslistenCollection } from "@/lib/db/repositories/landeslisten";
import type { Document } from "mongodb";
import { countryLeaderStatesCollection } from "@/lib/db/repositories/countryLeaderStates";

export interface ReadinessCheck {
  name: string;
  status: "ok" | "missing" | "warning";
  count?: number;
  detail?: string;
}

export interface CountryReadinessExpectations {
  /** Expected count of states/regions for this country. */
  regionCount: number;
  /** Expected minimum count of seeded parties. */
  partyMin: number;
  /** Human-readable roster shown in the detail string. */
  partyRoster: string;
  /** Expected minimum statePartyOrg rows. */
  statePartyOrgMin: number;
  /** Expected minimum seats. */
  seatMin: number;
  /** Seat composition note for the detail string. */
  seatNote: string;
  /** Expected minimum NPP roster size. */
  nppMin: number;
  nppNote: string;
  /** Expected minimum electedOfficials. */
  officialMin: number;
  /** Expected demographic rows (typically = regionCount). */
  demographicsCount: number;
  /** Filter for the stateMetrics readiness check (applied via countDocuments). */
  stateMetricsFilter: Record<string, unknown>;
  /** Expected stateMetrics count. */
  stateMetricsCount: number;
  /** Expected minimum legislation types (countDocuments({ countryId })). */
  legislationTypesMin: number;
  /** Country-specific extra checks colocated with the country. */
  extras?: Array<(db: Db) => Promise<ReadinessCheck>>;
}

/** RU: leader-confidence state (post-Premier-install). */
async function checkRUCountryLeaderStates(db: Db): Promise<ReadinessCheck> {
  const count = await countryLeaderStatesCollection<{ _id: string }>(db).countDocuments({
    _id: { $regex: "^RU_" },
  });
  return {
    name: "CountryLeaderStates",
    status: count > 0 ? "ok" : "warning",
    count,
    detail: count > 0 ? `${count} leader confidence state(s)` : "No leader installed yet",
  };
}

/** CN: leader-confidence state (post-PM-install). */
async function checkCNCountryLeaderStates(db: Db): Promise<ReadinessCheck> {
  const count = await countryLeaderStatesCollection<{ _id: string }>(db).countDocuments({
    _id: { $regex: "^CN_" },
  });
  const characterCount = await charactersCollection(db).countDocuments({ countryId: "CN" });
  return {
    name: "CountryLeaderStates",
    status: count > 0 || characterCount === 0 ? "ok" : "warning",
    count,
    detail:
      count > 0
        ? `${count} leader confidence state(s)`
        : characterCount === 0
          ? "No player character leader to track"
          : "No leader installed yet",
  };
}

/** CN: government formation doc */

/** DE: Landeslisten populated. */
async function checkDELandeslisten(db: Db): Promise<ReadinessCheck> {
  const count = await landeslistenCollection<Document>(db).countDocuments({ countryId: "DE" });
  const characterCount = await charactersCollection(db).countDocuments({ countryId: "DE" });
  return {
    name: "Landeslisten",
    status: count > 0 || characterCount === 0 ? "ok" : "warning",
    count,
    detail:
      count > 0
        ? `${count} Landeslisten entries`
        : characterCount === 0
          ? "No resident party members to populate Landeslisten"
          : "No Landeslisten yet (chairs not yet published)",
  };
}

export const COUNTRY_READINESS_EXPECTATIONS: Partial<
  Record<CountryId, CountryReadinessExpectations>
> = {
  US: {
    regionCount: 51,
    partyMin: 2,
    partyRoster: "Democratic, Republican",
    statePartyOrgMin: 96, // 48 contiguous × 2 under 1953; 50 × 2 under later presets

    seatMin: 535,
    seatNote: "Expected ≥535 (435 House + 100 Senate)",
    nppMin: 0,
    nppNote: "NPPs are optional for US",
    officialMin: 535,
    demographicsCount: 51,
    stateMetricsFilter: { countryId: "US" },
    stateMetricsCount: 51,
    legislationTypesMin: 0,
    extras: [(db) => checkGovernmentFormation("US", db)],
  },
  UK: {
    regionCount: 12,
    partyMin: 5,
    partyRoster: "Conservative, Labour, Lib Dem, SNP, Green",
    statePartyOrgMin: 60,
    seatMin: 650,
    seatNote: "Expected ≥650 (Commons)",
    // ⚠ A BLOC COUNT, NOT A SEAT COUNT. This read 600, as if the Commons were
    // 650 individually-seeded politicians. It never has been: an
    // `electedOfficials` row is one (region, party) bloc carrying `seatsHeld`,
    // and it references ONE npp. A fully seeded 650-seat Commons is ~85 rows and
    // ~104 NPPs, so the old floor could not be met by a correct seed -- it
    // warned on every reset. Germany (200) and China (70) were already written
    // against blocs; these two were the outliers.
    //
    // Set well under the observed count on purpose: the floor exists to catch a
    // seed that produced nothing, and the bloc count falls in sparser eras where
    // fewer parties stand.
    nppMin: 30,
    nppNote: "Expected ≥30 Commons party blocs (one NPP each, not one per seat)",
    officialMin: 600,
    demographicsCount: 12,
    stateMetricsFilter: { countryId: "UK" },
    stateMetricsCount: 12,
    legislationTypesMin: 0,
    // The UK row is written by `updateGovernmentSeats` on the first processed
    // turn, not at seed time, so a turn-1 world legitimately has none yet.
    extras: [(db) => checkGovernmentFormation("UK", db, { createdOnFirstTurn: true })],
  },
  DE: {
    regionCount: 16,
    partyMin: 7,
    partyRoster: "SPD, CDU, CSU, GRN, FDP, LNK, AfD",
    statePartyOrgMin: 112,
    seatMin: 16,
    seatNote: "Expected ≥16 (Bundestag + ministerPresident)",
    nppMin: 200,
    nppNote: "Expected ≥217 (201 Bundestag + 16 Minister-Presidents)",
    officialMin: 200,
    demographicsCount: 16,
    // Bare Land codes (BW, BY, NW…), like every other country's region docs.
    // The `de_` prefix is the national-scope convention (`de_national`), so an
    // `^de_` regex matched none of the seeded Länder and read as "0 found".
    stateMetricsFilter: { countryId: "DE" },
    stateMetricsCount: 16,
    legislationTypesMin: 1,
    extras: [(db) => checkGovernmentFormation("DE", db), checkDELandeslisten],
  },
  JP: JP_READINESS_EXPECTATIONS,
  CN: {
    regionCount: 7,
    partyMin: 3,
    partyRoster: "CCP, CDL, CNDCA",
    statePartyOrgMin: 21,
    seatMin: 14,
    seatNote: "Expected ≥14 (7 npcDelegate + 7 governor)",
    nppMin: 21,
    nppNote: "Expected ≥21 (3 per region)",
    officialMin: 21,
    demographicsCount: 7,
    stateMetricsFilter: {
      _id: { $in: ["DB", "HB", "HD", "HZ", "HN", "XN", "XB"] },
    },
    stateMetricsCount: 7,
    legislationTypesMin: 1,
    extras: [(db) => checkGovernmentFormation("CN", db), checkCNCountryLeaderStates],
  },
  // France (Fifth Republic; 8 macro-regions from the authored 2027 bundle).
  FR: {
    regionCount: 8,
    partyMin: 4,
    partyRoster: "RN, RE, LFI, LR, EELV",
    statePartyOrgMin: 16,
    seatMin: 0,
    seatNote: "Seat registry backfills from resolved elections (0 at fresh seed)",
    nppMin: 0,
    nppNote: "NPPs seeded from authored seats and elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "FR" },
    stateMetricsCount: 8,
    legislationTypesMin: 0,
  },
  // Soviet Union (Cold-War presets only — RU seeds no regions under 2019/1991,
  // so run this report against a 1953/1979 world).
  RU: {
    regionCount: 17,
    partyMin: 1,
    partyRoster: "CPSU",
    statePartyOrgMin: 17,
    // The seats registry backfills from resolved elections
    // (backfillMissingSeats) — RU has no static seedSeats section, so a fresh
    // world legitimately starts at 0.
    seatMin: 0,
    seatNote: "Seat registry backfills from resolved elections (0 at fresh seed)",
    nppMin: 70,
    nppNote: "Expected ≥70 (34 Union + 34 Nationalities delegation rows + Premier + Chairman)",
    officialMin: 70,
    // 14 regions: Ukraine, Byelorussia and the Baltics left RU to become their
    // own countries and are checked under their own entries.
    demographicsCount: 14,
    stateMetricsFilter: {
      _id: {
        $in: [
          "CEN",
          "NWR",
          "NOR",
          "CBE",
          "VOL",
          "NCA",
          "URA",
          "WSB",
          "ESB",
          "FEA",
          "KAZ",
          "TRA",
          "CAS",
          "MOL",
        ],
      },
    },
    stateMetricsCount: 14,
    legislationTypesMin: 1,
    extras: [(db) => checkGovernmentFormation("RU", db), checkRUCountryLeaderStates],
  },
  // East Germany (Cold-War presets only — DD seeds no regions under 2019/1991).
  // Both Cold-War eras seed the same 6 eastern Länder (BEO/MV/BB/ST/SN/TH), so
  // the exact-match region/metric checks below hold in 1953 and 1979 alike.
  DD: {
    regionCount: 6,
    partyMin: 5,
    partyRoster: "SED, CDU, LDPD, NDPD, DBD (National Front)",
    statePartyOrgMin: 30, // 6 Länder × 5 National Front parties (SED + 4 bloc)
    seatMin: 0, // Volkskammer roster seeds from historicalSeats + backfills
    seatNote: "Volkskammer (500) seeds from historicalSeats + backfills from resolved elections",
    nppMin: 0,
    nppNote: "One-party National Front — no separate NPP roster requirement",
    officialMin: 15, // ≥15 Volkskammer seat rows (1953 floor; 1979 seeds 30)
    demographicsCount: 6,
    stateMetricsFilter: {
      _id: { $in: ["BEO", "MV", "BB", "ST", "SN", "TH"] },
    },
    stateMetricsCount: 6,
    legislationTypesMin: 1,
    extras: [(db) => checkGovernmentFormation("DD", db)],
  },
  IE: {
    regionCount: 8,
    partyMin: 5,
    partyRoster: "Fine Gael, Fianna Fáil, Sinn Féin, Labour, Green",
    statePartyOrgMin: 40, // 8 regions × 5 default parties (see ieRegionVoteShares.ts)
    seatMin: 160,
    seatNote: "Expected ≥160 (Dáil Éireann). Seanad excluded from player loop.",
    nppMin: 0,
    nppNote: "NPPs spawned by elections post-bootstrap; no IE historical seed yet",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "IE" },
    stateMetricsCount: 8,
    legislationTypesMin: 50,
    extras: [(db) => checkGovernmentFormation("IE", db)],
  },
  BR: {
    regionCount: 5,
    partyMin: 3,
    partyRoster: "PT, PL, MDB, UNIÃO, PSD",
    statePartyOrgMin: 15,
    seatMin: 0,
    seatNote: "Seat registry backfills from resolved elections (0 at fresh seed)",
    nppMin: 0,
    nppNote: "NPPs spawned by elections/regional seed; floor stays permissive",
    officialMin: 0,
    demographicsCount: 5,
    stateMetricsFilter: { countryId: "BR" },
    stateMetricsCount: 5,
    legislationTypesMin: 0,
  },
  NG: {
    regionCount: 6,
    // Parties are preset-gated (validForPresets):
    //   1953 → NCNC / AG / NPC (late-colonial regional triad = 3)
    //   1991 → SDP / NRC (Third Republic = 2)
    //   2019 → APC / PDP / LP / NNPP / APGA (5)
    // Floor at 2 so the diagnostic passes on every live preset.
    partyMin: 2,
    partyRoster: "1953: NCNC, AG, NPC · 1991: SDP, NRC · 2019: APC, PDP, LP, NNPP, APGA",
    // statePartyOrg is preset-scoped: 1953 = 3×6 = 18; 1991 = 2×6 = 12; 2019 = 5×6 = 30.
    // Use the 1991 floor so the diagnostic passes on the live preset.
    statePartyOrgMin: 12,
    seatMin: 18,
    seatNote: "Expected ≥18 (6 geopolitical zones × House + Senate + Governor)",
    nppMin: 0,
    nppNote: "NPPs spawned by elections / governor historical seeds; floor stays permissive",
    officialMin: 0,
    demographicsCount: 6,
    stateMetricsFilter: { countryId: "NG" },
    stateMetricsCount: 6,
    legislationTypesMin: 50, // 54 ng-scoped types authored (ngLegislationTypes.ts)
    extras: [(db) => checkGovernmentFormation("NG", db)],
  },
  CA: {
    regionCount: 13,
    partyMin: 5,
    partyRoster: "LIB, CON, NDP, BQ, GRN",
    // Every party is organized in all 13 provinces and territories; the Quebec
    // party sits at the floor outside Quebec.
    statePartyOrgMin: 65,
    seatMin: 343,
    seatNote: "Expected ≥343 (House of Commons)",
    // Bloc rows, one NPP each, as for the UK.
    nppMin: 20,
    nppNote: "Expected ≥20 Commons party blocs (one NPP each, not one per seat)",
    officialMin: 320,
    demographicsCount: 13,
    stateMetricsFilter: { countryId: "CA" },
    stateMetricsCount: 13,
    legislationTypesMin: 1,
    extras: [(db) => checkGovernmentFormation("CA", db)],
  },
  // Eastern bloc Tier-1 (1953/1979 Cold-War presets) — one-party planned economies
  // promoted to full-autonomous economy-preview (product decision 2026-07-25).
  PL: {
    regionCount: 8,
    partyMin: 1,
    partyRoster: "PZPR",
    statePartyOrgMin: 8, // 8 regions × 1 ruling party
    seatMin: 0,
    seatNote: "Sejm roster seeds from historicalSeats + backfills from resolved elections",
    nppMin: 0,
    nppNote: "One-party National Unity Front — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "PL" },
    stateMetricsCount: 8,
    legislationTypesMin: 0,
  },
  CS: {
    regionCount: 4,
    partyMin: 1,
    partyRoster: "KSČ",
    statePartyOrgMin: 4,
    seatMin: 0,
    seatNote: "Chamber of the People seeds from historicalSeats + backfills",
    nppMin: 0,
    nppNote: "One-party National Front — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 4,
    stateMetricsFilter: { countryId: "CS" },
    stateMetricsCount: 4,
    legislationTypesMin: 0,
  },
  HU: {
    regionCount: 6,
    partyMin: 1,
    // Parties are preset-gated: 1953 → MDP; 1979 → MSZMP.
    partyRoster: "1953: MDP · 1979: MSZMP",
    statePartyOrgMin: 6,
    seatMin: 0,
    seatNote: "National Assembly seeds from historicalSeats + backfills",
    nppMin: 0,
    nppNote: "One-party — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 6,
    stateMetricsFilter: { countryId: "HU" },
    stateMetricsCount: 6,
    legislationTypesMin: 0,
  },
  RO: {
    regionCount: 7,
    partyMin: 1,
    // Parties are preset-gated: 1953 → PMR; 1979 → PCR.
    partyRoster: "1953: PMR · 1979: PCR",
    statePartyOrgMin: 7,
    seatMin: 0,
    seatNote: "Grand National Assembly seeds from historicalSeats + backfills",
    nppMin: 0,
    nppNote: "One-party — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 7,
    stateMetricsFilter: { countryId: "RO" },
    stateMetricsCount: 7,
    legislationTypesMin: 0,
  },
  BG: {
    regionCount: 5,
    partyMin: 1,
    partyRoster: "BKP",
    statePartyOrgMin: 5,
    seatMin: 0,
    seatNote: "National Assembly seeds from historicalSeats + backfills",
    nppMin: 0,
    nppNote: "One-party Fatherland Front — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 5,
    stateMetricsFilter: { countryId: "BG" },
    stateMetricsCount: 5,
    legislationTypesMin: 0,
  },
  // Soviet union republics. Same shape as the satellites: one ruling party, one
  // statePartyOrg row per region, seats from historicalSeats. The seat and NPP
  // minimums stay at 0 for the same reason they do for BG - a single-slate
  // Supreme Soviet has no opposition roster to require.
  UKR: {
    regionCount: 6,
    partyMin: 1,
    partyRoster: "KPU",
    statePartyOrgMin: 6,
    seatMin: 0,
    seatNote: "Supreme Soviet of the Ukrainian SSR (435) seeds from historicalSeats + backfills",
    nppMin: 0,
    nppNote: "One-party republican branch of the CPSU — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 6,
    stateMetricsFilter: { countryId: "UKR" },
    stateMetricsCount: 6,
    legislationTypesMin: 0,
  },
  BLR: {
    regionCount: 6,
    partyMin: 1,
    partyRoster: "CPB",
    statePartyOrgMin: 6,
    seatMin: 0,
    seatNote: "Supreme Soviet of the Byelorussian SSR (360) seeds from historicalSeats + backfills",
    nppMin: 0,
    nppNote: "One-party republican branch of the CPSU — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 6,
    stateMetricsFilter: { countryId: "BLR" },
    stateMetricsCount: 6,
    legislationTypesMin: 0,
  },
  // Three republics modelled as one country, so every per-region count is 3.
  BAL: {
    regionCount: 3,
    partyMin: 1,
    partyRoster: "CPSU",
    statePartyOrgMin: 3,
    seatMin: 0,
    seatNote: "Baltic republican Supreme Soviets (300 combined) seed from historicalSeats",
    nppMin: 0,
    nppNote: "One-party republican organisations of the CPSU — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 3,
    stateMetricsFilter: { countryId: "BAL" },
    stateMetricsCount: 3,
    legislationTypesMin: 0,
  },
  YU: {
    regionCount: 8,
    partyMin: 1,
    partyRoster: "SKJ",
    statePartyOrgMin: 8,
    seatMin: 0,
    seatNote: "Federal Assembly seeds from historicalSeats + backfills",
    nppMin: 0,
    nppNote: "One-party League of Communists — no separate NPP roster requirement",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "YU" },
    stateMetricsCount: 8,
    legislationTypesMin: 0,
  },
  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  IT: {
    regionCount: 8,
    partyMin: 6,
    partyRoster: "FDI, PD, M5S, LEGA, FI, AVS",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "IT" },
    stateMetricsCount: 8,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  ES: {
    regionCount: 8,
    partyMin: 6,
    partyRoster: "VOX, SUMAR, ERC, JUNTS, PSOE, PP",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "ES" },
    stateMetricsCount: 8,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  SE: {
    regionCount: 8,
    partyMin: 8,
    partyRoster: "SD, KD, MP, L, SAP, M, C, V",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "SE" },
    stateMetricsCount: 8,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  TR: {
    regionCount: 8,
    partyMin: 6,
    partyRoster: "AKP, İYİ, DEM, YRP, CHP, MHP",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "TR" },
    stateMetricsCount: 8,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  GR: {
    regionCount: 6,
    partyMin: 5,
    partyRoster: "SYRIZA, PASOK, EL, ND, KKE",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 6,
    stateMetricsFilter: { countryId: "GR" },
    stateMetricsCount: 6,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  AT: {
    regionCount: 5,
    partyMin: 5,
    partyRoster: "SPÖ, NEOS, ÖVP, FPÖ, Grüne",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 5,
    stateMetricsFilter: { countryId: "AT" },
    stateMetricsCount: 5,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  FI: {
    regionCount: 6,
    partyMin: 6,
    partyRoster: "PS, KESK, VIHR, SDP, Kok, Vas",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 6,
    stateMetricsFilter: { countryId: "FI" },
    stateMetricsCount: 6,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  IN: {
    regionCount: 6,
    partyMin: 8,
    partyRoster: "BJP, INC, SP, AITC, DMK, TDP, JDU, OTH",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 6,
    stateMetricsFilter: { countryId: "IN" },
    stateMetricsCount: 6,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  AU: {
    regionCount: 8,
    partyMin: 4,
    partyRoster: "ALP, LNP, GRN, IND",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 8,
    stateMetricsFilter: { countryId: "AU" },
    stateMetricsCount: 8,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  KR: {
    regionCount: 6,
    partyMin: 5,
    partyRoster: "DPK, PPP, RKP, NRP, OTH",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 6,
    stateMetricsFilter: { countryId: "KR" },
    stateMetricsCount: 6,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  TW: {
    regionCount: 5,
    partyMin: 4,
    partyRoster: "DPP, KMT, TPP, IND",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 5,
    stateMetricsFilter: { countryId: "TW" },
    stateMetricsCount: 5,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  SA: {
    regionCount: 5,
    partyMin: 3,
    partyRoster: "RCB, VTF, CCB",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 5,
    stateMetricsFilter: { countryId: "SA" },
    stateMetricsCount: 5,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  IR: {
    regionCount: 5,
    partyMin: 4,
    partyRoster: "PRN, REF, MOD, IND",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 5,
    stateMetricsFilter: { countryId: "IR" },
    stateMetricsCount: 5,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  MX: {
    regionCount: 5,
    partyMin: 6,
    partyRoster: "MORENA, PAN, PRI, MC, PVEM, PT",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 5,
    stateMetricsFilter: { countryId: "MX" },
    stateMetricsCount: 5,
    legislationTypesMin: 0,
  },

  // 2027 enabled country; min floors keep the diagnostic useful across eras.
  ZA: {
    regionCount: 5,
    partyMin: 6,
    partyRoster: "ANC, DA, MK, EFF, IFP, PA",
    statePartyOrgMin: 1,
    seatMin: 0,
    seatNote: "Seat registry backfills from authored/resolved elections",
    nppMin: 0,
    nppNote: "NPPs spawn from authored seats/elections; floor stays permissive",
    officialMin: 0,
    demographicsCount: 5,
    stateMetricsFilter: { countryId: "ZA" },
    stateMetricsCount: 5,
    legislationTypesMin: 0,
  },
};
