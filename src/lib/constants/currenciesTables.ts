// src/lib/constants/currenciesTables.ts
/**
 * Exchange rates and what moves them (for example GBP to USD). COUNTRY_CURRENCY_MAP
 * ties each country to its currency; INITIAL_RATES and the era tables set the
 * starting rate per preset (getInitialRates). Each turn the rate drifts toward a
 * macro target at DRIFT_SPEED, gets up to +/-0.4% noise (RATE_NOISE_MAX), player
 * trade volume moves it at most 5% (VOLUME_PRESSURE_CAP), and it stays within 50%
 * to 150% of the base rate (RATE_FLOOR_MULTIPLIER, RATE_CEILING_MULTIPLIER).
 */
import type { CountryId } from "./countriesCoreTables";
import type { SeedPresetId } from "./turnTime";
import { FISCAL_ANCHORS_1991 } from "./fiscalAnchors1991";
import { BGN_PER_EUR } from "@/lib/currency/rules/euroAdoption";
import { RU_2027_RUB_PER_USD } from "@/lib/currency/rules/rubleTransition";
import { UKR_2027_UAH_PER_USD } from "@/lib/currency/rules/hryvniaTransition";
import { JP_ECONOMY } from "@/lib/countries/jp/economy";
import { US_ECONOMY } from "@/lib/countries/us/economy";
import { UK_ECONOMY } from "@/lib/countries/uk/economy";
import { DE_ECONOMY } from "@/lib/countries/de/economy";
import { CN_ECONOMY } from "@/lib/countries/cn/economy";
import { IE_ECONOMY } from "@/lib/countries/ie/economy";
import { RU_ECONOMY } from "@/lib/countries/ru/economy";
import { DD_ECONOMY } from "@/lib/countries/dd/economy";
import { NG_ECONOMY } from "@/lib/countries/ng/economy";
import { BR_ECONOMY } from "@/lib/countries/br/economy";
import { FR_ECONOMY } from "@/lib/countries/fr/economy";
import { IT_ECONOMY } from "@/lib/countries/it/economy";
import { ES_ECONOMY } from "@/lib/countries/es/economy";
import { SE_ECONOMY } from "@/lib/countries/se/economy";
import { TR_ECONOMY } from "@/lib/countries/tr/economy";
import { GR_ECONOMY } from "@/lib/countries/gr/economy";
import { AT_ECONOMY } from "@/lib/countries/at/economy";
import { FI_ECONOMY } from "@/lib/countries/fi/economy";
import { PL_ECONOMY } from "@/lib/countries/pl/economy";
import { PL_JANUARY_1991_PLZ_PER_USD } from "@/lib/countries/pl/data/plFiscal1991";
import { HU_ECONOMY } from "@/lib/countries/hu/economy";
import { RO_ECONOMY } from "@/lib/countries/ro/economy";
import { YU_ECONOMY } from "@/lib/countries/yu/economy";
import { BG_ECONOMY } from "@/lib/countries/bg/economy";
import { CS_ECONOMY } from "@/lib/countries/cs/economy";
import { SCO_ECONOMY } from "@/lib/countries/sco/economy";
import { WAL_ECONOMY } from "@/lib/countries/wal/economy";
import { BLR_ECONOMY } from "@/lib/countries/blr/economy";
import { UKR_ECONOMY } from "@/lib/countries/ukr/economy";
import { BAL_ECONOMY } from "@/lib/countries/bal/economy";
import type { CurrencyCode, CurrencyCyclePressureRegime, MonetaryBaseline } from "./currencyCodes";

export type { CurrencyCode, CurrencyCyclePressureRegime, MonetaryBaseline } from "./currencyCodes";
export {
  CURRENCY_ANCHOR_COUNTRY,
  CURRENCY_SYMBOLS,
  COUNTRY_CURRENCY_MAP,
  FOREX_ACTIVE_COUNTRIES,
  FOREX_ACTIVE_CURRENCIES,
  getEraAwareCurrencySymbol,
} from "./currencyCodes";
import { CA_ECONOMY } from "@/lib/countries/ca/economy";
import { QC_ECONOMY } from "@/lib/countries/qc/economy";
import { AB_ECONOMY } from "@/lib/countries/ab/economy";
import { RTX_ECONOMY } from "@/lib/countries/rtx/economy";
import { NEN_ECONOMY } from "@/lib/countries/nen/economy";
import { RCA_ECONOMY } from "@/lib/countries/rca/economy";
import { IN_ECONOMY } from "@/lib/countries/in/economy";
import { AU_ECONOMY } from "@/lib/countries/au/economy";
import { KR_ECONOMY } from "@/lib/countries/kr/economy";
import { TW_ECONOMY } from "@/lib/countries/tw/economy";
import { SA_ECONOMY } from "@/lib/countries/sa/economy";
import { IR_ECONOMY } from "@/lib/countries/ir/economy";
import { MX_ECONOMY } from "@/lib/countries/mx/economy";
import { ZA_ECONOMY } from "@/lib/countries/za/economy";
import { AR_ECONOMY } from "@/lib/countries/ar/economy";

