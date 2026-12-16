/* tslint:disable */
/* eslint-disable */

export class PreparedBinMarket {
    free(): void;
    [Symbol.dispose](): void;
    contract_pair_flows(): Float64Array;
    encode_last_output(): Uint8Array;
    constructor(u32s: Uint32Array, f64s: Float64Array);
    patch_cash(cash: Float64Array): void;
    patch_credit(idxs: Uint32Array, credit: Float64Array): void;
    patch_offers(idxs: Uint32Array, avail: Float64Array): void;
    patch_orders(idxs: Uint32Array, units: Float64Array, max_spend: Float64Array): void;
    patch_qty_groups(idxs: Uint32Array, max_units: Float64Array): void;
    patch_spend_groups(idxs: Uint32Array, max_spend: Float64Array): void;
    patch_spillover(units: Float64Array): void;
    read_compact_preview(): Float64Array;
    read_planning_outputs(): Float64Array;
    set_contract_pairs(pairs: Uint32Array): void;
    set_flags(hflags: number, whole_units_enabled: boolean): void;
    set_trade_flow_kinds(order_kinds: Uint32Array, kind_count: number): void;
    settle_compact_credit(seeded_fills: boolean): Float64Array;
    settle_compact_preview(seeded_fills: boolean): Float64Array;
    settle_credit(): Float64Array;
    settle_full(flags: number): Uint8Array;
    settle_planning(): Float64Array;
    settle_store(record_compact_fallback: boolean): Float64Array;
    trade_flow_summary(order_kinds: Uint32Array, kind_count: number): Float64Array;
    wide_seeded_fills(wide_book_ids: Uint32Array): Float64Array;
}

export function feasible_production_json(input_json: string): string;

export function feasible_production_sparse_bin(col_ptr: Uint32Array, row_idx: Uint32Array, vals: Float64Array, available: Float64Array, values: Float64Array, max_pivots: number): Float64Array;

export function settle_producer_market_bin(u32s: Uint32Array, f64s: Float64Array): Uint8Array;

export function settle_producer_market_json(input_json: string): string;
