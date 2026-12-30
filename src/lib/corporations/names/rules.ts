/**
 * NPP corporation names combine a local brand with an industry name.
 * chooseNppCorporationName avoids existing names, including after the pool fills.
 */
import type { OperatingSectorType } from "@/lib/constants/corporations";

const LOCAL_BRANDS: Record<string, readonly string[]> = {
  US: [
    "Copperline",
    "Juniper Creek",
    "Redwood Meridian",
    "Blue Mesa",
    "Cinder Lake",
    "Prairie Lantern",
  ],
  UK: ["Kestrel Yard", "Alderwick", "Bracken & Bell", "Lantern Quay", "Rookhaven", "Thistlebridge"],
  JP: ["Aobane", "Tsukihara", "Kogane Harbor", "Mizunoki", "Hoshikawa", "Shirotsuru"],
  CA: ["Maple & North", "St. Lawrence", "Boreal Quay", "Cedar Ridge", "Kootenay", "Bayview"],
  DE: ["Rheinwerk", "Nordmark", "Alpenstern", "Elbtal", "Bergmann", "Kranich"],
  FR: ["Belmont", "Loire & Fils", "Valmont", "Marais", "Lumiere", "Garonne"],
  IT: ["Valverde", "Bellavista", "Naviglio", "Piemonte", "Lombardia", "Arno"],
  ES: ["Solares", "Alameda", "Iberia", "Sierra Alta", "Guadalquivir", "Vega"],
  IE: ["Liffey", "Emerald Quay", "Claddagh", "Shannon", "Barrow", "Galway Bay"],
  AT: ["Donauwerk", "Salzburg", "Tyrolia", "Alpenkamm", "Steiermark", "Wienberg"],
  FI: ["Pohjola", "Saimaa", "Kuusisto", "Lapinmaa", "Kallio", "Valkea"],
  GR: ["Aegean", "Piraeus", "Olympia", "Attica", "Thessaly", "Pelion"],
  SE: ["Nordkapp", "Dalecarlia", "Malar", "Svea", "Birka", "Krono"],
  PL: ["Vistula", "Mazovia", "Silesia", "Baltic Amber", "Wawel", "Krak"],
  HU: ["Danubia", "Pannonia", "Tokaj", "Balaton", "Alfold", "Matra"],
  RO: ["Carpathia", "Moldova", "Dobrogea", "Transilvania", "Olt", "Dunarea"],
  BG: ["Balkan", "Thrace", "Rila", "Maritsa", "Black Sea", "Vitosha"],
  RU: ["Uralmash", "Volga", "Nevsky", "Siberian", "Baikal", "Yenisei"],
  UKR: ["Dnipro", "Galicia", "Poltava", "Carpathian", "Kyivan", "Tavria"],
  TR: ["Bosphorus", "Anatolia", "Marmara", "Cappadocia", "Taurus", "Levant"],
  BR: ["Planalto", "Serra Verde", "Atlantico", "Iguacu", "Pantanal", "Bahia"],
  MX: ["Sierra Madre", "Bajio", "Azteca", "Veracruz", "Sonora", "Yucatan"],
  AR: ["Pampa", "Andes Sur", "Rio Plata", "Patagonia", "Mendoza", "Cordoba"],
  CN: ["Changjiang", "Huashan", "Bohai", "Kunlun", "Pearl Delta", "Tianhe"],
  IN: ["Deccan", "Vindhya", "Malabar", "Ganga", "Kaveri", "Aravalli"],
  AU: ["Southern Cross", "Outback", "Tasman", "Darling", "Kimberley", "Nullarbor"],
  KR: ["Han River", "Taebaek", "Busan Bay", "Halla", "Nakdong", "Silla"],
  TW: ["Formosa", "Jade Peak", "Tamsui", "Sun Moon", "Keelung", "Alishan"],
  SA: ["Najd", "Red Sea", "Hejaz", "Diriyah", "Alula", "Qassim"],
  IR: ["Zagros", "Caspian", "Isfahan", "Shiraz", "Alborz", "Khorasan"],
  NG: ["Niger Delta", "Savanna", "Zuma", "Lagos Lagoon", "Jos Plateau", "Benue"],
  ZA: ["Highveld", "Table Bay", "Karoo", "Drakensberg", "Lowveld", "Cape Point"],
};
const WORLD_BRANDS = [
  "Amberwake",
  "Silver Orchard",
  "Marrowstone",
  "Cobalt Finch",
  "Windward Loom",
  "Copper Lantern",
];
const INDUSTRY_NAMES: Record<OperatingSectorType, readonly string[]> = {
  financial: ["Capital Partners", "Merchant Trust", "Investment House"],
  media: ["Press & Signal", "Newsroom", "Broadcast Company"],
  manufacturing: ["Industrial Works", "Foundry", "Precision Works"],
  chemical_industries: ["Applied Materials", "Chemical Works", "Process Labs"],
  healthcare: ["Care Network", "Medical Partners", "Health Services"],
  retail: ["Trading Stores", "Market House", "General Stores"],
  technology: ["Logic Works", "Computing", "Systems Laboratory"],
  energy: ["Power Company", "Gridworks", "Electric Works"],
  agriculture: ["Harvest Cooperative", "Field & Orchard", "Growers"],
  real_estate: ["Land & Estates", "Property Partners", "Urban Holdings"],
  construction: ["Civil Works", "Builders Guild", "Engineering Company"],
  defense: ["Aerospace & Defense", "Armament Works", "Defense Engineering"],
  telecommunications: ["Telephone & Cable", "Signal Networks", "Communications"],
  logistics: ["Freight Lines", "Shipping Company", "Transit Partners"],
  extraction: ["Mineral Company", "Mining & Resources", "Geological Works"],
};

export function chooseNppCorporationName(
  countryId: string,
  type: OperatingSectorType,
  existingNames: readonly string[],
  rng: () => number
): string {
  const brands = LOCAL_BRANDS[countryId] ?? WORLD_BRANDS;
  const industries = INDUSTRY_NAMES[type];
  const occupied = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  const choices = brands.flatMap((brand) => industries.map((industry) => `${brand} ${industry}`));
  const sample = rng();
  const start = Math.floor(
    (Number.isFinite(sample) ? Math.max(0, Math.min(0.999999, sample)) : 0) * choices.length
  );
  for (let offset = 0; offset < choices.length; offset++) {
    const name = choices[(start + offset) % choices.length]!;
    if (!occupied.has(name.toLowerCase())) return name;
  }
  const base = choices[start]!;
  for (let serial = 2; ; serial++) {
    const name = `${base} ${serial}`;
    if (!occupied.has(name.toLowerCase())) return name;
  }
}
