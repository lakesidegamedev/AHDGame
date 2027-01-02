/**
 * Seeds historical NPPs and elected officials based on February 2020 data.
 * Called during game reset to populate Congress/Parliament with accurate
 * party composition.
 */

import { ObjectId, type Db } from "mongodb";
import { generateUniqueNPPName } from "./nameGenerator";
import { selectPoliticianImage, weightedRandomEthnicity } from "./generator";
import { getHistoricalRosterEntry, type HistoricalRosterEntry } from "./historicalRosters";
import { NPP_ECONOMY_DEFAULTS } from "./economyDefaults";
import { reserveSequentialIds } from "@/lib/db/sequentialId";
import { escapeRegex } from "@/lib/utils/escapeRegex";
import type { OfficeType } from "@/lib/db/types/character";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import { getPresetSeats, seatGroupsFor } from "@/lib/seats/rules/historicalSeats";
import type { HistoricalSeat } from "@/lib/constants/historicalSeatsTables";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isRpRegionId, RP_PRESET_ID, type RegionMode } from "@/lib/world/rp/rpModeManifest";
import { remapCountrySeatsForRp } from "@/lib/world/rp/rpHistoricalSeats";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { CA_PARTY_SLUG_TO_NAME } from "@/lib/countries/ca/data/caParties";

/**
 * Slug → party-name lookup used at resolve time. Exported so tests can
 * statically assert that every party slug in `getPresetSeats(preset)` has
 * either a SLUG_TO_NAME entry that maps to a seeded preset-valid party
 * name, or is in {@link INDEPENDENT_SLUGS}.
 *
 * Names MUST match the names in the seed files
 * (`src/lib/seeds/reference/politicalParties.ts`, `src/lib/countries/uk/data/ukParties.ts`,
 * `src/lib/countries/jp/data/jpParties.ts`, `src/lib/countries/de/data/deParties.ts`,
 * `src/lib/countries/br/data/brParties.ts`, `src/lib/countries/ie/data/ieParties.ts`,
 * `src/lib/countries/cn/data/cnParties.ts`).
 */