/** Zod-compatible tuple for CurrencyCode validation */
export const ZOD_CURRENCY_ENUM: [CurrencyCode, CurrencyCode, ...CurrencyCode[]] = [
  "USD",
  "GBP",
  "JPY",
  "CAD",
  "EUR",
  "IEP",
  "BRL",
  "CNY",
  "NGN",
  "HUF",
  "PLZ",
  "ROL",
  "PLN",
  "RON",
  "YUD",
  "BGL",
  "BGN",
  "CSK",
  "SUR",
  "RUB",
  "UAH",
  "FRF",
  "ITL",
  "ESP",
  "SEK",
  "TRL",
  "TRY",
  "GRD",
  "ATS",
  "FIM",
  "DDM",
  "INR",
  "AUD",
  "KRW",
  "TWD",
  "SAR",
  "IRR",
  "MXN",
  "ZAR",
  "ARS",
];

/**
 * Countries with active forex trading. IE is forex-active with its own IEP rate
 * (historically the Irish pound; sterling-linked 1927–1979). DE anchors EUR.
 * NG is forex-active even though the country is still `coming-soon`: its sovereign
 * bonds already settle in NGN, so the naira must be exchangeable or holders are
 * trapped.
 */
// SU/FR/IT/ES/SE/TR join for the 1979 Cold-War preset (player/economy-enabled
// there). Like NG, they stay forex-active across eras even when their sovereign
// fiscal model is not authored, because holders must still be able to exchange
// their currencies. Central-bank coverage is a separate preset-aware scope; see
// presetMonetaryScope. DD remains here for Cold-War DDM support but is excluded
// from post-reunification central-bank seeding.
/** Zod-compatible tuple for ACTIVE currencies only (used in forex route schemas) */
export const ZOD_ACTIVE_CURRENCY_ENUM: [CurrencyCode, CurrencyCode, ...CurrencyCode[]] = [
  "USD",
  "CAD",
  "GBP",
  "JPY",
  "EUR",
  "IEP",
  "CNY",
  "BRL",
  "NGN",
  "SUR",
  "RUB",
  "UAH",
  "DDM",
  "FRF",
  "ITL",
  "ESP",
  "SEK",
  "TRL",
  "TRY",
  "GRD",
  "ATS",
  "FIM",
  "PLZ",
  "HUF",
  "ROL",
  "BGL",
  "CSK",
  "YUD",
  "PLN",
  "RON",
  "BGN",
  "INR",
  "AUD",
  "KRW",
  "TWD",
  "SAR",
  "IRR",
  "MXN",
  "ZAR",
  "ARS",
];

// ── Spread schedule ──────────────────────────────────────────────────────────
/**
 * Reduced FX spread applied to cross-currency sector flows — foreign operating
 * income repatriated to the corp's home currency, and costs paid on foreign
 * sectors. Half the market-maker rate (0.5%) so multinational operations carry
 * real FX friction without nerfing core business income as hard as a market trade.
 */
export const SECTOR_FX_SPREAD = 0.005;

/**
 * Chair-controlled multiplier on the spread fee charged when their currency is
 * sold (the FROM leg of a trade). 1.0 = normal; the chair can dial it 0.5×–1.5×.
 * Higher = pricier to trade their currency → more reserve/revenue + capital-flow
 * friction, but less attractive/liquid. Lower = cheaper to trade → more volume +
 * reserve-currency appeal, but less fee income. Adjustable once per cooldown.
 */
export const FOREX_SPREAD_STRENGTH_MIN = 0.5;
export const FOREX_SPREAD_STRENGTH_MAX = 1.5;
export const FOREX_SPREAD_STRENGTH_DEFAULT = 1.0;
/** Turns (= hours, 1 turn = 1h) a chair must wait between spread-strength changes. */
export const FOREX_SPREAD_STRENGTH_COOLDOWN_TURNS = 48;

// Tiers scaled up 3.64× from the original 0.275%/0.175%/0.10% so the headline
// (instant/market) spread is 1%, preserving the relative tier discounts.
export const MARKET_MAKER_SPREAD = 0.004; // 0.4%
export const LIMIT_ORDER_SPREAD = 0.0064; // ~0.64% (proportional limit-order discount)
export const DIRECT_TRADE_SPREAD = 0.0036; // ~0.36% (proportional direct-trade discount)

// ── Rate dynamics ────────────────────────────────────────────────────────────
export const DRIFT_SPEED = 0.05; // ~48 turns to 90% convergence
export const RATE_NOISE_MAX = 0.004; // ±0.4% per-turn jitter (bumped from ±0.3% for livelier movement)

// ── Currency pressure cycles (12-hour regimes) ───────────────────────────────
// 1 turn = 1 real hour (MS_PER_TURN), so a 12-turn window ≈ 12 hours. Each
// currency holds a randomly-rolled directional regime for the window, applying a
// small sustained pressure on top of the fundamentals. The magnitudes are
// deliberately small: a sustained regime settles only ~pressure/DRIFT_SPEED off
// the macro target (moderate ≈ 3%, slight ≈ 1.4%), so a currency with strong
// fundamentals pulling the other way generally overcomes the cycle.
export const CYCLE_PRESSURE_TURNS = 12;

export const CYCLE_PRESSURE_REGIMES: readonly CurrencyCyclePressureRegime[] = [
  "moderate_strengthen",
  "slight_strengthen",
  "neutral",
  "slight_weaken",
  "moderate_weaken",
] as const;

/**
 * Per-turn pressure for each regime. Positive = strengthens the currency (lowers
 * the rate), mirroring volume pressure's `1 - pressure` convention.
 */
export const CYCLE_PRESSURE_BY_REGIME: Record<CurrencyCyclePressureRegime, number> = {
  moderate_strengthen: 0.0015,
  slight_strengthen: 0.0007,
  neutral: 0,
  slight_weaken: -0.0007,
  moderate_weaken: -0.0015,
};

