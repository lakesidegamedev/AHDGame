/**
 * What must hold, and what is worth a look, across the whole game.
 *
 * Every check is one SELECT returning the rows that break it. "wrong" can never be
 * right in a healthy world. "look" is unusual and can have a good reason.
 * To teach the scanner something, add an entry here.
 */
export type Area = "economy" | "money" | "politics" | "war" | "health" | "exploits";

export interface Check {
  id: string;
  area: Area;
  kind: "wrong" | "look";
  /** What a finding means, in plain words. */
  says: string;
  sql: string;
}

const NOW = "(SELECT max(turn) FROM goods)";
const day = 24;

export const CHECKS: readonly Check[] = [
  {
    id: "households-starved",
    area: "economy",
    kind: "look",
    says: "Households in this country got under 70% of what they ordered over the last day, by value",
    sql: `SELECT country, round(sum(household_filled*price)/sum(household_requested*price),3) AS got
      FROM goods WHERE turn > ${NOW}-${day} AND household_requested > 0 AND price > 0
      GROUP BY country HAVING got < 0.7 ORDER BY got`,
  },
  {
    id: "good-short",
    area: "economy",
    kind: "look",
    says: "Under 85% of all orders for this good were filled over the last day",
    sql: `SELECT good, round(sum(filled)/sum(requested),3) AS got FROM goods
      WHERE turn > ${NOW}-${day} AND requested > 0 GROUP BY good HAVING got < 0.85 ORDER BY got`,
  },
  {
    id: "price-ran-away",
    area: "economy",
    kind: "look",
    says: "This price more than doubled or halved in one day",
    sql: `WITH p AS (SELECT good, turn, max(price) AS price FROM goods WHERE price > 0 GROUP BY ALL)
      SELECT a.good, round(b.price,2) AS before, round(a.price,2) AS after FROM p a JOIN p b
      ON a.good=b.good AND a.turn=${NOW} AND b.turn=${NOW}-${day}
      WHERE a.price > 2*b.price OR a.price < b.price/2`,
  },
  {
    id: "one-country-supplier",
    area: "economy",
    kind: "look",
    says: "One country makes over 95% of this good, so a trade ban there cuts everyone off",
    sql: `WITH s AS (SELECT good, country, sum(supply) AS made FROM goods
      WHERE turn > ${NOW}-${day} GROUP BY ALL)
      SELECT good, arg_max(country, made) AS country, round(max(made)/sum(made),3) AS share
      FROM s GROUP BY good HAVING sum(made) > 0 AND max(made)/sum(made) > 0.95`,
  },
  {
    id: "company-dominates",
    area: "economy",
    kind: "look",
    says: "One company takes over 20% of all company revenue",
    sql: `WITH f AS (SELECT firm, avg(revenue/fxRateAtWrite) AS revenue FROM firms
      WHERE turn > ${NOW}-${day} AND fxRateAtWrite > 0 GROUP BY firm)
      SELECT firm, round(revenue/(SELECT sum(revenue) FROM f),3) AS share FROM f
      WHERE revenue > 0.2*(SELECT sum(revenue) FROM f)`,
  },
  {
    id: "negative-goods",
    area: "economy",
    kind: "wrong",
    says: "A quantity of goods or a price is below zero",
    sql: `SELECT turn, country, good, supply, requested, filled, price FROM goods
      WHERE turn > ${NOW}-${day} AND (supply < 0 OR requested < 0 OR filled < 0 OR price < 0)`,
  },
  {
    id: "delivered-more-than-ordered",
    area: "economy",
    kind: "wrong",
    says: "More was delivered than was ordered",
    sql: `SELECT turn, country, good, requested, filled FROM goods
      WHERE turn > ${NOW}-${day} AND filled > requested*1.001 + 1`,
  },
  {
    id: "sector-without-company",
    area: "economy",
    kind: "wrong",
    says: "A company's operation belongs to a company that no longer exists",
    sql: `SELECT s.id, s.corporationId, s.sectorType, s.countryId FROM corporateSectors s
      LEFT JOIN corporations c ON c.id=s.corporationId
      WHERE s.corporationId IS NOT NULL AND c.id IS NULL`,
  },
  {
    id: "resource-over-granted",
    area: "economy",
    kind: "look",
    says: "Active extraction contracts add up to more than all of a region's resource",
    sql: `SELECT stateId, resource, round(sum(share),3) AS granted, count(*) AS contracts
      FROM extractionContracts WHERE status='active' GROUP BY ALL HAVING granted > 1.001
      ORDER BY granted DESC`,
  },
  {
    id: "extraction-expired-active",
    area: "economy",
    kind: "wrong",
    says: "An extraction contract is still active after its last turn",
    sql: `SELECT id, stateId, resource, expiresTurn FROM extractionContracts
      WHERE status='active' AND expiresTurn < ${NOW}-1`,
  },
  {
    id: "supply-deal-expired-active",
    area: "economy",
    kind: "wrong",
    says: "A supply deal is still active after it expired",
    sql: `SELECT id, commodity, expiresAtTurn FROM supplyAgreements
      WHERE status='active' AND expiresAtTurn < ${NOW}-1`,
  },
  {
    id: "survey-overdue",
    area: "economy",
    kind: "wrong",
    says: "A mineral survey should have finished and has not",
    sql: `SELECT id, stateId, resource, completesTurn FROM prospectingSurveys
      WHERE status='active' AND completesTurn < ${NOW}-1`,
  },
  {
    id: "inflation-swing",
    area: "money",
    kind: "look",
    says: "Inflation moved 5 points or more within about four turns, in the last two days",
    sql: `WITH m AS (SELECT country, turn, macro_inflationRate AS rate,
      lag(macro_inflationRate) OVER (PARTITION BY country ORDER BY turn) AS before
      FROM countryTurnTelemetry)
      SELECT country, turn, round(before,2) AS before, round(rate,2) AS after FROM m
      WHERE abs(rate-before) >= 5 AND turn > ${NOW}-48 ORDER BY abs(rate-before) DESC`,
  },
  {
    id: "inflation-everywhere",
    area: "money",
    kind: "look",
    says: "Inflation rose over 3 points within 12 turns in most countries at once, which points at the rules and not at any one country",
    sql: `WITH m AS (SELECT country, turn, macro_inflationRate AS rate,
      lag(macro_inflationRate, 3) OVER (PARTITION BY country ORDER BY turn) AS before
      FROM countryTurnTelemetry)
      SELECT turn, count(*) FILTER (rate-before > 3) AS rising, count(*) AS countries FROM m
      WHERE before IS NOT NULL AND turn > ${NOW}-48
      GROUP BY turn HAVING rising > countries/2 ORDER BY turn`,
  },
  {
    id: "inflation-far-from-target",
    area: "money",
    kind: "look",
    says: "Inflation is more than 10 points from its target",
    sql: `SELECT country, turn, macro_inflationRate AS rate, macro_targetInflation AS target
      FROM countryTurnTelemetry WHERE turn=(SELECT max(turn) FROM countryTurnTelemetry)
      AND abs(macro_inflationRate-macro_targetInflation) > 10`,
  },
  {
    id: "money-growth-jump",
    area: "money",
    kind: "look",
    says: "A currency's yearly money growth reads over 100% or under -50%, which is usually a counting fault",
    sql: `SELECT turn, currencyCode, round(annualizedM2GrowthPct,1) AS growth
      FROM moneySupplySnapshots WHERE turn > ${NOW}-${day}
      AND (annualizedM2GrowthPct > 100 OR annualizedM2GrowthPct < -50)`,
  },
  {
    id: "currency-jump",
    area: "money",
    kind: "look",
    says: "A currency moved over 15% within about four turns, in the last two days",
    sql: `WITH m AS (SELECT DISTINCT currencyCode, turn, monetary_exchangeRate AS rate
      FROM countryTurnTelemetry WHERE turn > ${NOW}-48),
      l AS (SELECT *, lag(rate) OVER (PARTITION BY currencyCode ORDER BY turn) AS before FROM m)
      SELECT currencyCode, turn, before, rate FROM l WHERE before > 0 AND abs(rate/before-1) > 0.15`,
  },
  {
    id: "budget-does-not-add-up",
    area: "money",
    kind: "wrong",
    says: "Income less spending does not equal the stated surplus",
    sql: `SELECT country, turn, fiscal_revenueTotal, fiscal_spendingTotal, fiscal_surplus
      FROM countryTurnTelemetry WHERE turn > ${NOW}-48 AND
      abs(fiscal_revenueTotal-fiscal_spendingTotal-fiscal_surplus) > 0.001*abs(fiscal_revenueTotal)+1`,
  },
  {
    id: "loan-below-zero",
    area: "money",
    kind: "wrong",
    says: "A bank loan has less than nothing owed, or more owed than was lent",
    sql: `SELECT id, currency, principal, outstanding, status FROM bankLoans
      WHERE outstanding < -0.01 OR outstanding > principal*1.0001 + 1`,
  },
  {
    id: "loan-past-term",
    area: "money",
    kind: "look",
    says: "A loan in good standing is past its last turn and still owed",
    sql: `SELECT id, currency, outstanding, originatedTurn, termTurns FROM bankLoans
      WHERE status='current' AND outstanding > 1 AND originatedTurn+termTurns < ${NOW}-1`,
  },
  {
    id: "bond-not-repaid",
    area: "money",
    kind: "look",
    says: "A bond is past its last turn and still open, waiting for its last payment",
    sql: `SELECT id, issuerType, countryId, maturityTurn, totalIssued FROM bonds
      WHERE NOT coalesce(matured,false) AND NOT coalesce(defaulted,false)
      AND coalesce(restructureExtendedMaturityTurn, maturityTurn) < ${NOW}-1`,
  },
  {
    id: "bond-units",
    area: "money",
    kind: "wrong",
    says: "Units of a live bond held by everyone do not add up to the amount issued",
    sql: `SELECT id, issuerType, totalIssued, faceValue * (coalesce(publicFloat,0)
      + coalesce(holders_units_total,0) + coalesce(centralBankHoldings,0)) AS held
      FROM bonds WHERE NOT coalesce(matured,false) AND NOT coalesce(defaulted,false)
      AND abs(held-totalIssued) > faceValue`,
  },
  {
    id: "fund-units",
    area: "money",
    kind: "wrong",
    says: "Units of an index fund held by everyone do not add up to the units issued",
    sql: `SELECT f.id, f.unitSupply, sum(p.units) AS held FROM indexFunds f
      JOIN indexFundPositions p ON p.fundId=f.id WHERE f.status='active' GROUP BY ALL
      HAVING abs(held-f.unitSupply) > 0.001*f.unitSupply+1`,
  },
  {
    id: "savings-below-zero",
    area: "money",
    kind: "wrong",
    says: "A savings account is below zero",
    sql: "SELECT id, currency, balance FROM savingsAccounts WHERE balance < -0.01",
  },
  {
    id: "pool-below-zero",
    area: "money",
    kind: "wrong",
    says: "A bond or share market pool holds less than no cash",
    sql: `SELECT id, cashLocal FROM bondMarketPools WHERE cashLocal < -1
      UNION ALL SELECT id, cashLocal FROM equityMarketPools WHERE cashLocal < -1`,
  },
  {
    id: "books-unbalanced",
    area: "money",
    kind: "wrong",
    says: "The game's own books did not balance on this turn",
    sql: `SELECT turn, trialBalance_unbalancedCount FROM ledgerReconciliations
      WHERE turn > ${NOW}-${day} AND trialBalance_status <> 'green'`,
  },
  {
    id: "money-unexplained",
    area: "money",
    kind: "look",
    says: "The game's own money check disagrees with its ledger by more than usual for the last week",
    sql: `WITH r AS (SELECT turn, stockVsFlow_byKind_absDivergence_total AS gap FROM ledgerReconciliations)
      SELECT turn, round(gap) AS gap FROM r WHERE turn > ${NOW}-${day}
      AND gap > 3*(SELECT median(gap) FROM r WHERE turn BETWEEN ${NOW}-168 AND ${NOW}-${day})`,
  },
  {
    id: "vote-shares",
    area: "politics",
    kind: "wrong",
    says: "Vote shares in a decided race do not add up to 100%",
    sql: `SELECT race, turn, sum(share) AS total FROM candidates GROUP BY ALL
      HAVING abs(total-1) > 0.001`,
  },
  {
    id: "election-overdue",
    area: "politics",
    kind: "wrong",
    says: "An election should have been decided and has not",
    sql: `SELECT id, countryId, electionType, endTurn FROM elections
      WHERE status='active' AND endTurn < ${NOW}-2`,
  },
  {
    id: "election-empty",
    area: "politics",
    kind: "look",
    says: "An election ends within a day and nobody is standing",
    sql: `SELECT e.id, e.countryId, e.electionType, e.state, e.endTurn FROM elections e
      LEFT JOIN electionCandidates c ON c.electionId=e.id AND c.status='active'
      WHERE e.status='active' AND e.endTurn BETWEEN ${NOW} AND ${NOW}+${day}
      GROUP BY ALL HAVING count(c.id)=0`,
  },
  {
    id: "one-sided-races",
    area: "politics",
    kind: "look",
    says: "Over half of this country's races in the last two days had a single candidate",
    sql: `WITH r AS (SELECT DISTINCT race, country, field FROM candidates WHERE turn > ${NOW}-48)
      SELECT country, count(*) AS races, round(avg((field<=1)::int),3) AS alone FROM r
      GROUP BY country HAVING races >= 5 AND alone > 0.5`,
  },
  {
    id: "office-holder-missing",
    area: "politics",
    kind: "wrong",
    says: "An AI politician holds an office but no longer exists or has retired",
    sql: `SELECT o.id, o.officeType, o.countryId, o.nppId FROM electedOfficials o
      LEFT JOIN npps n ON n.id=o.nppId
      WHERE o.nppId IS NOT NULL AND (n.id IS NULL OR n.retiredAt IS NOT NULL)`,
  },
  {
    id: "pressure-never-felt",
    area: "politics",
    kind: "look",
    says: "One of the pressures on AI politicians' votes is zero in every single vote",
    sql: `SELECT * FROM (SELECT 'district' AS pressure, count(*) AS votes, max(abs(district)) AS most FROM legislature
      UNION ALL SELECT 'donors', count(*), max(abs(donors)) FROM legislature
      UNION ALL SELECT 'whip', count(*), max(abs(whip)) FROM legislature
      UNION ALL SELECT 'ideology', count(*), max(abs(ideology)) FROM legislature) WHERE most = 0`,
  },
  {
    id: "bill-stuck",
    area: "politics",
    kind: "wrong",
    says: "Voting on a bill should have ended and has not",
    sql: `SELECT id, countryId, status, votingEndsOnTurn FROM bills
      WHERE status IN ('active','active_other') AND votingEndsOnTurn < ${NOW}-2`,
  },
  {
    id: "approval-range",
    area: "politics",
    kind: "wrong",
    says: "An approval rating is outside 0 to 100",
    sql: `SELECT id, approvalRating FROM governmentApprovals WHERE approvalRating NOT BETWEEN 0 AND 100
      UNION ALL SELECT id, approvalRating FROM stateApprovalHistory WHERE approvalRating NOT BETWEEN 0 AND 100`,
  },
  {
    id: "party-in-debt",
    area: "politics",
    kind: "wrong",
    says: "A party's treasury is below zero",
    sql: "SELECT id, countryId, treasury FROM politicalParties WHERE treasury < -1",
  },
  {
    id: "population-parts",
    area: "politics",
    kind: "wrong",
    says: "A region has more voters or workers than people",
    sql: `SELECT id, population, votingEligiblePopulation, workingAgePopulation FROM states
      WHERE votingEligiblePopulation > population OR workingAgePopulation > population`,
  },
  {
    id: "unit-figures",
    area: "war",
    kind: "wrong",
    says: "A military unit's strength, readiness or supply is outside its possible range",
    sql: `SELECT id, countryId, personnel, readiness, integrity, supply FROM militaryUnits
      WHERE personnel < 0 OR readiness NOT BETWEEN 0 AND 100 OR integrity NOT BETWEEN 0 AND 100
      OR supply NOT BETWEEN 0 AND 100`,
  },
  {
    id: "stock-below-zero",
    area: "war",
    kind: "wrong",
    says: "A country's arsenal, manpower or warheads are below zero",
    sql: `SELECT countryId, 'arsenal' AS what FROM nationalArsenal WHERE
      least(stock_air,stock_naval,stock_ground,stock_space,stock_marine,stock_rocket) < 0
      UNION ALL SELECT countryId, 'manpower' FROM nationalManpower WHERE pool < 0
      UNION ALL SELECT id, 'warheads' FROM nuclearPrograms WHERE warheads < 0`,
  },
  {
    id: "conflict-stalled",
    area: "war",
    kind: "wrong",
    says: "An active conflict has stopped being updated",
    sql: `SELECT id, defKey, lastProcessedTurn FROM livingConflicts
      WHERE status='active' AND lastProcessedTurn < ${NOW}-3`,
  },
  {
    id: "forces-never-differ",
    area: "war",
    kind: "look",
    says: "Every military unit has the same value, so this figure is not doing anything",
    sql: `SELECT * FROM (SELECT 'integrity' AS figure, min(integrity) AS low, max(integrity) AS high FROM militaryUnits
      UNION ALL SELECT 'supply', min(supply), max(supply) FROM militaryUnits
      UNION ALL SELECT 'veterancy', min(vet), max(vet) FROM militaryUnits
      UNION ALL SELECT 'experience', min(xp), max(xp) FROM militaryUnits) WHERE low = high`,
  },
  {
    id: "defence-contract",
    area: "war",
    kind: "wrong",
    says: "A defence contract delivered more than was ordered, or is long overdue",
    sql: `SELECT id, countryId, lotsOrdered, lotsDelivered, dueTurn, status FROM defenceContracts
      WHERE lotsDelivered > lotsOrdered OR (status='active' AND dueTurn < ${NOW}-48)`,
  },
  {
    id: "crisis-overdue",
    area: "war",
    kind: "wrong",
    says: "A crisis is still active after its last turn",
    sql: `SELECT id, scope, startTurn, durationTurns FROM crises
      WHERE status='active' AND durationTurns > 0 AND startTurn+durationTurns < ${NOW}-2`,
  },
  {
    id: "turn-steps-failed",
    area: "health",
    kind: "wrong",
    says: "A recent turn finished with failed or skipped steps",
    sql: `SELECT turn, failedPhases_count AS failed, abortedPhases_count AS aborted FROM turnLogs
      WHERE turn > ${NOW}-48 AND (failedPhases_count > 0 OR abortedPhases_count > 0) ORDER BY turn`,
  },
  {
    id: "turn-slow",
    area: "health",
    kind: "look",
    says: "A turn in the last day took over 15 minutes",
    sql: `SELECT turn, round(durationMs/60000.0,1) AS minutes FROM turnLogs
      WHERE turn > ${NOW}-${day} AND durationMs > 900000`,
  },
  {
    id: "supply-deal-off-market",
    area: "exploits",
    kind: "look",
    says: "A running supply deal is priced at over twice or under half the market",
    sql: `SELECT a.id, a.commodity, round(a.lastContractUnitPrice/a.lastMarketUnitPrice,2) AS ratio,
      s.ceoId = b.ceoId AS sameBoss, a.lastDeliveredUnits FROM supplyAgreements a
      LEFT JOIN corporations s ON s.id=a.supplierCorpId LEFT JOIN corporations b ON b.id=a.buyerCorpId
      WHERE a.status='active' AND a.lastMarketUnitPrice > 0 AND a.lastDeliveryTurn >= ${NOW}-${day}
      AND (ratio > 2 OR ratio < 0.5) ORDER BY abs(ln(greatest(ratio,0.001))) DESC`,
  },
  {
    id: "share-price-detached",
    area: "exploits",
    kind: "look",
    says: "Shares trade at over five times, or under a fifth of, what the company is worth",
    sql: `SELECT id, countryId, round(sharePrice/fundamentalSharePrice,2) AS ratio FROM corporations
      WHERE NOT coalesce(isPrivate,false) AND sharePrice > 0 AND fundamentalSharePrice > 0
      AND (ratio > 5 OR ratio < 0.2) ORDER BY abs(ln(greatest(ratio,0.001))) DESC`,
  },
  {
    id: "worth-less-than-its-shares",
    area: "exploits",
    kind: "look",
    says: "A company trades for less than the shares it owns in others. Check its debts, then whether a buyer gets them cheaply",
    sql: `WITH worth AS (SELECT firm, marketCap/fxRateAtWrite AS cap FROM firms
      WHERE turn=(SELECT max(turn) FROM firms) AND marketCap > 0 AND fxRateAtWrite > 0),
      held AS (SELECT s.holder AS firm, sum(s.ofCompany*w.cap) AS held FROM shareholders s
        JOIN worth w ON w.firm=s.firm WHERE s.holderKind='company' AND s.holder<>s.firm GROUP BY ALL)
      SELECT h.firm AS id, c.countryId, round(w.cap) AS marketValue, round(h.held) AS sharesOwned,
      round(w.cap/h.held,2) AS ratio FROM held h JOIN worth w USING (firm)
      JOIN corporations c ON c.id=h.firm
      WHERE NOT coalesce(c.isPrivate,false) AND h.held > w.cap ORDER BY h.held-w.cap DESC`,
  },
  {
    id: "defence-overpaid",
    area: "exploits",
    kind: "wrong",
    says: "A defence contract has been paid more than its delivered lots are worth",
    sql: `SELECT id, countryId, lotsDelivered, pricePerLot, amountPaid FROM defenceContracts
      WHERE amountPaid > lotsDelivered*pricePerLot*1.001 + 1`,
  },
  {
    id: "income-explosion",
    area: "exploits",
    kind: "look",
    says: "A sizeable company earns over ten times what it did a day ago",
    sql: `WITH f AS (SELECT firm, turn, sum(income) AS income FROM firms
      WHERE turn IN (${NOW}, ${NOW}-${day}) GROUP BY ALL),
      size AS (SELECT median(income) AS usual FROM f WHERE turn=${NOW} AND income > 0)
      SELECT a.firm, round(b.income,0) AS before, round(a.income,0) AS after FROM f a JOIN f b
      ON a.firm=b.firm AND a.turn=${NOW} AND b.turn=${NOW}-${day}
      WHERE b.income > 0 AND a.income > 10*b.income AND a.income > (SELECT usual FROM size)
      ORDER BY a.income DESC`,
  },
];
