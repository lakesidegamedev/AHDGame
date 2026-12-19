import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const EVENT_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Demand and output turns load live modifiers by kind and expiration.
  {
    collection: "countryModifiers",
    key: { kind: 1, expiresAtTurn: 1 },
    options: { name: "countryModifiers_kind_expiresAtTurn" },
  },
  // Pledge admission looks up an existing commitment for the crisis and sender.
  {
    collection: "crisisAidCommitments",
    key: { crisisId: 1, senderCountryId: 1 },
    options: { name: "crisisAidCommitments_crisis_sender_unique", unique: true, background: true },
  },
  // Each bill can back only one aid commitment.
  {
    collection: "crisisAidCommitments",
    key: { billId: 1 },
    options: { name: "crisisAidCommitments_billId_unique", unique: true, background: true },
  },
  // The turn sweeps pending aid and due penalty reversals.
  {
    collection: "crisisAidCommitments",
    key: { status: 1, approvalPenaltyExpiresTurn: 1 },
    options: { name: "crisisAidCommitments_status_penaltyExpiry", background: true },
  },
  // Event drivers load cooldowns for individual scopes and batches of characters.
  {
    collection: "eventCooldownLedger",
    key: { scope: 1, scopeId: 1 },
    options: { name: "eventCooldownLedger_scope_scopeId", background: true },
  },
  // Event admission checks for a pending event in the same scope.
  {
    collection: "eventInstances",
    key: { scope: 1, scopeId: 1, status: 1 },
    options: { name: "eventInstances_scope_scopeId_status", background: true },
  },
  // Pending events can expire by realtime or by turn.
  {
    collection: "eventInstances",
    key: { status: 1, expiresAtRealtimeMs: 1 },
    options: { name: "eventInstances_status_expiresAtRealtimeMs", background: true },
  },
  {
    collection: "eventInstances",
    key: { status: 1, expiresAtTurn: 1 },
    options: { name: "eventInstances_status_expiresAtTurn" },
  },
  // Active event views also look up the latest resolved or expired event.
  {
    collection: "eventInstances",
    key: { scope: 1, scopeId: 1, status: 1, resolvedAt: -1 },
    options: { name: "eventInstances_scope_scopeId_status_resolvedAt" },
  },
  // Admin character event history is ordered by offer time.
  {
    collection: "eventInstances",
    key: { scope: 1, scopeId: 1, offeredAt: -1 },
    options: { name: "eventInstances_scope_scopeId_offeredAt" },
  },
  // The service cost phase reads unexpired obligations for the current world.
  {
    collection: "refugeeReceptionHistory",
    key: { worldEpochId: 1, serviceEndTurn: 1, destinationCountryId: 1 },
    options: { name: "refugee_services_world_country_expiry" },
  },
  // Household demand looks back at recent fiscal stimulus actions.
  {
    collection: "financialCrisisFiscalActions",
    key: { response: 1, turn: 1 },
    options: { name: "financialCrisisFiscalActions_response_turn" },
  },
  // Legislative stimulus checks programs: active schedule scan, cooldown lookup, and idempotent bill enactment.
  {
    collection: "stimulusCheckPrograms",
    key: { status: 1, startTurn: 1, endTurn: 1 },
    options: { name: "stimulusCheckPrograms_status_window" },
  },
  {
    collection: "stimulusCheckPrograms",
    key: { countryId: 1, status: 1, endTurn: -1 },
    options: { name: "stimulusCheckPrograms_country_status_end" },
  },
  {
    collection: "stimulusCheckPrograms",
    key: { billId: 1 },
    options: { name: "stimulusCheckPrograms_billId_unique", unique: true },
  },
  {
    collection: "stimulusCheckPrograms",
    key: { "disbursements.turn": 1, countryId: 1 },
    options: { name: "stimulusCheckPrograms_disbursement_turn" },
  },
  // Prefer the expiry range so the alert feed sorts only current candidates.
  {
    collection: "globalAlerts",
    key: { expiresAtRealtimeMs: 1 },
    options: { name: "globalAlerts_expiresAtRealtimeMs" },
  },
  // Keep the news claim expiry index identical to the runtime installer.
  {
    collection: "sentNewsDedup",
    key: { sentAt: 1 },
    options: { name: "sentAt_1", expireAfterSeconds: 3600 },
  },
  // Diagnostic retention orders all reports; bootstrap checks select by mode and trigger.
  {
    collection: "seedDiagnostics",
    key: { ranAt: -1 },
    options: { name: "seedDiagnostics_ranAt" },
  },
  {
    collection: "seedDiagnostics",
    key: { mode: 1, trigger: 1, ranAt: -1 },
    options: { name: "seedDiagnostics_mode_trigger_ranAt" },
  },
];

export async function seedEventRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of EVENT_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
