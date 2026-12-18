import type {
  ShareTradeHistory,
  ShareTradeKind,
  ShareTradeParty,
} from "@/lib/db/types/shareTradeHistory";
import type { CurrencyCode } from "@/lib/constants/currencies";

export const DEFAULT_FINANCIAL_DISCLOSURE_DELAY_TURNS = 0;

export type DisclosureSubjectKind = "character" | "npp";

export type DisclosureTradeDirection = "buy" | "sell";

export interface DisclosedHoldingItem {
  corporationId: string;
  sequentialId?: number;
  corporationName: string;
  tickerSymbol?: string | null;
  sectorType?: string;
  shares: number;
  ownershipPercent: number;
  sharePriceLocal: number;
  currencyCode: CurrencyCode | null;
  valueAnchor: number;
  isPrivate: boolean;
  isNationalized: boolean;
}

export interface DisclosedTradeItem {
  id: string;
  corporationId: string;
  corporationSequentialId?: number;
  corporationName: string;
  tickerSymbol?: string | null;
  kind: ShareTradeKind;
  direction: DisclosureTradeDirection;
  shares: number;
  pricePerShareAnchor: number;
  totalAnchor: number;
  corpCurrencyCode?: CurrencyCode;
  turn: number;
  createdAt: string;
  counterpartyName: string;
  note?: string;
}

export interface PublicFinancialDisclosuresResult {
  subjectKind: DisclosureSubjectKind;
  subjectId: string;
  currentTurn: number;
  disclosureDelayTurns: number;
  disclosedThroughTurn: number;
  pendingDelayedCount: number;
  totalDisclosedHoldingsValueAnchor: number;
  holdings: DisclosedHoldingItem[];
  trades: DisclosedTradeItem[];
  tradeHistorySupported: boolean;
}

export interface DisclosureDelayConfigSource {
  financialDisclosureDelayTurns?: number;
  financialDisclosureDelayTurnsByCountry?: Partial<Record<string, number>>;
}

function normalizeNonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.floor(value);
  return rounded >= 0 ? rounded : 0;
}

/**
 * Resolves the public disclosure reporting lag in turns for a country.
 * Defaults to 0 (immediate disclosure) when unconfigured so players can
 * investigate trades right away while preserving a clean legislative/config hook.
 */
export function resolveFinancialDisclosureDelayTurns(input: {
  countryId?: string | null;
  gameConfig?: DisclosureDelayConfigSource | null;
  overrideDelayTurns?: number;
}): number {
  const explicit = normalizeNonNegativeInt(input.overrideDelayTurns);
  if (explicit !== null) return explicit;

  const countryDelay = input.countryId
    ? normalizeNonNegativeInt(
        input.gameConfig?.financialDisclosureDelayTurnsByCountry?.[input.countryId]
      )
    : null;
  if (countryDelay !== null) return countryDelay;

  const globalDelay = normalizeNonNegativeInt(input.gameConfig?.financialDisclosureDelayTurns);
  if (globalDelay !== null) return globalDelay;

  return DEFAULT_FINANCIAL_DISCLOSURE_DELAY_TURNS;
}

/**
 * Returns true when a trade executed on `tradeTurn` is old enough to be
 * shown in public financial disclosures at `currentTurn`.
 */
export function isTradeDisclosedAtTurn(
  tradeTurn: number,
  currentTurn: number,
  delayTurns: number
): boolean {
  if (delayTurns <= 0) return true;
  if (!Number.isFinite(tradeTurn) || !Number.isFinite(currentTurn)) return false;
  return tradeTurn <= currentTurn - delayTurns;
}

function matchesCharacterParty(party: ShareTradeParty | null, characterId: string): boolean {
  if (!party) return false;
  if (party.characterId && party.characterId.toString() === characterId) return true;
  if (party.imperialCharacterId && party.imperialCharacterId.toString() === characterId) {
    return true;
  }
  return false;
}

export interface CorporationMetaLookupEntry {
  sequentialId?: number;
  name: string;
  tickerSymbol?: string | null;
}

/**
 * Filters raw `shareTradeHistory` documents for a subject character, applies
 * any configured turn disclosure delay, and returns newest-first disclosed items
 * plus a count of trades still inside the reporting delay window.
 */
export function buildDisclosedShareTrades(input: {
  rows: readonly ShareTradeHistory[];
  characterId: string;
  currentTurn: number;
  delayTurns: number;
  corpMetaById: ReadonlyMap<string, CorporationMetaLookupEntry>;
  limit?: number;
}): {
  trades: DisclosedTradeItem[];
  pendingDelayedCount: number;
  disclosedThroughTurn: number;
} {
  const { rows, characterId, currentTurn, delayTurns, corpMetaById } = input;
  const limit = Math.max(1, input.limit ?? 50);
  const disclosedThroughTurn = delayTurns > 0 ? Math.max(0, currentTurn - delayTurns) : currentTurn;

  const sorted = [...rows].sort(
    (a, b) => b.turn - a.turn || b.createdAt.getTime() - a.createdAt.getTime()
  );

  const trades: DisclosedTradeItem[] = [];
  let pendingDelayedCount = 0;

  for (const row of sorted) {
    if (row.kind === "stock_split" || row.kind === "reverse_split") continue;
    if (!Number.isFinite(row.shares) || row.shares <= 0) continue;

    const received = matchesCharacterParty(row.to, characterId);
    const released = matchesCharacterParty(row.from, characterId);
    if (received === released) continue;

    if (!isTradeDisclosedAtTurn(row.turn, currentTurn, delayTurns)) {
      pendingDelayedCount += 1;
      continue;
    }

    if (trades.length >= limit) continue;

    const corpId = row.corporationId.toString();
    const meta = corpMetaById.get(corpId);
    const counterparty = received ? row.from?.name : row.to?.name;

    trades.push({
      id: row._id.toString(),
      corporationId: corpId,
      corporationSequentialId: meta?.sequentialId,
      corporationName: meta?.name ?? "Unknown Corporation",
      tickerSymbol: meta?.tickerSymbol ?? null,
      kind: row.kind,
      direction: received ? "buy" : "sell",
      shares: row.shares,
      pricePerShareAnchor: Number.isFinite(row.pricePerShareAnchor) ? row.pricePerShareAnchor : 0,
      totalAnchor: Number.isFinite(row.totalAnchor) ? row.totalAnchor : 0,
      corpCurrencyCode: row.corpCurrencyCode,
      turn: row.turn,
      createdAt: row.createdAt.toISOString(),
      counterpartyName: counterparty ?? "Public float",
      ...(row.note ? { note: row.note } : {}),
    });
  }

  return {
    trades,
    pendingDelayedCount,
    disclosedThroughTurn,
  };
}

/**
 * Sorts disclosed corporate shareholdings from largest anchor value to smallest,
 * breaking ties alphabetically by corporation name.
 */
export function sortDisclosedHoldings(
  holdings: readonly DisclosedHoldingItem[]
): DisclosedHoldingItem[] {
  return [...holdings].sort(
    (a, b) => b.valueAnchor - a.valueAnchor || a.corporationName.localeCompare(b.corporationName)
  );
}