export const SLUG_TO_NAME: Record<string, string> = {
  // US
  us_democrat: "Democratic Party",
  us_republican: "Republican Party",
  // UK
  uk_labour: "Labour Party",
  uk_conservative: "Conservative Party",
  uk_libdem: "Liberal Democrats",
  uk_snp: "Scottish National Party",
  uk_plaid: "Plaid Cymru",
  uk_green: "Green Party",
  uk_dup: "Democratic Unionist Party",
  uk_sf: "Sinn Féin",
  uk_sdlp: "Social Democratic and Labour Party",
  uk_alliance: "Alliance Party",
  uk_uup: "Ulster Unionist Party",
  uk_reform: "Reform UK",
  uk_speaker: "Speaker",
  uk_independent: "Independent",
  // JP
  jp_ldp: "Liberal Democratic Party",
  jp_cdp: "Constitutional Democratic Party",
  jp_komeito: "Komeito",
  jp_jcp: "Japanese Communist Party",
  jp_ishin: "Nippon Ishin no Kai",
  jp_dpfp: "Democratic Party for the People",
  // JP 1991-only defaults
  jp_jsp: "Japan Socialist Party",
  jp_dsp: "Democratic Socialist Party",
  // JP minor parties — resolve to "independent" if not in DB
  jp_sdp: "Social Democratic Party",
  jp_reiwa: "Reiwa Shinsengumi",
  jp_nhk: "NHK Party",
  jp_independent: "Independent",
  // CN
  cn_ccp: "Chinese Communist Party",
  cn_cdl: "China Democratic League",
  cn_cndca: "China National Democratic Construction Association",
  cn_independent: "Independent",
  // NG
  ng_apc: "All Progressives Congress",
  ng_pdp: "Peoples Democratic Party",
  ng_lp: "Labour Party",
  ng_nnpp: "New Nigeria Peoples Party",
  ng_apga: "All Progressives Grand Alliance",
  ng_sdp: "Social Democratic Party",
  ng_nrc: "National Republican Convention",
  // NG 1953 late-colonial triad
  ng_ncnc: "National Council of Nigeria and the Cameroons",
  ng_ag: "Action Group",
  ng_npc: "Northern People's Congress",
  ng_independent: "Independent",
  // DE
  de_spd: "Sozialdemokratische Partei Deutschlands",
  de_cdu: "Christlich Demokratische Union",
  de_csu: "Christlich-Soziale Union in Bayern",
  de_greens: "Bündnis 90/Die Grünen",
  de_fdp: "Freie Demokratische Partei",
  de_linke: "Die Linke",
  de_afd: "Alternative für Deutschland",
  // DE 1991-only default
  de_pds: "Partei des Demokratischen Sozialismus",
  de_independent: "Independent",
  // BR — modern roster (2019-default)
  br_pt: "Partido dos Trabalhadores",
  br_pl: "Partido Liberal",
  br_mdb: "MDB",
  br_uniao: "União Brasil",
  br_psd: "PSD",
  br_independent: "Independent",
  // BR 1991-only defaults
  br_pmdb: "Partido do Movimento Democrático Brasileiro",
  br_pfl: "Partido da Frente Liberal",
  br_pdt: "Partido Democrático Trabalhista",
  br_pds: "Partido Democrático Social",
  br_ptb: "Partido Trabalhista Brasileiro",
  br_prn: "Partido da Reconstrução Nacional",
  br_psb: "Partido Socialista Brasileiro",
  br_pcdob: "Partido Comunista do Brasil",
  // br_other folds to independent
  br_other: "Independent",
  // IE — modern roster (2019-default)
  ie_ff: "Fianna Fáil",
  ie_fg: "Fine Gael",
  ie_sf: "Sinn Féin",
  ie_labour: "Labour",
  ie_green: "Green Party",
  ie_sd: "Social Democrats",
  ie_ii: "Independent Ireland",
  ie_pbps: "People Before Profit-Solidarity",
  ie_aontu: "Aontú",
  ie_independent: "Independent",
  ie_ind: "Independent",
  // IE 1991-only defaults
  ie_wp: "Workers' Party",
  ie_pd: "Progressive Democrats",
  // ── 1953/1979 Cold-War one-party states (single National Front lists) ───────
  su_cpsu: "Communist Party of the Soviet Union",
  // ── 2027 French Fifth Republic parties ─────────────────────────────────────
  fr_rn: "Rassemblement national",
  fr_re: "Renaissance",
  fr_lfi: "La France insoumise",
  fr_ps: "Parti socialiste",
  fr_lr: "Les Républicains",
  fr_eelv: "Les Écologistes",
  fr_pcf: "Parti communiste français",
  // ── 2027 Russian Federation State Duma parties ────────────────────────────
  ru_er: "United Russia",
  ru_kprf: "Communist Party of the Russian Federation",
  ru_ldpr: "Liberal Democratic Party of Russia",
  ru_srzp: "A Just Russia - For Truth",
  ru_np: "New People",
  // ── 2027 independent Ukraine parties ──────────────────────────────────────
  ukr_sn: "Servant of the People",
  ukr_es: "European Solidarity",
  ukr_bat: "Batkivshchyna",
  ukr_holos: "Holos",
  ukr_pzzh: "Platform for Life and Peace",
  // ── 2027 Polish Third Republic parties ────────────────────────────────────
  pl_pis: "Prawo i Sprawiedliwość",
  pl_ko: "Koalicja Obywatelska",
  pl_td: "Trzecia Droga",
  pl_lewica: "Nowa Lewica",
  pl_konf: "Konfederacja",
  // ── 2027 Austrian, Spanish, Finnish and Greek parties ─────────────────────
  at_fpo: "Freiheitliche Partei Österreichs",
  at_ovp: "Österreichische Volkspartei",
  at_spo: "Sozialdemokratische Partei Österreichs",
  at_neos: "NEOS - Das Neue Österreich",
  at_grune: "Die Grünen",
  es_pp: "Partido Popular",
  es_psoe: "Partido Socialista Obrero Español",
  es_vox: "Vox",
  es_sumar: "Sumar",
  es_erc: "Esquerra Republicana de Catalunya",
  es_junts: "Junts per Catalunya",
  fi_kok: "Kansallinen Kokoomus",
  fi_ps: "Perussuomalaiset",
  fi_sdp: "Suomen Sosialidemokraattinen Puolue",
  fi_kesk: "Suomen Keskusta",
  fi_vihr: "Vihreä liitto",
  fi_vas: "Vasemmistoliitto",
  gr_nd: "Nea Dimokratia",
  gr_syriza: "SYRIZA - Progressive Alliance",
  gr_pasok: "PASOK - Kinima Allagis",
  gr_kke: "Kommounistiko Komma Elladas",
  gr_el: "Elliniki Lysi",
  // ── 2027 Hungarian, Romanian and Bulgarian parties ────────────────────────
  hu_tisza: "Tisztelet és Szabadság Párt",
  hu_fidesz: "Fidesz - Magyar Polgári Szövetség and KDNP",
  hu_mh: "Mi Hazánk Mozgalom",
  ro_psd: "Partidul Social Democrat",
  ro_aur: "Alianța pentru Unirea Românilor",
  ro_pnl: "Partidul Național Liberal",
  ro_usr: "Uniunea Salvați România",
  ro_sos: "S.O.S. România",
  ro_pot: "Partidul Oamenilor Tineri",
  ro_udmr: "Uniunea Democrată Maghiară din România",
  bg_pb: "Progressive Bulgaria",
  bg_gerb: "GERB–SDS",
  bg_ppdb: "We Continue the Change–Democratic Bulgaria",
  bg_dps: "Movement for Rights and Freedoms",
  bg_v: "Revival",
  // ── 2027 Turkish Republic parties ─────────────────────────────────────────
  tr_akp: "Adalet ve Kalkınma Partisi",
  tr_chp: "Cumhuriyet Halk Partisi",
  tr_mhp: "Milliyetçi Hareket Partisi",
  tr_iyi: "İYİ Parti",
  tr_dem: "Halkların Eşitlik ve Demokrasi Partisi",
  tr_yrp: "Yeniden Refah Partisi",
  // ── 2027 Italian Republic parties ─────────────────────────────────────────
  it_fdi: "Fratelli d'Italia",
  it_pd: "Partito Democratico",
  it_m5s: "Movimento 5 Stelle",
  it_lega: "Lega",
  it_fi: "Forza Italia",
  it_avs: "Alleanza Verdi e Sinistra",
  // ── 2027 Kingdom of Sweden parties ────────────────────────────────────────
  se_sap: "Sveriges socialdemokratiska arbetareparti",
  se_m: "Moderata samlingspartiet",
  se_sd: "Sverigedemokraterna",
  se_c: "Centerpartiet",
  se_v: "Vänsterpartiet",
  se_kd: "Kristdemokraterna",
  se_mp: "Miljöpartiet de gröna",
  se_l: "Liberalerna",
  // ── 2027 Republic of India parties ────────────────────────────────────────
  in_bjp: "Bharatiya Janata Party",
  in_inc: "Indian National Congress",
  in_sp: "Samajwadi Party",
  in_aitc: "All India Trinamool Congress",
  in_dmk: "Dravida Munnetra Kazhagam",
  in_tdp: "Telugu Desam Party",
  in_jdu: "Janata Dal (United)",
  in_aap: "Aam Aadmi Party",
  in_cpim: "Communist Party of India (Marxist)",
  in_other: "Other Parties & Independents",
  // ── 2027 Commonwealth of Australia parties ────────────────────────────────
  au_alp: "Australian Labor Party",
  au_lnp: "Liberal-National Coalition",
  au_grn: "Australian Greens",
  au_phon: "Pauline Hanson's One Nation",
  au_kap: "Katter's Australian Party",
  au_ca: "Centre Alliance",
  au_jln: "Jacqui Lambie Network",
  au_ind: "Crossbench & Independents",
  // ── 2027 Republic of Korea parties ────────────────────────────────────────
  kr_dpk: "Democratic Party of Korea",
  kr_ppp: "People Power Party",
  kr_rkp: "Rebuilding Korea Party",
  kr_nrp: "New Reform Party",
  kr_pp: "Progressive Party",
  kr_bip: "Basic Income Party",
  kr_sdp: "Social Democratic Party",
  kr_oth: "Other Parties & Independents",
  // ── 2027 Taiwan parties ───────────────────────────────────────────────────
  tw_dpp: "Democratic Progressive Party",
  tw_kmt: "Kuomintang",
  tw_tpp: "Taiwan People's Party",
  tw_npp: "New Power Party",
  tw_tsp: "Taiwan Statebuilding Party",
  tw_pfp: "People First Party",
  tw_ind: "Independents",
  // ── 2027 Saudi Arabia blocs ───────────────────────────────────────────────
  sa_royal: "Royal Council Bloc",
  sa_tech: "Vision Technocrat Faction",
  sa_cons: "Conservative Consultative Bloc",
  sa_eif: "Eastern Industrial Forum",
  sa_hmc: "Hejaz Mercantile Council",
  sa_nde: "National Defense Establishment",
  // ── 2027 Iran factions ────────────────────────────────────────────────────
  ir_prin: "Principlist Coalition",
  ir_ref: "Reformist Front",
  ir_mod: "Moderate & Development Bloc",
  ir_ind: "Independents & Minorities",
  ir_stb: "Stability Front",
  ir_ecp: "Executives of Construction",
  ir_icp: "Islamic Coalition Party",
  ir_ujb: "Unity & Justice Bloc",
  // ── 2027 Mexico parties ───────────────────────────────────────────────────
  mx_morena: "Morena",
  mx_pan: "PAN",
  mx_pri: "PRI",
  mx_mc: "Movimiento Ciudadano",
  mx_pvem: "PVEM",
  mx_pt: "PT",
  mx_prd: "PRD Legacy Coalition",
  mx_fxm: "Fuerza por Mexico",
  // ── 2027 South Africa parties ─────────────────────────────────────────────
  za_anc: "African National Congress",
  za_da: "Democratic Alliance",
  za_mk: "MK Party",
  za_eff: "Economic Freedom Fighters",
  za_ifp: "Inkatha Freedom Party",
  za_pa: "Patriotic Alliance",
  // Argentina 2027 parties
  ar_lla: "La Libertad Avanza",
  ar_uxp: "Union por la Patria",
  ar_pro: "Propuesta Republicana",
  ar_ucr: "Union Civica Radical",
  za_ffp: "Freedom Front Plus",
  za_asa: "ActionSA",
  za_udm: "United Democratic Movement",
  dd_sed: "Sozialistische Einheitspartei Deutschlands",
  dd_cdu: "Christlich-Demokratische Union (Ost)",
  dd_ldpd: "Liberal-Demokratische Partei Deutschlands",
  dd_ndpd: "National-Demokratische Partei Deutschlands",
  dd_dbd: "Demokratische Bauernpartei Deutschlands",
  hu_mszmp: "Magyar Szocialista Munkáspárt", // 1979 (Kádár)
  hu_mdp: "Magyar Dolgozók Pártja", // 1953 (Rákosi) — MSZMP didn't exist until 1956
  pl_pzpr: "Polska Zjednoczona Partia Robotnicza",
  ro_pcr: "Partidul Comunist Român", // 1979 (Ceaușescu)
  ro_pmr: "Partidul Muncitoresc Român", // 1953 (Gheorghiu-Dej) — renamed to PCR in 1965
  yu_skj: "Savez komunista Jugoslavije",
  bg_bkp: "Bulgarian Communist Party",
  by_cpb: "Communist Party of Byelorussia",
  cs_ksc: "Komunistická strana Československa",
  bal_cpsu: "Communist Party (Baltic Republics)",
  // CA
  ...CA_PARTY_SLUG_TO_NAME,
};

