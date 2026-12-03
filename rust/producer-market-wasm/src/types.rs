use crate::demand_curve::DemandCurveInput;
use crate::electricity::{ElectricityNetwork, GridMarketSummary};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketAccount {
    pub id: String,
    pub cash: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProducerOffer {
    pub id: String,
    pub account_id: String,
    pub commodity: String,
    pub book: String,
    pub units: f64,
    pub unit_price: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub internal_unit_price: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deliverable_units: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub country_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sell_outside_first: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuantityGroup {
    pub id: String,
    pub maximum_units: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpendGroup {
    pub id: String,
    pub maximum_spend: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseOrder {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub internal_accounting_site_id: Option<String>,
    pub account_id: String,
    pub commodity: String,
    pub book: String,
    pub units: f64,
    pub maximum_unit_price: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maximum_spend: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub whole_units: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supplier_offer_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contract_unit_price: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub store_routed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eligible_offer_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eligible_set_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quantity_group: Option<QuantityGroup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub country_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub demand_step: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_market: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_offer_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_cash_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spend_group: Option<SpendGroup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_country_first: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fair_share: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spill_books: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state_first_after_higher_priority: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridDeliveryReceipt {
    pub offer_id: String,
    pub dispatched_units: f64,
    pub path: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reserved_dispatched_units: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProducerFill {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid: Option<GridDeliveryReceipt>,
    pub order_id: String,
    pub kind: String, // "sale" | "internalTransfer"
    pub unit_price: f64,
    pub units: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reserved_units: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seller_country: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buyer_country: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seller_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_country: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spill_book: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_tier: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_outside_first: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supplier_offer_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supplier_set_index: Option<usize>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleProducerMarketInput {
    pub turn: i64,
    pub accounts: Vec<MarketAccount>,
    pub offers: Vec<ProducerOffer>,
    pub orders: Vec<PurchaseOrder>,
    #[serde(default)]
    pub eligible_offer_sets: Option<Vec<Vec<String>>>,
    #[serde(default)]
    pub electricity_network: Option<ElectricityNetwork>,
    #[serde(default)]
    pub blocked_account_pairs: Option<Vec<(String, Vec<String>)>>,
    #[serde(default)]
    pub pair_restriction_exempt_commodities: Option<Vec<String>>,
    #[serde(default)]
    pub track_country_books: Option<bool>,
    #[serde(default)]
    pub defer_whole_purchases_on_overdraft: Option<bool>,
    #[serde(default)]
    pub spillover_units_by_order: Option<IndexMap<String, f64>>,
    #[serde(default)]
    pub credit: Option<IndexMap<String, f64>>,
    #[serde(default)]
    pub own_sites_first: Option<bool>,
    #[serde(default)]
    pub market_first_accounts: Option<Vec<String>>,
    #[serde(default)]
    pub track_internal_deliveries: Option<bool>,
    #[serde(default, alias = "omitReceiptFills")]
    pub skip_trade_receipt_fills: Option<bool>,
    #[serde(default)]
    pub account_kinds: Option<IndexMap<String, String>>,
    #[serde(default)]
    pub carried_stock_by_book: Option<IndexMap<String, f64>>,
    #[serde(default)]
    pub household_budgets: Option<IndexMap<String, f64>>,
    #[serde(default)]
    pub demand_curve: Option<DemandCurveInput>,
    #[serde(default)]
    pub import_tariffs: Option<IndexMap<String, f64>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferResult {
    pub id: String,
    pub offered_units: f64,
    pub sold_units: f64,
    pub internal_delivered_units: f64,
    pub delivered_units: f64,
    pub revenue: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub internal_value: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderResult {
    pub id: String,
    pub requested_units: f64,
    pub delivered_units: f64,
    pub cost: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub internal_cost: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub internal_delivered_units: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InternalDelivery {
    pub offer_id: String,
    pub order_id: String,
    pub units: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceRow {
    pub commodity: String,
    pub book: String,
    pub units: f64,
    pub value: f64,
    pub unit_price: f64,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitsByKind {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub producer: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub household: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wide: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub other: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FundedCountryBookRow {
    pub country_id: String,
    pub commodity: String,
    pub supply: f64,
    pub demand: f64,
    pub imports: f64,
    pub exports: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requested: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub funded: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filled: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spillover_requested: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supply_by: Option<UnitsByKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub demand_by: Option<UnitsByKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requested_by: Option<UnitsByKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filled_by: Option<UnitsByKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub carried_stock: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FundedRegionalBookRow {
    pub state_id: String,
    pub commodity: String,
    pub funded: f64,
    pub filled: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProducerTradeReceiptOut {
    pub turn: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_account_pairs: Option<Vec<(String, Vec<String>)>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pair_restriction_exempt_commodities: Option<Vec<String>>,
    pub fills: Vec<ProducerFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supplier_offer_sets: Option<Vec<Vec<String>>>,
    pub trade_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProducerMarketResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub electricity: Option<GridMarketSummary>,
    pub accounts: Vec<MarketAccount>,
    pub trade_receipt: ProducerTradeReceiptOut,
    pub offers: Vec<OfferResult>,
    pub orders: Vec<OrderResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub internal_deliveries: Option<Vec<InternalDelivery>>,
    pub prices: Vec<PriceRow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub country_books: Option<Vec<FundedCountryBookRow>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regional_books: Option<Vec<FundedRegionalBookRow>>,
}