/**
 * Per-turn volatility reductions for the top reserve currencies by rank
 * (1-indexed): the #1 "leading exchange currency" trades 50% calmer, #2 25%
 * calmer, #3 12.5% calmer; everything else gets the full market jitter. A status
 * buff — the more a currency is held in reserves, the steadier it trades.
 */
export const RESERVE_CURRENCY_VOLATILITY_REDUCTIONS = [0.5, 0.25, 0.125] as const;

/** @deprecated Use {@link reserveCurrencyVolatilityMultiplier}. #1's multiplier. */
export const LEADING_RESERVE_CURRENCY_VOLATILITY_MULTIPLIER =
  1 - RESERVE_CURRENCY_VOLATILITY_REDUCTIONS[0];
export const RATE_FLOOR_MULTIPLIER = 0.5; // 50% below base rate
export const RATE_CEILING_MULTIPLIER = 1.5; // 50% above base rate

// ── Macro sensitivity coefficients ───────────────────────────────────────────
export const PRIME_RATE_SENSITIVITY = 0.02;
export const INFLATION_SENSITIVITY = 0.015;
export const GDP_GROWTH_SENSITIVITY = 0.01;
export const TRADE_GROWTH_SENSITIVITY = 0.005;
/**
 * Macro-target move per unit of a background country's trade-balance pressure
 * The pressure is bounded at +/-0.5, so the target moves at most 4%.
 */
export const TRADE_BALANCE_SENSITIVITY = 0.08;

// ── Absolute-inflation depreciation ──────────────────────────────────────────
// The macro target's inflation term is a deviation from each currency's own
// targetInflation, so a high-baseline currency sits at par despite crippling
// inflation, letting high-nominal-rate currencies pay a free real carry. This
// term adds persistent weakening keyed off ABSOLUTE inflation above a healthy
// ceiling, independent of the baseline, so high inflation costs the holder.
// Only bites above the threshold, so developed markets and their calibration
// are unaffected.
export const ABSOLUTE_INFLATION_DEPRECIATION_THRESHOLD = 6.0; // pp; healthy inflation ceiling
export const ABSOLUTE_INFLATION_SENSITIVITY = 0.015; // per excess pp above the threshold

// ── Volume pressure ──────────────────────────────────────────────────────────
export const VOLUME_PRESSURE_SENSITIVITY = 0.0001;
export const VOLUME_PRESSURE_CAP = 0.05; // ±5% max rate impact
// Weight of trade volume vs macro fundamentals in the direction of rate movement.
// 0.2 = volume accounts for 20% of direction; macro accounts for 80%.
export const VOLUME_DIRECTION_WEIGHT = 0.2;
export const VOLUME_LOOKBACK_TURNS = 24; // ~6 game months

// ── Organic (traded) volume pressure ─────────────────────────────────────────
// Trade flow used to saturate the push at ₳500 of net volume and apply it every
// turn, so one holder who moved a whole fortune into a currency pushed it about
// 1% a turn for the full lookback, sold at the top and repeated (the 2026-10 FX
// loop). Traded flow now builds toward the cap only as net volume grows large,
// moves the rate a quarter as fast, and needs several traders behind it to act
// at full strength. Central-bank intervention keeps the original channel
// (VOLUME_PRESSURE_SENSITIVITY / VOLUME_DIRECTION_WEIGHT), so it still beats
// organic flow.
/** Net ₳ traded over the lookback that produces half of VOLUME_PRESSURE_CAP. */
export const ORGANIC_VOLUME_HALF_PRESSURE_ANCHOR = 1_000_000_000;
/** Organic share of the per-turn push (was VOLUME_DIRECTION_WEIGHT, 0.2). */
export const ORGANIC_VOLUME_DIRECTION_WEIGHT = 0.05;
/** Effective number of traders behind a net flow needed for its full push. */
export const ORGANIC_FULL_BREADTH_TRADERS = 5;

// ── Player trade fees ────────────────────────────────────────────────────────
// A player's own conversions pay more as they get larger and as the currencies
// get quieter. Size is measured across everything the trader converted in the
// lookback, so splitting one large trade into many small ones costs the same.
/** Extra fee rate a very large trade approaches. */
export const FOREX_SIZE_FEE_MAX = 0.2;
/** Trader volume (₳, over the lookback) at which the size fee is half its maximum. */
export const FOREX_SIZE_FEE_HALF_ANCHOR = 10_000_000_000;
/** Gross ₳ traded in a currency over the lookback that earns a neutral (1x) fee. */
export const FOREX_LIQUIDITY_REFERENCE_VOLUME = 100_000_000;
/** Fee multiplier in a busy market (more volume than the reference). */
export const FOREX_LIQUIDITY_FEE_MIN = 0.5;
/** Fee multiplier in a quiet market. */
export const FOREX_LIQUIDITY_FEE_MAX = 1.5;
/** Ceiling on a player trade's total fee rate. */
export const FOREX_MAX_TRADE_FEE = 0.3;

// ── Order expiry ─────────────────────────────────────────────────────────────
export const DIRECT_TRADE_EXPIRY_TURNS = 24;

// ── Initial exchange rates (local currency per 1 internal unit) ──────────────
export { INITIAL_RATES } from "@/lib/currency/rules/initialRates";