/**
 * Slugs that always resolve to "independent" regardless of country roster.
 * Includes both the canonical `_independent` per country and the
 * country-specific "other/none" buckets used by historical seat arrays
 * (e.g. `br_other` for sub-3%-share parties not seeded individually,
 * `ie_ind` for the historical "Independent" Dáil bucket).
 */
export const INDEPENDENT_SLUGS = new Set<string>([
  "independent",
  "uk_independent",
  "jp_independent",
  "de_independent",
  "cn_independent",
  "br_independent",
  "br_other",
  "ie_independent",
  "ie_ind",
  // UK speaker is convention: by tradition the Speaker stands as independent.
  "uk_speaker",
  // UK SDLP and Alliance are intentional fold-to-independent (historical
  // 1991-1992 NI seat-holders that we don't seed as default parties — see
  // comment in `historicalSeats.ts` UK_COMMONS_1987 / UK_REGIONAL_COUNCIL_1992).
  "uk_sdlp",
  "uk_alliance",
  // JP minor parties that aren't seeded as defaults — they fold to
  // independent (SDP fragment, Reiwa Shinsengumi, NHK Party).
  "jp_sdp",
  "jp_reiwa",
  "jp_nhk",
  // BR 1991: br_pl in 1991 refers to the original Partido Liberal
  // (1985-2006), a small free-market party that merged into PR and only
  // became today's PL after a 2019 rebrand. The two share a name but not
  // an ideology, so 1991 PL seats fold to independent rather than
  // miscategorising as the modern PL roster (which is 2019-only).
  "br_pl",
]);

