import type { CountryId } from "@/lib/constants/countries";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";

/** Party organizations at the January 2019 start, separate from 2027 rosters. */
function party(
  countryId: CountryId,
  seedOrder: number,
  name: string,
  abbreviation: string,
  color: string,
  economicPosition: number,
  socialPosition: number
): PartySeed {
  return {
    countryId,
    seedOrder,
    name,
    abbreviation,
    color,
    economicPosition,
    socialPosition,
    // Zero members is intentional: these are historical ballot organizations,
    // not fabricated player memberships. NPP affiliation is assigned later and
    // live membership is recomputed from character/NPP records. Health reporting
    // skips empty-party warnings when there are no player characters.
    memberCount: 0,
    isDefault: true,
    validForPresets: ["2019-default"],
    regimeStatus: "approved",
    treasury: 0,
    nationalTaxRate: 0,
    politicalStrength: 0,
    chairId: null,
    viceChairId: null,
    treasurerId: null,
    committeeIds: [],
    createdBy: null,
  };
}

export const PARTY_ROSTERS_2019: Partial<Record<CountryId, PartySeed[]>> = {
  // https://parlament2015.pkw.gov.pl/349_Wyniki_Sejm/0/1.html
  PL: [
    party("PL", 1, "Prawo i Sprawiedliwość", "PiS", "#1B3A6B", 1, 4),
    party("PL", 2, "Platforma Obywatelska", "PO", "#FF7A00", 1, -2),
    party("PL", 3, "Kukiz'15", "K15", "#333333", 2, 3),
    party("PL", 4, "Nowoczesna", "N", "#12A9E0", 3, -2),
    party("PL", 5, "Polskie Stronnictwo Ludowe", "PSL", "#00A651", 0, 1),
  ],
  // https://valtor.valasztas.hu/valtort/jsp/orszjkv.jsp?EA=38&W=2
  HU: [
    party("HU", 1, "Fidesz–KDNP", "FIDESZ", "#FF6600", 2, 4),
    party("HU", 2, "Jobbik Magyarországért Mozgalom", "JOBBIK", "#1B435D", 1, 4),
    party("HU", 3, "MSZP–Párbeszéd", "MSZP-P", "#C1272D", -2, -2),
    party("HU", 4, "Lehet Más a Politika", "LMP", "#76B82A", -1, -3),
    party("HU", 5, "Demokratikus Koalíció", "DK", "#2B7AC3", -1, -3),
  ],
  // https://data.ipu.org/parliament/RO/RO-LC01/election/RO-LC01-E20161211/
  RO: [
    party("RO", 1, "Partidul Social Democrat", "PSD", "#D00000", -2, 1),
    party("RO", 2, "Partidul Național Liberal", "PNL", "#FFCB00", 2, -1),
    party("RO", 3, "Uniunea Salvați România", "USR", "#0088CC", 1, -3),
    party("RO", 4, "Uniunea Democrată Maghiară din România", "UDMR", "#008751", 0, 0),
    party("RO", 5, "Alianța Liberalilor și Democraților", "ALDE", "#19A948", 2, -1),
    party("RO", 6, "Partidul Mișcarea Populară", "PMP", "#0067B1", 2, 2),
  ],
  // https://results.cik.bg/pi2017/mandati/index.html
  BG: [
    party("BG", 1, "ГЕРБ", "GERB", "#0066B3", 2, 2),
    party("BG", 2, "БСП за България", "BSP", "#C70025", -2, 0),
    party("BG", 3, "Обединени патриоти", "OP", "#254775", 1, 4),
    party("BG", 4, "Движение за права и свободи", "DPS", "#006837", 1, -1),
    party("BG", 5, "ВОЛЯ", "VOLYA", "#0074B5", 1, 1),
  ],
  // https://data.ipu.org/parliament/RU/RU-LC01/election/RU-LC01-E20160918/
  RU: [
    party("RU", 1, "Единая Россия", "ER", "#235AA6", 2, 2),
    party("RU", 2, "Коммунистическая партия Российской Федерации", "KPRF", "#CC0000", -3, 2),
    party("RU", 3, "ЛДПР", "LDPR", "#2357A4", 2, 4),
    party("RU", 4, "Справедливая Россия", "SR", "#F3C824", -1, 1),
  ],
  // ─── 2019-era Western European party rosters ───────────────────────────
  // FR: 2017 legislative aftermath (LREM majority, LR/RN/LFI/PS opposition).
  FR: [
    party("FR", 1, "La République En Marche!", "LREM", "#1E90FF", 2, -1),
    party("FR", 2, "Les Républicains", "LR", "#0066CC", 3, 2),
    party("FR", 3, "Rassemblement national", "RN", "#1A2E5A", 3, 4),
    party("FR", 4, "La France insoumise", "LFI", "#CC2443", -4, -3),
    party("FR", 5, "Parti socialiste", "PS", "#E4002B", -2, -1),
    party("FR", 6, "Europe Écologie Les Verts", "EELV", "#00A95C", -2, -4),
    party("FR", 7, "Parti communiste français", "PCF", "#C8102E", -5, -1),
    party("FR", 8, "Debout la France", "DLF", "#1F4E79", 2, 4),
  ],
  // IT: March 2018 general election (M5S and Lega surge, PD/FI rearguard).
  IT: [
    party("IT", 1, "Movimento 5 Stelle", "M5S", "#FFD800", -1, -1),
    party("IT", 2, "Lega", "LEGA", "#1B8C3A", 2, 4),
    party("IT", 3, "Partito Democratico", "PD", "#E31E33", -2, -2),
    party("IT", 4, "Forza Italia", "FI", "#0087DC", 3, 2),
    party("IT", 5, "Fratelli d'Italia", "FDI", "#1A3C7A", 2, 4),
    party("IT", 6, "Liberi e Uguali", "LEU", "#C8102E", -4, -2),
  ],
  // ES: November 2019 general election (Socialist plurality, PP/VOX/UP/Cs).
  ES: [
    party("ES", 1, "Partido Socialista Obrero Español", "PSOE", "#E30613", -2, -1),
    party("ES", 2, "Partido Popular", "PP", "#005A9B", 3, 2),
    party("ES", 3, "VOX", "VOX", "#63BE21", 3, 5),
    party("ES", 4, "Unidas Podemos", "UP", "#6B2C91", -4, -2),
    party("ES", 5, "Ciudadanos", "CS", "#EB6109", 2, -1),
    party("ES", 6, "Esquerra Republicana de Catalunya", "ERC", "#FFB232", -3, -3),
    party("ES", 7, "Junts per Catalunya", "JXCAT", "#00A7B5", 1, -1),
    party("ES", 8, "Partido Nacionalista Vasco", "PNV", "#009B48", 1, 1),
  ],
  // SE: September 2018 Riksdag (eight parties; Social Democrats largest).
  SE: [
    party("SE", 1, "Sveriges socialdemokratiska arbetareparti", "SAP", "#E8112D", -2, -1),
    party("SE", 2, "Moderata samlingspartiet", "M", "#1B49A2", 3, 1),
    party("SE", 3, "Sverigedemokraterna", "SD", "#DDDD00", 1, 4),
    party("SE", 4, "Centerpartiet", "C", "#009933", 0, 0),
    party("SE", 5, "Vänsterpartiet", "V", "#A12020", -4, -2),
    party("SE", 6, "Kristdemokraterna", "KD", "#0A6E45", 1, 3),
    party("SE", 7, "Liberalerna", "L", "#0066B3", 2, -2),
    party("SE", 8, "Miljöpartiet de gröna", "MP", "#83CF39", -2, -4),
  ],
  // TR: June 2018 general election (Erdoğan's AKP, CHP/MHP/İYİ/HDP/SP).
  TR: [
    party("TR", 1, "Adalet ve Kalkınma Partisi", "AKP", "#F28C00", 2, 4),
    party("TR", 2, "Cumhuriyet Halk Partisi", "CHP", "#E30613", -2, -1),
    party("TR", 3, "Milliyetçi Hareket Partisi", "MHP", "#B71C1C", 1, 4),
    party("TR", 4, "İYİ Parti", "İYİ", "#00AEEF", 2, 3),
    party("TR", 5, "Halkların Demokratik Partisi", "HDP", "#7B2D8E", -3, -4),
    party("TR", 6, "Saadet Partisi", "SP", "#1F7A33", 0, 4),
  ],
  // GR: July 2019 election (New Democracy majority, SYRIZA, KINAL, KKE, EL, MeRA25).
  GR: [
    party("GR", 1, "Nea Dimokratia", "ND", "#1268C3", 2, 1),
    party("GR", 2, "SYRIZA", "SYRIZA", "#E83E4D", -4, -3),
    party("GR", 3, "Kinima Allagis (PASOK)", "KINAL", "#009A44", -2, -1),
    party("GR", 4, "Kommounistiko Komma Elladas", "KKE", "#D50000", -5, -2),
    party("GR", 5, "Elliniki Lysi", "EL", "#4B5A9A", 1, 5),
    party("GR", 6, "MeRA25", "MERA25", "#F58220", -3, -3),
  ],
  // AT: September 2019 Nationalrat (ÖVP/SPÖ/FPÖ/Grüne/NEOS).
  AT: [
    party("AT", 1, "Österreichische Volkspartei", "ÖVP", "#000000", 3, 2),
    party("AT", 2, "Sozialdemokratische Partei Österreichs", "SPÖ", "#E30613", -2, -2),
    party("AT", 3, "Freiheitliche Partei Österreichs", "FPÖ", "#0057A8", 2, 4),
    party("AT", 4, "Die Grünen", "Grüne", "#3E8E2F", -2, -4),
    party("AT", 5, "NEOS - Das Neue Österreich", "NEOS", "#E5007D", 3, -3),
  ],
  // FI: April 2019 Eduskunta (SDP, PS, Kok, Kesk, VIHR, Vas, RKP, KD).
  FI: [
    party("FI", 1, "Suomen Sosialidemokraattinen Puolue", "SDP", "#E30613", -2, -1),
    party("FI", 2, "Perussuomalaiset", "PS", "#FFDE00", 1, 4),
    party("FI", 3, "Kansallinen Kokoomus", "Kok", "#1B4E9B", 3, 2),
    party("FI", 4, "Suomen Keskusta", "KESK", "#01954B", 0, 1),
    party("FI", 5, "Vihreä liitto", "VIHR", "#61BF1A", -2, -4),
    party("FI", 6, "Vasemmistoliitto", "Vas", "#7D1B4D", -4, -2),
    party("FI", 7, "Suomen ruotsalainen kansanpuolue", "RKP", "#0077B5", 2, -1),
    party("FI", 8, "Kristillisdemokraatit", "KD", "#005A9B", 1, 4),
  ],
};