/**
 * 1991-era starting exchange rates (local currency per 1 internal unit / per 1 USD).
 * Sources: IMF IFS annual averages 1991.
 *
 * DE uses an EUR-equivalent derived from the 1991 DEM rate converted through the
 * fixed DM to EUR parity (1 EUR = 1.95583 DEM). IE uses real IEP (Irish pound),
 * 0.6212975 IEP/USD in 1991 (ERM era; sterling link ended in 1979).
 *
 * BR is excluded: Brazil's cruzeiro was in hyperinflation in 1991 (Plano Collor
 * failed; monthly inflation ~20%). A stable parity with USD cannot be
 * meaningfully represented. BRL 5.0 (the 2019-default rate) is kept as a
 * fallback to avoid divide-by-zero in forex math.
 */
/** January 1991 old-zloty parity, extracted from Track 1 commit 609cf2bd7d.
 * IMF WP/92/86 distinguishes this opening parity from the later annual average.
 * https://www.elibrary.imf.org/view/journals/001/1992/086/article-A001-en.xml
 */

export const INITIAL_RATES_1991: Partial<Record<CountryId, number>> = {
  US: 1.0,
  UK: 0.57, // GBP/USD annual average 1991
  CA: 1.1457, // CAD/USD annual average 1991, Bank of Canada
  JP: 134.5, // JPY/USD annual average 1991
  DE: 0.85, // DEM→EUR-equivalent (1.66 DEM/USD ÷ 1.95583 DEM/EUR)
  IE: 0.6212975, // WDI PA.NUS.FCRF 1991 annual average, IEP/USD
  BR: 5.0, // placeholder — cruzeiro hyperinflation makes 1991 rate meaningless
  CN: 5.32, // CNY/USD official 1991 rate
  NG: 9.9, // NGN/USD official 1991 rate (pre-SAP devaluations)
  PL: PL_JANUARY_1991_PLZ_PER_USD, // January 1991 fixed rate in old złoty
  // WDI PA.NUS.FCRF, Hungary 1991, official HUF per USD annual average:
  // https://api.worldbank.org/v2/country/HUN/indicator/PA.NUS.FCRF?date=1991&format=json
  HU: 74.7353833333333,
  // CNB historical fixing: 1991 January average, Kčs per USD. The
  // Czechoslovak currency union continued until February 1993.
  // https://www.cnb.cz/en/financial-markets/foreign-exchange-market/central-bank-exchange-rate-fixing/central-bank-exchange-rate-fixing/currency_average.html?currency=USD
  CS: 27.647,
  // National Bank of Romania authority series: 34.7 old lei per USD at
  // end-1990, the observed rate immediately before the January 1991 start.
  // The 1991 annual average (76.39) includes later devaluations and would
  // misstate the starting rate.
  // https://www.imf.org/external/pubs/ft/scr/2004/cr04220.pdf (Table 33)
  RO: 34.7,
  // The Bulgarian National Bank's first published unified interbank USD
  // fixing is 28.25 old lev per USD on 19 February 1991. January has no
  // comparable market fixing, so this is the earliest observable 1991 rate.
  // https://www.bnb.bg/Statistics/StExternalSector/StExchangeRates/StERForeignCurrencies/index.htm?downloadOper=&group1=second&periodEndDays=01&periodEndMonths=04&periodEndYear=1991&periodStartDays=01&periodStartMonths=01&periodStartYear=1991&search=true&showChart=false&showChartButton=true&valutes=USD
  BG: 28.25,
  // IMF reports the 1 January 1991 dinar devaluation from 7 to 9 YUD/DEM.
  // The Federal Reserve quotes 1 USD = 1.5075 DEM on the first January
  // trading day; the cross is therefore 13.5675 new dinars per USD.
  // https://www.elibrary.imf.org/view/book/9781451940589/ch002.xml
  // https://www.federalreserve.gov/releases/h10/Hist/dat96_ge.htm
  YU: 9 * 1.5075,
  // RU is an administered game quote; DD is absent after reunification.
  RU: 2.22,
  DD: 2.22, // DDM placeholder (DD not enabled in 1991)
  // FR/IT/ES/SE/TR/GR/AT/FI: WDI PA.NUS.FCRF 1991 period averages in legacy
  // currencies, with GDP, budget and regional seeds in the same units so local
  // GDP over the rate equals published dollar GDP. Sources: fiscalAnchors1991.ts.
  FR: FISCAL_ANCHORS_1991.FR.lcuPerUsd,
  IT: FISCAL_ANCHORS_1991.IT.lcuPerUsd,
  ES: FISCAL_ANCHORS_1991.ES.lcuPerUsd,
  SE: FISCAL_ANCHORS_1991.SE.lcuPerUsd,
  TR: FISCAL_ANCHORS_1991.TR.lcuPerUsd,
  GR: FISCAL_ANCHORS_1991.GR.lcuPerUsd,
  AT: FISCAL_ANCHORS_1991.AT.lcuPerUsd,
  FI: FISCAL_ANCHORS_1991.FI.lcuPerUsd,
};

/**
 * 1953-era starting exchange rates (local currency per 1 USD).
 * Bretton Woods era — most currencies pegged to the dollar at fixed IMF par values.
 * Command-economy currencies (SUR etc.) use administered/official rates.
 */