// Minimal policy positions for seeded NPPs
function generateDefaultPolicies(party: string): { economic: number; social: number } {
  // US parties
  if (party === "democrat") return { economic: -2, social: -2 };
  if (party === "republican") return { economic: 2, social: 2 };
  if (party === "independent") return { economic: 0, social: 0 };

  // UK parties
  if (party === "uk_labour") return { economic: -2, social: -2 };
  if (party === "uk_conservative") return { economic: 2, social: 1 };
  if (party === "uk_libdem") return { economic: 0, social: -1 };
  if (party === "uk_snp") return { economic: -1, social: -2 };
  if (party === "uk_plaid") return { economic: -1, social: -1 };
  if (party === "uk_green") return { economic: -2, social: -3 };
  if (party === "uk_dup") return { economic: 1, social: 3 };
  if (party === "uk_sf") return { economic: -2, social: -1 };
  if (party === "uk_sdlp") return { economic: -1, social: -1 };
  if (party === "uk_alliance") return { economic: 0, social: -1 };
  if (party === "uk_speaker") return { economic: 0, social: 0 };
  if (party === "uk_independent") return { economic: 0, social: 0 };

  // JP parties
  if (party === "jp_ldp") return { economic: 2, social: 2 };
  if (party === "jp_cdp") return { economic: -2, social: -2 };
  if (party === "jp_komeito") return { economic: 0, social: 0 };
  if (party === "jp_jcp") return { economic: -4, social: -3 };
  if (party === "jp_ishin") return { economic: 3, social: 1 };
  if (party === "jp_dpfp") return { economic: 0, social: -1 };
  if (party === "jp_sdp") return { economic: -3, social: -3 };
  if (party === "jp_reiwa") return { economic: -4, social: -2 };
  if (party === "jp_nhk") return { economic: 1, social: 0 };
  if (party === "jp_independent") return { economic: 0, social: 0 };
  // JP 1991-only defaults
  if (party === "jp_jsp") return { economic: -3, social: -2 };
  if (party === "jp_dsp") return { economic: -1, social: -1 };

  // DE parties
  if (party === "de_spd") return { economic: -2, social: -2 };
  if (party === "de_cdu") return { economic: 2, social: 1 };
  if (party === "de_csu") return { economic: 2, social: 2 };
  if (party === "de_greens") return { economic: -2, social: -3 };
  if (party === "de_fdp") return { economic: 2, social: -1 };
  if (party === "de_linke") return { economic: -4, social: -2 };
  if (party === "de_afd") return { economic: 1, social: 4 };
  if (party === "de_independent") return { economic: 0, social: 0 };
  // DE 1991-only default
  if (party === "de_pds") return { economic: -4, social: -2 };

  // CN parties
  if (party === "cn_ccp") return { economic: 0, social: 3 };
  if (party === "cn_cdl") return { economic: -1, social: 0 };
  if (party === "cn_cndca") return { economic: 1, social: 0 };
  if (party === "cn_independent") return { economic: 0, social: 0 };

  // FR parties — 2027 roster
  if (party === "fr_rn") return { economic: 1, social: 4 };
  if (party === "fr_re") return { economic: 2, social: -1 };
  if (party === "fr_lfi") return { economic: -4, social: -3 };
  if (party === "fr_ps") return { economic: -2, social: -1 };
  if (party === "fr_lr") return { economic: 3, social: 2 };
  if (party === "fr_eelv") return { economic: -2, social: -4 };
  if (party === "fr_pcf") return { economic: -4, social: -1 };

  // BR parties — modern roster
  if (party === "br_pt") return { economic: -3, social: -2 };
  if (party === "br_pl") return { economic: 2, social: 3 };
  if (party === "br_mdb") return { economic: 0, social: 0 };
  if (party === "br_uniao") return { economic: 1, social: 1 };
  if (party === "br_psd") return { economic: 1, social: 0 };
  // BR 1991-only defaults — positions match 1989-91 Brazilian political map
  if (party === "br_pmdb") return { economic: 0, social: 0 }; // catch-all centrist
  if (party === "br_pfl") return { economic: 2, social: 2 }; // post-Sarney conservatives
  if (party === "br_pdt") return { economic: -2, social: -1 }; // Brizola's labourists
  if (party === "br_pds") return { economic: 2, social: 3 }; // ARENA successor, right
  if (party === "br_ptb") return { economic: 1, social: 1 }; // Vargas-tradition trabalhismo
  if (party === "br_prn") return { economic: 1, social: 1 }; // Collor's party
  if (party === "br_psb") return { economic: -2, social: -2 }; // democratic socialists
  if (party === "br_pcdob") return { economic: -4, social: -2 }; // Communist Party of Brazil
  if (party === "br_other") return { economic: 0, social: 0 };
  if (party === "br_independent") return { economic: 0, social: 0 };

  // IE parties — modern roster
  if (party === "ie_ff") return { economic: 0, social: 0 };
  if (party === "ie_fg") return { economic: 2, social: -2 };
  if (party === "ie_sf") return { economic: -3, social: -3 };
  if (party === "ie_labour") return { economic: -2, social: -2 };
  if (party === "ie_green") return { economic: -1, social: -3 };
  if (party === "ie_independent") return { economic: 0, social: 0 };
  if (party === "ie_ind") return { economic: 0, social: 0 };
  // IE 1991-only defaults
  if (party === "ie_wp") return { economic: -4, social: -2 }; // Workers' Party (post-Sinn Féin split)
  if (party === "ie_pd") return { economic: 3, social: -1 }; // Progressive Democrats — free-market liberal

  // NG parties — modern + 1991 + 1953
  if (party === "ng_apc") return { economic: 2, social: 3 };
  if (party === "ng_pdp") return { economic: 0, social: -1 };
  if (party === "ng_lp") return { economic: -3, social: -2 };
  if (party === "ng_nnpp") return { economic: -1, social: -1 };
  if (party === "ng_apga") return { economic: 1, social: 1 };
  if (party === "ng_sdp") return { economic: -1, social: -1 };
  if (party === "ng_nrc") return { economic: 2, social: 2 };
  if (party === "ng_ncnc") return { economic: -1, social: -1 };
  if (party === "ng_ag") return { economic: 1, social: 0 };
  if (party === "ng_npc") return { economic: 1, social: 3 };
  if (party === "ng_independent") return { economic: 0, social: 0 };

  return { economic: 0, social: 0 };
}

// Default personality for historical NPPs
export function generateDefaultPersonality() {
  return {
    loyalty: 50 + Math.random() * 30 - 15, // 35-65
    ambition: 50 + Math.random() * 40 - 20, // 30-70
    stubbornness: 40 + Math.random() * 30 - 15, // 25-55
  };
}

/** Offices held for the whole country, whose seat row carries a country code. */
const NATIONAL_SEAT_OFFICES: ReadonlySet<HistoricalSeat["officeType"]> = new Set([
  "president",
  "vicePresident",
  "primeMinister",
  "premier",
  "chairmanOfPresidium",
  "king",
  "governorGeneral",
  "supremeLeader",
  "uachtaran",
]);

interface SeedResult {
  nppsCreated: number;
  officialsCreated: number;
  /**
   * Seats dropped because their chamber was already seated and
   * `skipAlreadySeatedChambers` was set. Zero on every append-mode call.
   */
  seatsSkipped?: number;
}

export interface SeedFromSeatsOptions {
  /**
   * Make this call IDEMPOTENT: drop any seat whose (countryId, officeType)
   * chamber already holds a seated NPP official, instead of appending a second
   * parallel roster on top of it.
   *
   * `seedFromSeats` otherwise has NO existing-seat dedup — it dedups only on
   * generated NPP *name*, which merely avoids name collisions and never skips a
   * seat. So a second pass over the same authored roster creates a full extra
   * chamber. Reproduced live: a reset that died partway (missing env vars, after
   * rosters had already seeded) was re-run by the operator, and every
   * already-seeded country's officials and NPPs exactly doubled, with no error
   * and no warning — FR 80→160, IT 80→160, UK 72→144, SE 40→80, TR 16→32,
   * ES 8→16, AT 20→40, FI 24→48, GR 18→36. All nine funnel through
   * `seedEconTierRostersForCountry` (UK gets its own scoped call from
   * `bootstrapGameWorld`, so it is not an exception).
   *
   * OPT-IN, deliberately. `backfillMissingSeats` computes its own per-region
   * shortfall (`target − Σ seatsHeld`) and then passes ONLY the missing seats,
   * so it REQUIRES append semantics — turning this on globally would make it
   * skip exactly the gap it just measured and silently stop backfilling. The
   * destructive admin re-seeds (`seedUK`/`seedDE`/`seedJP`/`seedNG`) delete
   * their officials first, so they are already idempotent and do not need it.
   *
   * Chamber identity, not generated name, is the key: NPP names are random, so
   * they can never identify a re-run.
   *
   * Covers BOTH seed modes, keyed on whatever that mode actually leaves behind:
   * seated `electedOfficials` in `"winners"`, and the `seededForOfficeType`
   * marker on the candidate NPPs in `"priors"` (which seats no officials by
   * design, so the officials key would be inert there). The `"priors"` path is
   * load-bearing: enabling the pre-iteration founding phase by default for
   * 1953 makes it the primary reset path.
   *
   * GRAIN CAVEAT — whole-chamber, which assumes a chamber lands all-or-nothing.
   * `seedFromSeats` does issue a single bulk `insertMany` per collection per
   * call, and the realistic failure (the process dying between phases, as it did
   * live) is all-or-nothing. But `insertMany` is NOT atomic across documents:
   * an ordered batch that errors at document k leaves 0..k−1 inserted. In that
   * narrow case this guard sees the chamber as seeded and leaves it SHORT rather
   * than doubling it — a strictly better failure than the one being fixed, but
   * not a no-op. Converging from a partial land needs per-seat grain: a
   * deterministic keyed upsert instead of an append. See the PR body.
   */
  skipAlreadySeatedChambers?: boolean;

