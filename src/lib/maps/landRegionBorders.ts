/**
 * Land borders where separately drawn polygons do not match. These links trace the
 * shared national boundaries in public/geo/countries-50m.json against the
 * playable region shards. The map outlines include river boundaries.
 *
 * Keys and values are region IDs, independent of who owns them. Each pair is
 * listed once. Shared polygon segments supply the remaining links.
 */
const SUPPLEMENTAL_LAND_BORDERS: Readonly<Record<string, readonly string[]>> = {
  // United States–Canada. A river boundary counts, including the border
  // rivers linking the Great Lakes. The lake-only Ohio and Pennsylvania
  // boundaries with Ontario do not count.
  AK: ["CA_BC", "CA_YT"],
  WA: ["CA_BC"],
  ID: ["CA_BC"],
  MT: ["CA_BC", "CA_AB", "CA_SK"],
  ND: ["CA_SK", "CA_MB"],
  MN: ["CA_MB", "CA_ON"],
  MI: ["CA_ON"],
  NY: ["CA_ON", "CA_QC"],
  VT: ["CA_QC"],
  NH: ["CA_QC"],
  ME: ["CA_QC", "CA_NB"],
  CA_BC: ["CA_YT", "CA_NT"],
  CA_AB: ["CA_NT"],
  CA_SK: ["CA_NT"],
  CA_NS: ["CA_NB"],

  // Ireland and Northern Ireland (UK), also used after a border transfer.
  NIR: ["DON", "MID", "KIL"],

  // The regional maps after independence. The former parent region ID stays
  // with the unsplit map only. New England retains its US state IDs.
  STH: ["NEE", "NWE"],
  NEW: ["NWE", "WMI"],
  MWA: ["WMI", "SWE"],
  CDF: ["SWE"],
  AB_FOO: ["CA_BC", "MT"],
  AB_NOR: ["CA_BC", "CA_NT", "CA_SK"],
  AB_CEN: ["CA_SK"],
  AB_SOU: ["CA_SK", "MT"],
  QC_OUT: ["CA_ON"],
  QC_MON: ["CA_ON", "NY", "VT"],
  QC_EST: ["VT", "NH", "ME"],
  QC_CAP: ["ME"],
  QC_ENQ: ["ME", "CA_NB", "CA_NL"],
  RCA_NOR: ["OR", "NV"],
  RCA_INL: ["NV", "AZ"],
  RTX_WES: ["NM", "OK"],
  RTX_DFW: ["OK"],
  RTX_EAS: ["OK", "AR", "LA"],
  RTX_HOU: ["LA"],

  // Central Europe. The Germany shard spans the former inner German border.
  BEO: ["BE", "BB"],
  BB: ["NI", "PL_DSL", "PL_POM"],
  MV: ["PL_POM"],
  SN: ["CS_BOH", "PL_DSL"],
  BW: ["FR_EST"],
  RP: ["FR_EST"],
  SL: ["FR_EST"],
  BY: ["SN", "AT_OOE", "AT_TYR", "CS_BOH"],
  AT_NOE: ["CS_BOH", "CS_MOR", "CS_SVK", "HU_TRW", "YU_SLO"],
  AT_OOE: ["CS_BOH"],
  AT_STK: ["YU_SLO"],
  IT_NE: ["AT_OOE", "AT_STK", "AT_TYR", "YU_SLO"],
  CS_BOH: ["PL_DSL"],
  CS_MOR: ["PL_DSL", "PL_SLK"],
  CS_SVK: ["PL_MAL", "PL_SLK", "HU_NOR", "HU_PES", "HU_TRW", "UKR_WES"],
  HU_ALF: ["RO_VST", "YU_VOJ", "UKR_WES"],
  HU_NOR: ["UKR_WES"],
  HU_TRS: ["YU_CRO"],
  HU_TRW: ["YU_CRO", "YU_SLO"],

  // Western Europe. The French shard models metropolitan France.
  IT_NW: ["FR_ARA", "FR_MED"],
  FR_MED: ["ES_CAT"],
  FR_SOU: ["ES_CAT", "ES_NOR", "ES_PVB"],

  // Nordic, Soviet and Chinese land boundaries. The same region IDs are
  // used in the present-day and historical shards for the Russian heartland.
  FI_LAP: ["SE_NOR", "NOR"],
  FI_OST: ["NOR"],
  FI_EAS: ["NOR", "NWR"],
  DB: ["ESB", "FEA"],
  HB: ["ESB"],
  XB: ["CAS", "KAZ", "WSB"],
  TRA: ["TR_BLA", "TR_ESA"],
  NWR: ["PL_POM", "BLR_VIT", "BAL_EST", "BAL_LTU", "BAL_LVA"],
  CBE: ["UKR_DNI", "UKR_DON"],
  CEN: ["UKR_DNI", "UKR_KYI", "BLR_HOM", "BLR_MOG", "BLR_VIT"],
  NCA: ["UKR_DON", "TRA"],
  KAZ: ["VOL", "URA", "WSB"],
  MOL: ["RO_DOB", "RO_MOL", "UKR_POD", "UKR_SOU", "UKR_WES"],
  PL_EAS: ["UKR_WES", "BLR_BRE", "BLR_GRO", "BAL_LTU"],
  PL_MAL: ["UKR_WES"],
  UKR_KYI: ["BLR_HOM"],
  UKR_WES: ["BLR_BRE", "BLR_HOM"],
  BLR_GRO: ["BAL_LTU"],
  BLR_VIT: ["BAL_LTU", "BAL_LVA"],

  // Balkans. Bulgaria's older and 2027 regional definitions coexist in the
  // map data. Only the region IDs seeded in the running world can be offered.
  GR_MAC: ["TR_IST", "YU_MKD", "BG_SW", "BG_THR", "BG41", "BG42"],
  TR_IST: ["BG_COA", "BG_THR", "BG34", "BG42"],
  YU_MKD: ["BG_SW", "BG41", "YU_SRB"],
  YU_SRB: ["BG_NOR", "BG_SOF", "BG_SW", "BG31", "BG41", "RO_OLT", "RO_VST"],
  YU_VOJ: ["RO_VST"],
  YU_BIH: ["YU_CRO", "YU_SRB", "YU_MNE"],
  YU_CRO: ["YU_SLO"],
  YU_KOS: ["YU_MNE"],
  RO_DOB: ["BG_COA", "BG_NOR", "BG32", "BG33", "UKR_SOU"],
  RO_MUN: ["BG_NOR", "BG31", "BG32"],
  RO_OLT: ["BG_NOR", "BG31"],
  RO_MOL: ["UKR_SOU", "UKR_WES"],
  RO_VST: ["UKR_WES"],
};

export function linkLandRegions(borders: Map<string, Set<string>>, region: string, other: string) {
  if (region === other) return;
  const outgoing = borders.get(region) ?? new Set<string>();
  const incoming = borders.get(other) ?? new Set<string>();
  outgoing.add(other);
  incoming.add(region);
  borders.set(region, outgoing);
  borders.set(other, incoming);
}

export function addSupplementalLandBorders(borders: Map<string, Set<string>>) {
  for (const [region, neighbors] of Object.entries(SUPPLEMENTAL_LAND_BORDERS)) {
    for (const neighbor of neighbors) linkLandRegions(borders, region, neighbor);
  }
  return borders;
}