export const INITIAL_RATES_1953: Partial<Record<CountryId, number>> = {
  US: 1.0,
  UK: 0.357, // GBP: Bretton Woods par $2.80/£ → 0.357 £/USD
  CA: 0.9837, // CAD/USD annual average 1953 (floating dollar), Bank of Canada
  JP: 360.0, // JPY: Dodge Line 360¥/USD (fixed 1949–71)
  DE: 4.2, // DEM: post-reform fixed rate 4.2 DEM/USD (Bretton Woods)
  // IEP: Currency Commission / CBI sterling link 1927–1979 — hard 1:1 with GBP
  // at Bretton Woods par $2.80/£. Seeded with hardPeg (see getSeedHardPeg).
  IE: 0.357,
  BR: 18.8, // BRZ: cruzeiro 1953 avg ~18.8/USD
  CN: 2.46, // CNY: official PRC rate 1953
  NG: 0.357, // NGN: West African pound = GBP par (colonial)
  RU: 9.0, // SUR: Western GNP-estimate conversion basis (pre-1961 rouble). The
  // administered official rate was 4/USD, but at 4 the ₽1.4T rollup reads
  // near-US-sized; 9/USD lands the RU/US economic ratio in the historical
  // ~35–45% band (political-legislation spec §4.1 SUR joint-calibration ruling).
  DD: 4.2, // DDM: administered near West-DM par (Mark der DDR, 1:1 official with West DEM)
  FR: 350.0, // FRF: post-devaluation ~350 old francs/USD
  IT: 625.0, // ITL: Bretton Woods par ~625 lira/USD
  ES: 39.6, // ESP: official peseta rate 1953
  SE: 5.17, // SEK: Bretton Woods par 5.17/USD
  TR: 2.8, // TRL: lira 1953 par rate
  GR: 30.0, // GRD: post-April-1953 Markezinis devaluation rate (30 dr/USD, game-abstract)
  AT: 26.0, // ATS: 1953 Bretton Woods schilling parity
  FI: 230.0, // FIM: 1953 old markka par (redenominated 100:1 in 1963 — cf. FR old francs)

  // Warsaw Pact / non-aligned satellites.
  //
  // These six are NOT in FOREX_ACTIVE_COUNTRIES; `getPresetMonetaryScope` adds
  // them for the 1953 world, which seeds their rows from here. The entries also
  // mean ERA_COUNTRY_CONFIG_OVERRIDES["1953-default"] derives its `usdExchangeRate`
  // from one table and the two never drift apart.
  //
  // Uses the documented non-commercial/tourist rate, not the official parity.
  // Official parities were plan-set accounting fictions nobody could transact at;
  // converting authored plan-accounting GDP at them produces absurd results (at
  // parity, Poland reads as a $75B economy, larger than West Germany plus the UK).
  // Each entry records the official rate it departs from and the rate it lands on,
  // sanity-checked against Maddison-consistent 1953 USD GDP.
  PL: 24.0, // PLZ: official parity 4 zł/USD (30 Oct 1950 reform, gold content
  // 0.222168 g — the same as the rouble, hence the 1:1 rouble cross). The
  // NON-COMMERCIAL / tourist rate was 24 zł/USD. At 4 the authored zł 300B seed
  // reads $75B; at 24 it reads ~$12.5B (~$490/capita), just above the GDR in
  // total and well below it per head — the historically correct shape for a
  // 25.5M-person economy that was poorer per head than East Germany.
  CS: 27.0, // CSK: the 1 June 1953 reform set the base rate at 7.20 Kčs/USD
  // (gold content 0.123426 g). For non-socialist settlement a coefficient of
  // 3.75 applied, giving 27 Kčs/USD for tourism — the rate a Westerner actually
  // faced. At 7.20 the authored Kčs 200B seed reads $27.8B, larger than West
  // Germany; at 27 it reads ~$7.4B (~$600/capita), the richest bloc economy per
  // head after the GDR, which matches Czechoslovakia's prewar Skoda/ČKD base.
  RO: 13.5, // ROL: the 1952 reform re-pegged the leu to gold, and the Jan 1954
  // parity (0.148112 g) gives the familiar official 6 lei/USD and a 1.50
  // lei/rouble cross. The leu was pegged to the ROUBLE, not the dollar, so the
  // cross is the meaningful number: carried through this repo's own 9 SUR/USD
  // Soviet basis (see RU above) it gives 1.50 × 9 = 13.5 lei/USD. At the
  // official 6 the authored lei 80B seed reads $13.3B (~$800/capita — richer
  // than Czechoslovakia); at 13.5 it reads ~$5.9B (~$357/capita).
  HU: 20.0, // HUF: official parity 11.74 Ft/USD (1946 forint reform, held
  // nominally until 1976); separate tourist rates from 1 April 1957, and the
  // "devisa forint" was set at 30 Ft/USD in 1968. Neither bracket fits 1953: at
  // 11.74 the authored Ft 100B seed reads $8.5B (~$897/capita, richer than
  // Czechoslovakia); at 30 it reads $3.3B (~$351/capita, below Romania). 20 Ft
  // sits between the two published rates and lands ~$5.0B (~$526/capita) —
  // between Poland and Czechoslovakia, matching Maddison's 1953 ordering.
  BG: 15.3, // BGL: the May 1952 reform fixed the lev's gold content at
  // 0.130687 g in line with the rouble, giving official rates of 1.70
  // leva/rouble and 6.80 leva/dollar. As with RO the rouble cross is the real
  // peg, so it is carried through the repo's 9 SUR/USD basis: 1.70 × 9 = 15.3
  // leva/USD. At the official 6.80 the authored leva 40B seed reads $5.9B
  // (~$600/capita — Bulgaria richer per head than Poland, which is wrong); at
  // 15.3 it reads ~$2.6B (~$358/capita), the smallest bloc economy.
  YU: 16.667, // YUD: Yugoslavia left the bloc in 1948, so there is no rouble
  // cross. Its official rate was 300 din/USD from the IMF-advised January 1952
  // devaluation (from 50) until 1961, though effective rates averaged ~2x that
  // by end-1953 under a multiple-rate system. 300 cannot be applied directly
  // because the two YU seeds disagree on magnitude: `yuRegions1953` is authored
  // in REAL dinars (Σ ₮1.8T, which at 300 is ~$6.0B — correct), but the national
  // budget seed is a ₮100B game unit 18x smaller, and `reconcileStateGdp`
  // normalizes the regions DOWN to it. So the era rate carries the same 18x:
  // 300 / 18 = 16.667 din/USD reproduces the real-dinar answer, ~$6.0B
  // (~$355/capita). Fixing the ₮100B magnitude instead would rescale every YU
  // local-currency budget line by 18 while its absolute per-capita law costs
  // stayed put — tracked separately, not carried in this change.
  // The three Soviet union republics keep their accounts in rubles, so they
  // take the same 9 SUR/USD basis as RU. At that rate each reads roughly
  // $700 to $1,100 per head, below the Russian republic's own figure.
  BLR: 9.0,
  UKR: 9.0,
  BAL: 9.0,
  // 2027-only countries carry Bretton Woods reference rows so
  // eraRateForCurrency never returns undefined or falls back to 1.0.
  IN: 4.76,
  AU: 0.446,
  KR: 18.0,
  TW: 15.55,
  SA: 3.75,
  IR: 75.75,
  MX: 8.65,
  ZA: 0.357,
  AR: 5.0,
};