  /**
   * Reset preset id (e.g. "2027-default"). When it names a rostered preset,
   * authored seats take their fixed fictional identity (name, birth year)
   * instead of a generated one. Absent or unrostered presets, backfills and
   * admin spawns keep generated names.
   */
  presetId?: string;

  /** Region topology mode. In "rp" mode unknown foreign or RP IDs never fall back to "US". */
  regionMode?: RegionMode;

  /** Optional per-seat country ownership overrides for unambiguous group seeding. */
  seatCountryOverrides?: ReadonlyMap<HistoricalSeat, CountryId>;
}

/**
 * Creates office type based on seat data
 */
export function buildOfficeType(seat: HistoricalSeat): OfficeType | null {
  switch (seat.officeType) {
    case "house":
      return { type: "house", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "senate":
      return {
        type: "senate",
        state: seat.state,
        ...(seat.senateClass && { senateClass: seat.senateClass }),
        ...(seat.seatsHeld != null && { seatsHeld: seat.seatsHeld }),
      };
    case "president":
      return { type: "president" };
    case "primeMinister":
      return { type: "primeMinister" };
    case "premier":
      return { type: "premier" };
    case "governorGeneral":
      return { type: "governorGeneral" };
    case "king":
      return { type: "king" };
    case "vicePresident":
      // National executive — no sub-national state (seat.state carries the country code).
      return { type: "vicePresident" };
    case "governor":
      return { type: "governor", state: seat.state };
    case "commons":
      return { type: "commons", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "stateSenate":
      return { type: "stateSenate", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "regionalCouncil":
      return { type: "regionalCouncil", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "shugiin":
      return { type: "shugiin", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "sangiin":
      return {
        type: "sangiin",
        state: seat.state,
        seatsHeld: seat.seatsHeld ?? 1,
        chamberClass: seat.chamberClass,
      } as OfficeType;
    case "npcDelegate":
      return { type: "npcDelegate", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "peoplesCongress":
      // CN Provincial People's Congress — sub-national multi-seat chamber.
      // seatsHeld set by the splitter so 7 CCP NPPs hold ~1/7 of the
      // CCP allocation per province.
      return { type: "peoplesCongress", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "republicSupremeSoviet":
      // RU republic Supreme Soviets — the one-party sub-national analog of the
      // CN People's Congress (multi-seat per republic, seatsHeld-backed)..
      return { type: "republicSupremeSoviet", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "bundestag":
      // DE Bundestag is a multi-seat Land-proportional chamber; seatsHeld lives on
      // ElectedOfficial, but OfficeType only types {type,state}. Use escape hatch.
      return { type: "bundestag", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "landtag":
      return { type: "landtag", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "ministerPresident":
      return { type: "ministerPresident", state: seat.state };
    case "dail":
      // IE Dáil constituencies — multi-seat STV chamber. seatsHeld varies per region.
      return { type: "dail", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "seanad":
      // IE Seanad regions — multi-seat upper chamber. seatsHeld varies per region.
      return { type: "seanad", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "uachtaran":
      // IE Uachtarán — single-seat national; no state.
      return { type: "uachtaran" };
    case "localCouncil":
      // IE Local Councils — multi-seat per region. seatsHeld varies per region.
      return { type: "localCouncil", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "chamber":
      // BR Chamber of Deputies — multi-seat proportional chamber. seatsHeld varies per region.
      return { type: "chamber", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "volkskammerDeputy":
      // DD Volkskammer — single-list National Front chamber (multi-seat per
      // region, seatsHeld-backed), the GDR analog of the RU Supreme Soviet.
      return { type: "volkskammerDeputy", state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    case "deputy":
    case "senator":
    case "member":
    case "procurador":
    case "caCommons":
    case "dumaDeputy":
    case "federationCouncilMember":
    case "radaDeputy":
    case "sejmDeputy":
    case "assemblyDelegate":
    case "assemblyDeputy":
    case "arDeputy":
    case "arSenate":
    case "mxSenate":
    case "auSenate":
    case "lokSabhaMp":
    case "rajyaSabhaMp":
    case "mp":
    case "nationalAssemblyMp":
    case "legislativeYuanMp":
    case "majlisAlShuraMember":
    case "majlisMp":
      // Beta-parliament office-type keys (FR/IT/ES/SE/TR + ES 1953 Cortes).
      // Multi-seat regional PR; seatsHeld varies per region.
      return { type: seat.officeType, state: seat.state, seatsHeld: seat.seatsHeld ?? 1 };
    default:
      return null;
  }
}

/**
 * Resolve a party slug to its sequentialId string.
 * Falls back to "independent" if party not found.
 */
async function resolvePartyId(
  db: Db,
  partySlug: string,
  countryId: CountryId,
  partyCache: Map<string, PoliticalParty>
): Promise<string> {
  if (INDEPENDENT_SLUGS.has(partySlug)) {
    return "independent";
  }

  // Check cache first
  const cacheKey = `${countryId}:${partySlug}`;
  const cached = partyCache.get(cacheKey);
  if (cached) {
    return String(cached.sequentialId);
  }

  // Try to find by name
  const partyName = SLUG_TO_NAME[partySlug];
  if (partyName) {
    const party = await politicalPartiesCollection(db).findOne({ name: partyName, countryId });
    if (party) {
      partyCache.set(cacheKey, party);
      return String(party.sequentialId);
    }
  }

  // Fallback: substring-match the incoming string against a party NAME. Handles
  // two caller conventions: full names passed straight through (notably
  // backfillMissingSeats) and bare slugs that aren't SLUG_TO_NAME keys (e.g.
  // "republican" → "Republican Party"). Regex metacharacters MUST be escaped —
  // otherwise a name containing them (e.g. "Communist Party (Baltic Republics)",
  // "Christlich-Demokratische Union (Ost)") builds a regex whose parens act as a
  // capture group and never match the literally-parenthesised stored name,
  // silently defaulting the whole delegation to "independent". Not anchored:
  // substring matching is load-bearing for the bare-slug callers above.
  const fallbackParty = await politicalPartiesCollection(db).findOne({
    name: { $regex: new RegExp(escapeRegex(partySlug), "i") },
    countryId,
  });
  if (fallbackParty) {
    partyCache.set(cacheKey, fallbackParty);
    return String(fallbackParty.sequentialId);
  }

  console.warn(
    `[seedHistorical] Could not resolve party "${partySlug}" for ${countryId}, defaulting to independent`
  );
  return "independent";
}

/**
 * Seed historical NPPs and elected officials from a list of seats
 */
/**
 * `"winners"` (default) seats each historical seat's NPP as a sitting
 * `electedOfficial` (the pre-2026 behavior). `"priors"` creates the candidate
 * NPPs but leaves every chamber VACANT (no `electedOfficials`) so a live
 * pre-iteration founding election decides the actual seated composition; the
 * historical seat distribution informs the candidate field + the per-region
 * party-strength prior (see `deriveStatePartyOrgPriorsFromSeats`) rather than
 * the seated winners.
 */
export type SeedMode = "winners" | "priors";

export async function seedFromSeats(
  db: Db,
  seats: HistoricalSeat[],
  seedMode: SeedMode = "winners",
  options: SeedFromSeatsOptions = {}
): Promise<SeedResult> {
  if (seats.length === 0) {
    return { nppsCreated: 0, officialsCreated: 0, seatsSkipped: 0 };
  }
  const seatWinners = seedMode !== "priors";

  const now = new Date();

  // Build state → countryId lookup
  const allStates = await statesCollection(db)
    .find({})
    .project<{ _id: string; countryId: CountryId }>({ _id: 1, countryId: 1 })
    .toArray();
  const stateCountryMap = new Map(allStates.map((s) => [s._id, s.countryId]));

  // Idempotency guard (opt-in — see SeedFromSeatsOptions). A chamber already
  // seeded by a previous pass must be skipped, or this call appends a second
  // parallel roster instead of converging — how a retried reset silently doubled
  // nine countries' legislatures.
  //
  // The key is MODE-DEPENDENT, because the two modes leave different evidence:
  //
  //   "winners" — seats `electedOfficials`, so a seated NPP official for
  //     (countryId, officeType) IS the chamber's seededness.
  //
  //   "priors"  — creates candidate NPPs and deliberately seats NO officials
  //     (the founding election decides winners), so the officials key finds
  //     nothing and the guard would be inert. The NPP carries no other chamber
  //     identity either: `currentOffice` is null by construction, `homeState` is
  //     shared across a country's chambers, and the generated `name` is random.
  //     Hence `seededForOfficeType`, stamped at creation purely so this pass has
  //     a stable key to read back.
  const seededChambers = new Set<string>();
  if (options.skipAlreadySeatedChambers) {
    if (seatWinners) {
      const seated = await electedOfficialsCollection(db)
        .aggregate<{ _id: { countryId?: string; officeType?: string } }>([
          { $match: { isNPP: true } },
          { $group: { _id: { countryId: "$countryId", officeType: "$officeType" } } },
        ])
        .toArray();
      for (const row of seated) {
        seededChambers.add(`${row._id?.countryId ?? "US"}:${row._id?.officeType ?? ""}`);
      }
    } else {
      // Live candidates only: `retiredAt: null` matches the existing-name query
      // above, so a retired prior-world roster never blocks a fresh founding seed.
      const seededCandidates = await nppsCollection(db)
        .aggregate<{ _id: { countryId?: string; officeType?: string } }>([
          { $match: { retiredAt: null, seededForOfficeType: { $ne: null } } },
          { $group: { _id: { countryId: "$countryId", officeType: "$seededForOfficeType" } } },
        ])
        .toArray();
      for (const row of seededCandidates) {
        if (!row._id?.officeType) continue;
        seededChambers.add(`${row._id?.countryId ?? "US"}:${row._id.officeType}`);
      }
    }
  }
  let seatsSkipped = 0;

  // Cache for party lookups
  const partyCache = new Map<string, PoliticalParty>();

  // Get existing names to avoid duplicates
  const existingNPPs = await nppsCollection(db)
    .find({ retiredAt: null })
    .project({ name: 1 })
    .toArray();
  const existingNames = new Set(existingNPPs.map((n) => n.name));

  const nppsToInsert: NPP[] = [];
  const officialsToInsert: ElectedOfficial[] = [];

  // Determine country from state. National offices pass the country code as `state`.
  // In RP mode or for RP macro-region IDs, never fall back unknown IDs to "US".
  const countryForSeat = (seat: HistoricalSeat): CountryId | null => {
    const override = options.seatCountryOverrides?.get(seat);
    if (override) return override;
    // A national office names its country, and some country codes are also US
    // state codes (AR, IN, CA), so the office decides before the region table.
    if (NATIONAL_SEAT_OFFICES.has(seat.officeType) && seat.state in COUNTRY_CONFIGS) {
      return seat.state as CountryId;
    }
    const fromState = stateCountryMap.get(seat.state);
    if (fromState) return fromState;
    if (isRpRegionId(seat.state)) {
      const prefix = seat.state.slice(0, seat.state.indexOf("_"));
      return prefix in COUNTRY_CONFIGS ? (prefix as CountryId) : null;
    }
    if (seat.state in COUNTRY_CONFIGS) {
      return seat.state as CountryId;
    }
    if (options.regionMode === "rp") {
      return null;
    }
    return "US";
  };

  // Already-seeded chamber or unresolvable foreign/RP seat → skip before consuming ids.
  const isAlreadySeated = (seat: HistoricalSeat): boolean => {
    const cid = countryForSeat(seat);
    if (!cid) return true;
    return seededChambers.has(`${cid}:${seat.officeType}`);
  };

  // One reservation instead of one round trip per seat. This predicate is the
  // SAME one the loop skips on below — deliberately a single function, because
  // a pre-count that drifts from the loop's skip would either strand ids or
  // run the pool dry mid-loop.
  //
  // Exact, not an upper bound: the only other `continue` in the loop sits after
  // the NPP has already been pushed (it skips seating an official, not creating
  // the NPP), so every id reserved here is consumed. And a pass where every
  // chamber is already seeded reserves nothing at all, which is what keeps a
  // no-op re-run a true no-op.
  const idPool = await reserveSequentialIds(
    db,
    "npp",
    seats.filter((seat) => !isAlreadySeated(seat)).length
  );
  let idCursor = 0;

  // Roster ordinals: the nth seat with the same (country, office, state,
  // party) tuple takes the nth authored roster entry for that tuple, in the
  // same iteration order the roster keys were compiled from. Skipped
  // (already-seated) chambers consume no ordinal, matching the id reservation
  // above which skips them too.
  const rosterOrdinals = new Map<string, number>();
  const rosterFor = (seat: HistoricalSeat, cid: CountryId): HistoricalRosterEntry | undefined => {
    if (!options.presetId) return undefined;
    const tuple = `${cid}|${seat.officeType}|${seat.state}|${seat.party}`;
    const ordinal = rosterOrdinals.get(tuple) ?? 0;
    rosterOrdinals.set(tuple, ordinal + 1);
    return getHistoricalRosterEntry(
      options.presetId,
      cid,
      seat.officeType,
      seat.state,
      seat.party,
      ordinal
    );
  };

  for (const seat of seats) {
    const nppCountryId = countryForSeat(seat);

    // Skip before any name/sequentialId is consumed so a no-op pass stays a
    // true no-op.
    if (!nppCountryId || isAlreadySeated(seat)) {
      seatsSkipped++;
      continue;
    }

    // Rostered seats take their authored (fictional) identity; everything else
    // generates one.
    const rosterEntry = rosterFor(seat, nppCountryId);
    let rosterBirthYear: number | null = null;

    // Generate unique name (country-appropriate)
    let name: string;
    if (rosterEntry) {
      name = rosterEntry.name;
      rosterBirthYear = rosterEntry.birthYear;
    } else {
      name =
        generateUniqueNPPName(Array.from(existingNames), 100, nppCountryId) ??
        `NPP ${Math.random().toString(36).substring(7)}`;
    }
    existingNames.add(name);

    // Draw from the block reserved above.
    const sequentialId = idPool[idCursor++];
    if (sequentialId === undefined) {
      // Unreachable unless the pre-count and the skip above disagree. Fail
      // loudly rather than insert an NPP with an undefined sequentialId.
      throw new Error(
        `seedFromSeats exhausted its reserved id block at seat ${idCursor} of ${idPool.length}`
      );
    }

    // Resolve party slug to sequentialId
    const partyId = await resolvePartyId(db, seat.party, nppCountryId, partyCache);

    // Positions: prefer the RESOLVED party's own economicPosition/socialPosition
    // (the single source of truth on the party doc, cached by resolvePartyId)
    // over the slug-keyed generateDefaultPolicies map. Backfilled seats — e.g.
    // the deliberately-vacant 1953 US/UK legislatures filled by
    // backfillMissingSeats — carry a party NAME ("Democratic Party"), which the
    // slug map ("democrat") never matched, so every backfilled NPP seeded at a
    // dead-centre (0,0). That nulled the authored per-era demographic appeal and
    // left Org/Registration as the sole vote driver (runaway one-party blowouts,
    // e.g. an 82% 1953 US presidential share). Fall back to the slug map only
    // when the resolved party carries no stored position.
    const resolvedParty = partyCache.get(`${nppCountryId}:${seat.party}`);
    const policies =
      resolvedParty && typeof resolvedParty.economicPosition === "number"
        ? { economic: resolvedParty.economicPosition, social: resolvedParty.socialPosition }
        : generateDefaultPolicies(seat.party);

    // Build office type. In "priors" mode the NPP is an unseated candidate
    // (chambers start vacant), so it carries no current office.
    const currentOffice = seatWinners ? buildOfficeType(seat) : null;

    // Assign demographics and avatar using the same pipeline as dynamic NPP generation.
    // Rostered seats keep their authored gender and ethnicity; the portrait is
    // always the generic demographic pick, never a specific person's photo.
    const gender = rosterEntry ? rosterEntry.gender : Math.random() < 0.5 ? "male" : "female";
    const ethnicity = rosterEntry ? rosterEntry.ethnicity : weightedRandomEthnicity(nppCountryId);
    const avatarUrl = selectPoliticianImage(nppCountryId, gender, ethnicity, name);

    // Create NPP
    const nppId = new ObjectId();
    const npp: NPP = {
      _id: nppId,
      sequentialId,
      name,
      // Authored age for rostered seats; absent otherwise (legacy and
      // generated NPPs stay exempt from V5 mortality until healed/stamped).
      ...(rosterBirthYear != null ? { birthYear: rosterBirthYear } : {}),
      countryId: nppCountryId,
      homeState: seat.state,
      gender,
      ethnicity,
      ...(avatarUrl && { avatarUrl }),
      politicalInfluence: 10,
      favorability: 50 + Math.random() * 20 - 10, // 40-60
      policies,
      party: partyId,
      currentOffice,
      // Seed provenance, stamped in BOTH modes. In "priors" mode `currentOffice`
      // is null by design, so this is the only thing on the document that
      // identifies which chamber the candidate was seeded for — the key the
      // idempotency guard needs.
      seededForOfficeType: seat.officeType,
      // A real incumbent already in a later term keeps it toward the limit.
      ...(rosterEntry?.priorExecutiveTerms
        ? { executiveTermsServed: { [nppCountryId]: rosterEntry.priorExecutiveTerms } }
        : {}),
      personality: generateDefaultPersonality(),
      generatedAt: now,
      retiredAt: null,
      influenceState: {
        totalTimesInfluenced: 0,
      },
      // Economy fields — initialized at creation (donor base 1 so NPPs earn a
      // small donor income from turn one) via the shared SSOT so every creation
      // path stays consistent.
      ...NPP_ECONOMY_DEFAULTS,
      bucketApprovals: {},
      electionCooldowns: {},
      createdAt: now,
      updatedAt: now,
    };

    nppsToInsert.push(npp);

    // "priors" mode leaves the chamber vacant — the founding election seats the
    // winners — so skip the elected-official record entirely.
    if (!seatWinners) {
      continue;
    }

    // Create corresponding elected official record
    const official: ElectedOfficial = {
      _id: new ObjectId(),
      countryId: nppCountryId,
      officeType: seat.officeType,
      state: seat.state,
      isAppointment: false,
      characterId: null,
      characterName: name,
      party: partyId,
      isNPP: true,
      nppId,
      electedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    // Add office-specific fields
    if (
      seat.officeType === "house" ||
      seat.officeType === "commons" ||
      seat.officeType === "stateSenate" ||
      seat.officeType === "regionalCouncil" ||
      seat.officeType === "shugiin" ||
      seat.officeType === "sangiin" ||
      seat.officeType === "bundestag" ||
      seat.officeType === "landtag" ||
      seat.officeType === "npcDelegate" ||
      seat.officeType === "peoplesCongress" ||
      seat.officeType === "dail" ||
      seat.officeType === "seanad" ||
      seat.officeType === "localCouncil" ||
      seat.officeType === "chamber" ||
      seat.officeType === "volkskammerDeputy" ||
      seat.officeType === "supremeSovietDeputy" ||
      seat.officeType === "nationalitiesDeputy" ||
      // RU republic Supreme Soviets — multi-seat sub-national delegation office
      // (the CN People's Congress analog). Without this the backfilled
      // delegation collapses to one official per republic and the chamber seats
      // ~1 of its authored ~5000 seats, so the elections resolve near-empty
      //. Kept in sync with backfillMissingSeats.ts SEATS_HELD_OFFICE_TYPES.
      seat.officeType === "republicSupremeSoviet" ||
      // Beta-parliament office-type keys (FR/IT/ES/SE/TR + ES 1953 Cortes).
      seat.officeType === "deputy" ||
      seat.officeType === "senator" ||
      seat.officeType === "member" ||
      seat.officeType === "procurador" ||
      // Canada's Commons blocs hold every seat a party won in a province.
      seat.officeType === "caCommons" ||
      // Russian Federation State Duma and Federation Council multi-seat blocs.
      seat.officeType === "dumaDeputy" ||
      seat.officeType === "federationCouncilMember" ||
      // Ukraine Verkhovna Rada multi-seat regional blocs (2027-default).
      seat.officeType === "radaDeputy" ||
      // Poland Sejm multi-seat regional blocs (2027-default).
      seat.officeType === "sejmDeputy" ||
      // India Lok Sabha & Rajya Sabha multi-seat regional blocs (2027-default).
      seat.officeType === "lokSabhaMp" ||
      seat.officeType === "rajyaSabhaMp" ||
      // Australia House of Representatives multi-seat regional blocs (2027-default).
      seat.officeType === "mp" ||
      // South Korea National Assembly multi-seat regional blocs (2027-default).
      seat.officeType === "nationalAssemblyMp" ||
      // Taiwan Legislative Yuan multi-seat regional blocs (2027-default).
      seat.officeType === "legislativeYuanMp" ||
      // Saudi Arabia Majlis al-Shura multi-seat regional blocs (2027-default).
      seat.officeType === "majlisAlShuraMember" ||
      // Iran Majlis multi-seat regional blocs (2027-default).
      seat.officeType === "majlisMp" ||
      // Any other authored bloc keeps its size (BR Senate, AR and MX chambers,
      // HU and BG assemblies). US Senate rows omit it and count as one seat.
      seat.seatsHeld != null
    ) {
      official.seatsHeld = seat.seatsHeld ?? 1;
    }
    if (seat.officeType === "senate" && seat.senateClass) {
      official.senateClass = seat.senateClass;
    }
    if (seat.officeType === "sangiin" && seat.chamberClass) {
      (official as unknown as { chamberClass: number }).chamberClass = seat.chamberClass;
    }

    officialsToInsert.push(official);
  }

  // Bulk insert
  if (nppsToInsert.length > 0) {
    await nppsCollection(db).insertMany(nppsToInsert);
  }
  if (officialsToInsert.length > 0) {
    await electedOfficialsCollection(db).insertMany(officialsToInsert);
  }

  return {
    nppsCreated: nppsToInsert.length,
    officialsCreated: officialsToInsert.length,
    seatsSkipped,
  };
}

/**
 * Seed historical officials using a preset
 * @param db Database instance
 * @param presetId Preset ID from RESET_PRESETS (default: "2019-default")
 * @param seedMode "winners" (default) seats historical incumbents; "priors"
 *   leaves chambers vacant for a pre-iteration founding election to fill (see
 *   {@link seedFromSeats}).
 */
export async function seedHistoricalOfficials(
  db: Db,
  presetId: string = "2019-default",
  seedMode: SeedMode = "winners",
  log: (message: string) => void = console.warn,
  regionMode: RegionMode = "full"
): Promise<SeedResult> {
  const seatCountryOverrides = new Map<HistoricalSeat, CountryId>();
  let seats: HistoricalSeat[];
  if (regionMode === "rp" && presetId === RP_PRESET_ID) {
    seats = [];
    for (const [rawCountryId, groupSeats] of Object.entries(seatGroupsFor(presetId))) {
      if (!groupSeats || groupSeats.length === 0) continue;
      const cid = rawCountryId as CountryId;
      for (const seat of remapCountrySeatsForRp(cid, groupSeats)) {
        seatCountryOverrides.set(seat, cid);
        seats.push(seat);
      }
    }
  } else {
    seats = getPresetSeats(presetId);
    if (presetId === "1953-default" || presetId === "1979-default") {
      const { countryGameStatesCollection } =
        await import("@/lib/db/repositories/countryGameStates");
      const country = await countryGameStatesCollection<{
        _id: string;
        ruColdWarRepublicRegions?: boolean;
      }>(db).findOne({ _id: "RU" }, { projection: { ruColdWarRepublicRegions: 1 } });
      if (country?.ruColdWarRepublicRegions) {
        const { buildColdWarRepublicHistoricalSeats } =
          await import("@/lib/countries/ru/data/coldWarRepublicHistoricalSeats");
        seats.push(...buildColdWarRepublicHistoricalSeats(presetId));
      }
    }
  }
  const result = await seedFromSeats(db, seats, seedMode, {
    skipAlreadySeatedChambers: true,
    presetId,
    regionMode,
    ...(seatCountryOverrides.size > 0 ? { seatCountryOverrides } : {}),
  });

  // RU governmentFormations doc links the Premier NPP just seeded from the SU
  // executive rows (D5: RU starts FORMED). Lives here — behind the
  // seedHistoricalOfficials seam every orchestrator/contract test already
  // mocks — so both the bootstrap and seed-only paths get the linkage.
  // Dynamic narrow import keeps the admin seeder graph out of this module's
  // static dependencies. In 1991 the RSFSR Congress has regions but no
  // historical executive roster, so the formation is neutral and pending.
  // "Priors" founding mode also leaves the Cold War formation pending.
  const { seedRUGovernmentFormation } = await import("@/lib/admin/seed/seedRU");
  await seedRUGovernmentFormation(db, () => {}, presetId);

  // Same for BR: when the preset seeds a presidential incumbent (1953 PTB
  // ticket), stamp governmentFormations as FORMED with presidentNppId. Early
  // country seeders may have written a pending doc before officials existed.
  const { seedBRGovernmentFormation } = await import("@/lib/admin/seed/seedBR");
  await seedBRGovernmentFormation(db, () => {}, presetId);

  // France's 2027 semi-presidential formation links the seeded President and
  // Prime Minister (the row is first written pending during the country seed).
  const { seedFRGovernmentFormation } = await import("@/lib/admin/seed/seedFR");
  await seedFRGovernmentFormation(db, () => {}, presetId);

  if (regionMode !== "rp") {
    const { seedOpeningHouseHolders } = await import("@/lib/redistricting/seedOpeningHolders");
    await seedOpeningHouseHolders(db, presetId, log);
  }

  return result;
}
