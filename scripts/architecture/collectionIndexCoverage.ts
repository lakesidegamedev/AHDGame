/** New world collections need a bootstrap index plan or a reviewed primary-key policy. */
export const PRIMARY_KEY_INDEX_POLICIES: Readonly<Record<string, string>> = {
  cppccChairElections: "One chair election singleton, read and updated by the current _id.",
  federationArchivedPoliticalRows:
    "Append-only political archives use application, source collection and original row in _id. There are no application readers.",
  federationArchivedPublicCorporations:
    "Corporation snapshots are written and read by the application/corporation _id, with an application guard.",
  federationCustodyRecords:
    "Custody assignments are inserted by application/asset _id. There are no application readers.",
  federationFacilityPaymentTurns:
    "Each facility payment receipt is inserted and replayed by its application/turn _id.",
  federationPrivateFirmHolds:
    "Headquarters relocation reads and updates firm holds by application/corporation _id; conversion guards apply to that row.",
  federationPublicCorporationRebases:
    "Rebase receipts are inserted by application/corporation _id. There are no application readers.",
  federationPublicationPreparations:
    "The publication summary is upserted and recovered by application _id; prepared status is a guard on that row.",
  federationRelocations:
    "Individual relocations are read and written by application/subject _id, and publication verifies the exact ids it wrote.",
  federationResidentHolds:
    "Home selection reads and updates resident holds by application/character _id.",
  federationSettlementIntents:
    "Each staged intent is read and upserted by the settlement revision _id. Status guards apply to that row.",
  hu1991AssemblyOfficeArchives:
    "Departing officials are archived with receipt/official _ids and list replacements archive by replacement receipt. There are no application readers.",
  hu1994ElectoralProposals:
    "One threshold proposal is read and updated by fixed _id, with status and revision guards.",
  hu2011AssemblyOfficeArchives:
    "Departing officials are archived with receipt/official _ids. There are no application readers.",
  hu2011ElectoralProposals:
    "One electoral system proposal is read and updated by fixed _id, with status and revision guards.",
  npcscChairElections: "One chair election singleton, read and updated by the current _id.",
  resetLawEnactmentReceipts:
    "Law enactment inserts and replays one receipt by its deterministic bill receipt _id.",
  ro1992ElectoralProposals:
    "One parliament proposal is read and updated by fixed _id, with status and revision guards.",
  russianAssemblyOfficeArchives:
    "Departing officials are archived with seating/official _ids. There are no application readers.",
  russianCouncilCompositionSeatings:
    "Seatings are inserted by receipt _id and read through the current mandate's receipt _id.",
  russianDumaConvocations:
    "Each convocation is written and read by the root cohort encoded in its _id.",
  russianDumaLawProposals:
    "One Duma electoral law proposal is read and updated by fixed _id, with status and revision guards.",
  russianDumaRepeatOpenings:
    "Repeat openings are inserted and read by root cohort/generation _id; resolution batches the exact opening ids.",
  depositInsuranceFunds:
    "One fund per currency, loaded by currency _id or a bounded batch of currency ids.",
  investorRankingSnapshots: "One global ranking is overwritten and read by the global _id.",
  ledgerTurnoverByTurn:
    "One aggregate per turn, upserted by numeric turn _id and read by the requested set of turn ids.",
  macroMetricsHistory:
    "Each region or national scope stores its metric series in one document, upserted and queried by scope _id.",
  politicalMetricsHistory:
    "Country political history is an embedded series upserted and read by country _id.",
  politicalMetricsRegionHistory:
    "Regional political history is an embedded series upserted and read by region _id.",
  speakerVacateMotions:
    "One current Speaker vacancy motion is read and written by the current _id; status is a guard on that row.",
  stockExchangeSnapshots:
    "One snapshot per exchange, read and replaced by exchange _id; sidebar reads batch the requested exchange ids.",
  wealthListSnapshots:
    "One snapshot per exchange, read and replaced by exchange _id. Retention reads the bounded exchange roster and looks up historical floors in wealthListHistory.",
  bankCharterHistory:
    "Charter snapshots are append-only by ObjectId; dead-bank loan recovery and charter-epoch migration must read every archived charter. No filtered secondary query exists.",
  bankingLaws:
    "One banking law document per country, read and upserted by country _id; batch separation checks use a bounded $in of country ids.",
  bg1991ConstitutionalInitiatives:
    "Initiative signatures are read and upserted by revision/disposition _id; the two draft variants are loaded by a bounded $in of those ids.",
  bg1991ConstitutionalProposals:
    "Constitutional drafts are read and updated by fixed proposal _ids, with status/revision guards; the bill lifecycle reads a bounded $in of draft ids.",
  bgAssemblyOfficeArchives:
    "Departing ordinary-assembly officials are archived with receipt/official _ids inside the seating transaction; no application reads or secondary scans.",
  bgFoundingAssemblyOfficeArchives:
    "Departing founding-assembly officials are archived with receipt/official _ids inside seating and replacement transactions; no application reads or secondary scans.",
  bgOrdinaryElectionPlans:
    "One allocation receipt per ordinary election cycle, read and updated by the BG:ordinary:cycle _id.",
  bundestagspraesidentElections:
    "One current Bundestag president election, read and upserted by the current _id; status and vote predicates guard that singleton.",
  climateFeedbackState: "One world climate pressure singleton, read and upserted by the world _id.",
  coldWarTension:
    "One shared tension singleton, read and upserted by its fixed _id; event and value predicates guard concurrent writes to that document.",
  fundFloatSettlements:
    "Archived settlement proofs are upserted by settlement _id and recovered by that _id with a fundId ownership guard; no secondary scans.",
  bondMarketPools:
    "One pool per currency, keyed by currency _id. Lifecycle and accounting passes also read the entire bounded currency roster.",
  equityMarketPools:
    "One pool per currency, keyed by currency _id. Lifecycle and accounting passes also read the entire bounded currency roster.",
  policies:
    "The authored policy catalogue is upserted by policy _id. The game endpoint reads the entire catalogue and setup counts it.",
  speakerElections:
    "One current election keyed by _id. Status and ballot predicates guard reads and writes to that singleton.",
  electoratePriorityOverrides:
    "Preserved admin-authored content keyed by country:region:dimension:group _id. Each save/delete uses one _id; region pages read only the bounded $in list of that region's authored bucket ids. No secondary scans or indexes; MongoDB supplies the _id index on first write.",
  producerEconomyTurnChunks:
    "Immutable receipt chunks are written by SHA-256 _id and read only by the bounded list of hashes in one frozen turn manifest. Reset deletes all chunks; there are no secondary scans or TTL queries.",
  fundWritedownCompensationLedger: "Retired world receipts have no active secondary access path.",
  procurementRestrictions: "One restriction per country, read and updated by its country _id.",
  frontierRaces: "One document per programme race, read and written by its race _id.",
  vietnamEscalation: "One singleton, read and upserted by _id.",
  appliedWorldTransitions:
    "One receipt per authored rule, upserted by _id; the bounded rule roster is read once.",
  bankingTelemetry: "Turn number is the _id used for upsert and latest-turn ordering.",
  retiredCommodityArchive:
    "Write-once archive keyed by source collection and _id; game logic never reads it.",
  producerMarketShadows:
    "Telemetry: one summary per turn, upserted by its turn _id; game logic never reads it.",
  corporationTurnJournal:
    "Turn resume journal: a header per turn and plan chunks read by exact _id; only the last few turns are kept, so the prune scan is bounded.",
  producerPathClaims: "One claim per world and turn, inserted and read by its _id.",
  producerMarketOutcomes: "One document per world and turn, written and read by its _id.",
  producerMarketCompanyBooks:
    "One document per world, turn and good, written and read by its _id; only the last few turns are kept, so the prune scan is bounded.",
  producerHouseholdSource: "One document per world, written once and read by its _id.",
  producerWideEconomyBaseline: "One document per world, written once and read by its _id.",
  producerPublicCarry: "One document per world and turn, written and read by its _id.",
  producerOpenings: "One record per applied opening, written and read by its plan digest _id.",
  producerMarketShadowState:
    "Shadow-only carried books, upserted by run and turn _id; at most two documents per run are kept, so the predecessor scan is bounded.",
  acquisitionSettlements: "Settlement recovery and writes address the offer identity through _id.",
  ngChamberLeadershipElections: "One election per chamber role, read and written by _id.",
  nppOperatorDiagnostics:
    "Turn number is _id; only the bounded 48-turn retention scan uses another key.",
  capacityDecisionFunnels:
    "Turn number is _id; only the bounded 48-turn retention scan uses another key.",
  productAdvertisingClearing: "One pool per family and currency, read and upserted by _id.",
  productAdvertisingPayables:
    "Holds only owed payables, deleted once cleared; the clearing reads its family's small owed set.",
  productAdvertisingAllocations:
    "One frozen per-seller table per funded order, read once by the clearing that prices it; the payable and its table are deleted together.",
  productAdvertisingClearances: "Append-only receipts, inserted and looked up by payable _id.",
  turnWorkerControl:
    "One singleton (_id 'current'): the turn worker's heartbeat and the single open admin turn request, read and written by _id.",
  partyRenewalStates:
    "One document per country, read in one bounded $in by the renewal phase and by country _id in the party frontier; history lives inside it.",
  marketAdjustmentSignals:
    "One document per country, upserted and read by its country _id; the 12-point history lives inside it.",
  crisisAlertState:
    "One document per active crisis, read in one bounded $in by crisis id and upserted by that _id once a turn; no secondary scans.",
};

export function missingCollectionIndexPolicies(
  entries: readonly { name: string; category: string }[],
  plannedCollections: ReadonlySet<string>,
  legacyCollections: ReadonlySet<string>,
  policies: Readonly<Record<string, string>> = PRIMARY_KEY_INDEX_POLICIES
): string[] {
  return entries
    .filter(
      (entry) =>
        ["runtime", "reference"].includes(entry.category) &&
        !plannedCollections.has(entry.name) &&
        !legacyCollections.has(entry.name) &&
        !policies[entry.name]?.trim()
    )
    .map((entry) => entry.name)
    .sort();
}