/**
 * 1979-era starting exchange rates (local currency per 1 USD). Real ~1979 annual
 * averages / administered rates. Covers the Cold-War forex-active roster.
 */
export const INITIAL_RATES_1979: Partial<Record<CountryId, number>> = {
  US: 1.0,
  UK: 0.47, // GBP/USD 1979 avg
  CA: 1.1714, // CAD/USD annual average 1979, Bank of Canada
  JP: 219.0, // JPY/USD 1979 avg
  DE: 0.936, // 1.83 DEM/USD ÷ 1.95583 DEM/EUR (EUR-equiv)
  // IEP: Ireland joined EMS Mar 1979 and broke the 1:1 GBP peg; seed floats
  // (no hardPeg). Rate near contemporaneous GBP as a starting value.
  IE: 0.47,
  BR: 5.0, // cruzeiro placeholder (high-inflation era)
  CN: 1.55, // CNY/USD official 1979
  NG: 0.6, // naira/USD 1979 (strong pre-oil-bust naira)
  RU: 2.22, // SUR/USD administered
  DD: 2.22, // DDM/USD administered (config 0.45 USD/DDM)
  FR: 4.2, // FRF/USD 1979
  IT: 833.0, // ITL/USD 1979 (~830 lira)
  ES: 67.0, // ESP/USD 1979 (~67 pesetas)
  SE: 4.29, // SEK/USD 1979
  TR: 34.5, // TRL/USD 1979 (~35 lira)
  GR: 37.0, // GRD/USD 1979 (~37 drachmae)
  AT: 13.4, // ATS/USD 1979 (hard-schilling DM shadow)
  FI: 3.9, // FIM/USD 1979 (post-devaluation markka)
  // Eastern bloc: official or commercial rates, local currency per USD, from
  // IMF International Financial Statistics 1979 averages and national statistical
  // yearbooks (non-convertible currencies, so these are administered rates).
  PL: 32.3, // PLZ: zloty official rate
  HU: 32.5, // HUF: forint commercial rate (~32 to 33 Ft/USD)
  RO: 18.0, // ROL: leu official rate (~18 lei/USD)
  YU: 18.3, // YUD: dinar, managed float (~18 din/USD)
  BG: 9.6, // BGL: the official rate was ~0.85 leva/USD, but the authored leva 400B
  // seed is ~16x a real-leva GDP (same game-unit inflation as YU 1953), so the
  // era rate carries that factor: 9.6 lev/USD reads ~$4,700/head, ~0.4x the US,
  // matching Maddison's 1979 Bulgarian-to-US income ratio.
  CS: 5.6, // CSK: koruna commercial rate (~5.6 Kcs/USD)
  // Soviet republics share the Soviet administered rouble basis used for RU.
  BLR: 2.22, // SUR: same administered basis as RU
  UKR: 2.22, // SUR: same administered basis as RU
  BAL: 2.22, // SUR: same administered basis as RU
  IN: 8.12579094635689, // INR/USD, World Bank PA.NUS.FCRF 1979
  AU: 0.894640915666666, // AUD/USD, World Bank PA.NUS.FCRF 1979
  KR: 484, // KRW/USD, World Bank PA.NUS.FCRF 1979
  TW: 36.0, // TWD/USD 1979 official rate
  SA: 3.36083666566666, // SAR/USD, World Bank PA.NUS.FCRF 1979
  IR: 70.4920309761581, // IRR/USD, World Bank PA.NUS.FCRF 1979
  MX: 22.8, // 1979 Mexican pesos (MXP) per USD; current MXN is 1/1000
  ZA: 0.842022601934943, // ZAR/USD, World Bank PA.NUS.FCRF 1979
};

