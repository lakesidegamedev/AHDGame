/**
 * CI balance regression gate for the AHDGame Econometrics Lab.
 *
 * Usage:
 *   npm run audit:economist:gate
 *   npm run audit:economist:gate -- --year=2027 --max-fails=0 --max-dead-levers=0
 */

import {
  runAppropriationsDeliveryAudit,
  runCorporateMarginShockAudit,
  runVoterApprovalRoiAudit,
} from "@/lib/econometrics/rules/approvalAndMarginsAudit";
import { runPoliticalLawRoiAudit } from "@/lib/econometrics/rules/catalogAudit";
import {
  runComparativeEffectiveness,
  runEconomistSuite,
} from "@/lib/econometrics/rules/comparativeEffectiveness";
import { runSpendingElasticityAudit } from "@/lib/econometrics/rules/spendingElasticity";
import { runTaxLafferAudit } from "@/lib/econometrics/rules/taxLafferAudit";
import { evaluateBalanceGate } from "@/lib/econometrics/rules/whatIfAndPortfolio";
import { loadSeedFiscalBases } from "./econometrics/seedFiscalBases";

const args = process.argv.slice(2);
const getNum = (name: string, fallback: number): number => {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  const parsed = hit ? Number.parseInt(hit.slice(prefix.length), 10) : fallback;
  return Number.isFinite(parsed) ? parsed : fallback;
};

function main(): void {
  const year = getNum("year", 2027);
  const turns = getNum("turns", 240);
  const maxFails = getNum("max-fails", 0);
  const maxDirectDeadLevers = getNum("max-dead-levers", 0);

  const loaded = loadSeedFiscalBases(year);
  const countries = loaded.map((c) => ({ countryId: c.countryId, base: c.base }));
  const countryIds = loaded.map((c) => c.countryId);

  const lawReport = runPoliticalLawRoiAudit({ countries, year });
  const spendReport = runSpendingElasticityAudit({ turns });
  const taxReport = runTaxLafferAudit({ countries: countryIds, year });
  const approvalReport = runVoterApprovalRoiAudit(countries, year);
  const marginReport = runCorporateMarginShockAudit(year);
  const deliveryReport = runAppropriationsDeliveryAudit();
  const comparativeReport = runComparativeEffectiveness(spendReport);
  const suiteReport = runEconomistSuite({
    lawReport,
    spendReport,
    taxReport,
    approvalReport,
    marginReport,
    deliveryReport,
    comparativeReport,
  });

  const gate = evaluateBalanceGate(suiteReport, { maxFails, maxDirectDeadLevers });
  console.log(
    `Balance Gate (${year}): ${gate.passed ? "PASS" : "FAIL"} | scorecard=${suiteReport.counts.pass}P/${suiteReport.counts.warn}W/${gate.failCount}F | directDeadLevers=${gate.directDeadLeverCount}`
  );
  if (!gate.passed) {
    for (const reason of gate.reasons) console.error(`  - ${reason}`);
    process.exitCode = 1;
  }
}

main();