/**
 * January 2027 starting rates, local currency per USD, every row listed.
 * WDI PA.NUS.FCRF 2024 averages for UK, JP, BR, CN, NG, SE and TR (modern
 * lira); central-bank 2024 averages for PL and RO; the latest NBH annual
 * average for HU, matching its 2025 forint budget; RUB from the RU_2027 GDP
 * pair. DE (EUR) is the 0.92 anchor every euro conversion uses and BG converts
 * at 1.95583 BGN per EUR. FR, IT, ES, GR, AT and FI keep legacy rows that only
 * convert legacy-unit budgets into EUR; euro members trade at the DE row.
 */
export const INITIAL_RATES_2027: Partial<Record<CountryId, number>> = {
  US: 1.0,
  UK: 0.7824,
  JP: 151.37,
  DE: 0.92,
  IE: 0.92,
  BR: 5.389,
  CN: 7.1975,
  NG: 1478.97,
  RU: RU_2027_RUB_PER_USD,
  UKR: UKR_2027_UAH_PER_USD,
  // Placeholder for forex invariants; DD is not seeded in this preset.
  DD: 2.22,
  FR: 4.2,
  IT: 833,
  ES: 67,
  SE: 10.568,
  TR: 32.806,
  GR: 37.0,
  AT: 13.4,
  FI: 3.9,
  // Scotland and Wales use sterling.
  SCO: 0.7824,
  WAL: 0.7824,
  PL: 3.9812,
  RO: 4.5984,
  BG: BGN_PER_EUR * 0.92,
  HU: 353.2,
  // WDI PA.NUS.FCRF 2024 average, matching the CAD figures in Canada's 2027 data.
  CA: 1.3698,
  QC: 1.3698, // CAD: shares Canada's rate (not forex-active)
  AB: 1.3698, // CAD: shares Canada's rate (not forex-active)
  RTX: 1.0, // USD: shares the US rate (not forex-active)
  NEN: 1.0, // USD: shares the US rate (not forex-active)
  RCA: 1.0, // USD: shares the US rate (not forex-active)
  IN: 83.5, // INR/USD continuity calibration
  AU: 1.52, // AUD/USD continuity calibration
  KR: 1380, // KRW/USD continuity calibration
  TW: 32.0, // TWD/USD continuity calibration
  SA: 3.75, // SAR/USD peg continuity calibration
  IR: 42000, // IRR/USD official continuity calibration
  MX: 20.0, // MXN/USD continuity calibration
  ZA: 18.52, // ZAR/USD continuity calibration
  AR: 1150, // ARS/USD continuity calibration
};

/**
 * 2019-default starting rates. The five post-Soviet NPP countries use World
 * Bank WDI PA.NUS.FCRF 2019 annual averages; every other row is the modern
 * game anchor from INITIAL_RATES, listed explicitly.
 */
export const INITIAL_RATES_2019_TRANSITION: Partial<Record<CountryId, number>> = {
  US: 1.0,
  UK: 0.75,
  JP: 106.0,
  DE: 0.92,
  IE: 0.92,
  BR: 5.0,
  CN: 7.2,
  NG: 1550,
  RU: 64.7376583333333,
  DD: 2.22,
  FR: 4.2,
  IT: 833,
  ES: 67,
  SE: 4.29,
  TR: 34.5,
  GR: 37.0,
  AT: 13.4,
  FI: 3.9,
  SCO: 0.75,
  WAL: 0.75,
  PL: 3.839375,
  HU: 290.66,
  RO: 4.237925,
  BG: 1.74704166666667,
};

/** The authored starting-rate table for each preset that has one. */
export const INITIAL_RATES_BY_PRESET: Partial<
  Record<SeedPresetId, Partial<Record<CountryId, number>>>
> = {
  "1953-default": INITIAL_RATES_1953,
  "1979-default": INITIAL_RATES_1979,
  "1991-default": INITIAL_RATES_1991,
  "2019-default": INITIAL_RATES_2019_TRANSITION,
  "2027-default": INITIAL_RATES_2027,
};

// ── Spread fee split ─────────────────────────────────────────────────────────
// Each spread fee splits three ways (must sum to 1): a deflationary money sink,
// home-currency CB revenue, and the foreign-currency reserve slice that builds
// FX reserves. Weighted toward reserves so foreign reserves accrue meaningfully.
/** Fraction of spread fees destroyed (deflationary sink) */
export const SPREAD_FEE_DESTROY_RATIO = 0.25;
/** Fraction of each spread fee booked as home-currency central-bank revenue */
export const SPREAD_FEE_FOREX_REVENUE_RATIO = 0.25;
/** Fraction of each spread fee accrued as a foreign-currency reserve (builds FX reserves) */
export const SPREAD_FEE_RESERVE_RATIO = 0.5;
/** Fraction of spread fees deposited to the central bank (revenue + reserves) */
export const SPREAD_FEE_CENTRAL_BANK_RATIO =
  SPREAD_FEE_FOREX_REVENUE_RATIO + SPREAD_FEE_RESERVE_RATIO;

/** Baseline real-economy values per country for FX macro drift. */
export interface EconomicBaseline {
  gdpGrowth: number;
  tradeGrowth: number;
}

export const ECONOMIC_BASELINES: Partial<Record<CountryId, EconomicBaseline>> = {
  US: US_ECONOMY.economicBaseline,
  UK: UK_ECONOMY.economicBaseline,
  JP: JP_ECONOMY.economicBaseline,
  DE: DE_ECONOMY.economicBaseline,
  IE: IE_ECONOMY.economicBaseline,
  CA: CA_ECONOMY.economicBaseline,
  BR: BR_ECONOMY.economicBaseline,
  CN: CN_ECONOMY.economicBaseline,
  NG: NG_ECONOMY.economicBaseline,
  IN: IN_ECONOMY.economicBaseline,
  AU: AU_ECONOMY.economicBaseline,
  KR: KR_ECONOMY.economicBaseline,
  TW: TW_ECONOMY.economicBaseline,
  SA: SA_ECONOMY.economicBaseline,
  IR: IR_ECONOMY.economicBaseline,
  MX: MX_ECONOMY.economicBaseline,
  ZA: ZA_ECONOMY.economicBaseline,
  AR: AR_ECONOMY.economicBaseline,
};

/**
 * Central-bank policy baselines.
 *
 * These are the fair-play reference points for judging monetary policy, not a
 * promise that a country starts every scenario there. Developed markets share a
 * low-inflation/low-rate regime; emerging markets retain higher nominal neutral
 * rates without making crisis-level inflation (e.g. Nigeria's 20%+) "normal".
 */
export const MONETARY_BASELINES: Record<CountryId, MonetaryBaseline> = {
  US: US_ECONOMY.monetary.baseline,
  UK: UK_ECONOMY.monetary.baseline,
  JP: JP_ECONOMY.monetary.baseline,
  DE: DE_ECONOMY.monetary.baseline,
  IE: IE_ECONOMY.monetary.baseline,
  BR: BR_ECONOMY.monetary.baseline,
  CN: CN_ECONOMY.monetary.baseline,
  NG: NG_ECONOMY.monetary.baseline,
  HU: HU_ECONOMY.monetary.baseline,
  PL: PL_ECONOMY.monetary.baseline,
  RO: RO_ECONOMY.monetary.baseline,
  YU: YU_ECONOMY.monetary.baseline, // Yugoslav high-inflation
  BG: BG_ECONOMY.monetary.baseline,
  BLR: BLR_ECONOMY.monetary.baseline,
  UKR: UKR_ECONOMY.monetary.baseline,
  CS: CS_ECONOMY.monetary.baseline,
  BAL: BAL_ECONOMY.monetary.baseline,
  RU: RU_ECONOMY.monetary.baseline,
  FR: FR_ECONOMY.monetary.baseline, // late-1970s French inflation
  IT: IT_ECONOMY.monetary.baseline, // late-1970s Italian inflation
  ES: ES_ECONOMY.monetary.baseline, // late-1970s Spanish transition inflation
  SE: SE_ECONOMY.monetary.baseline, // late-1970s Swedish inflation
  TR: TR_ECONOMY.monetary.baseline, // late-1970s Turkish crisis inflation
  GR: GR_ECONOMY.monetary.baseline, // late-1970s drachma inflation regime
  AT: AT_ECONOMY.monetary.baseline, // hard-schilling DM shadow policy
  FI: FI_ECONOMY.monetary.baseline, // late-1970s markka devaluation-cycle regime
  DD: DD_ECONOMY.monetary.baseline, // administered GDR planned-economy prices
  SCO: SCO_ECONOMY.monetary.baseline, // mirrors UK (sterling zone)
  WAL: WAL_ECONOMY.monetary.baseline, // mirrors UK (sterling zone)
  CA: CA_ECONOMY.monetary.baseline,
  QC: QC_ECONOMY.monetary.baseline, // mirrors Canada (Canadian-dollar zone)
  AB: AB_ECONOMY.monetary.baseline, // mirrors Canada (Canadian-dollar zone)
  RTX: RTX_ECONOMY.monetary.baseline, // mirrors the US (US-dollar zone)
  NEN: NEN_ECONOMY.monetary.baseline, // mirrors the US (US-dollar zone)
  RCA: RCA_ECONOMY.monetary.baseline, // mirrors the US (US-dollar zone)
  IN: IN_ECONOMY.monetary.baseline,
  AU: AU_ECONOMY.monetary.baseline,
  KR: KR_ECONOMY.monetary.baseline,
  TW: TW_ECONOMY.monetary.baseline,
  SA: SA_ECONOMY.monetary.baseline,
  IR: IR_ECONOMY.monetary.baseline,
  MX: MX_ECONOMY.monetary.baseline,
  ZA: ZA_ECONOMY.monetary.baseline,
  AR: AR_ECONOMY.monetary.baseline,
};

// ── FX Intervention (chair standing policy) ─────────────────────────────────

/** Scales synthetic volume per unit of breach distance. Tunable during playtest.
 *  A persistent 3% breach should burn a typical reserve pool in ~15–20 turns.
 *  Raised from 2,000 → 20,000,000 after forex revenue/transfer accumulation
 *  pushed real reserve pools into the billions. */
export const INTERVENTION_AGGRESSIVENESS = 20_000_000;

/** Turns a chair must wait between narrow/cancel actions. */
export const INTERVENTION_POLICY_COOLDOWN_TURNS = 3;

/** Infamy penalty for a single breach-cycle failure (reserves depleted or guardrail hit). */
export const INTERVENTION_FAILURE_INFAMY = 15;

/** Max fraction of annual federal revenue that can move from Treasury → FX reserve per turn. */
export const TREASURY_TRANSFER_MAX_PER_TURN_FRACTION = 0.005;

/** Max intervention audit-log entries retained per currency. */
export const INTERVENTION_HISTORY_MAX = 24;

/** Max treasury-transfer audit-log entries retained per central bank. */
export const TREASURY_TRANSFER_HISTORY_MAX = 50;
