/** The live world's current records as flat tables, one per collection. Read only. */
import { execFile } from "node:child_process";
import { createWriteStream, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGzip } from "node:zlib";
import type { Db } from "mongodb";
import { flatten } from "./rules/flattenRules";
import { folder, writeJson } from "./store";

/** Only what is named here is ever read. Accounts, messages, ballots and moderation never are. */
export const GAME_TABLES: Record<string, readonly string[]> = {
  politics: [
    "elections",
    "electionCandidates",
    "bills",
    "billWhips",
    "stateBills",
    "enactedLaws",
    "npps",
    "characters",
    "seats",
    "electedOfficials",
    "governmentApprovals",
    "stateApprovalHistory",
    "politicalParties",
    "partyBudget",
    "partyHistory",
    "statePartyOrg",
    "partyGroupFavorability",
    "coalitions",
    "caucuses",
    "politicalGroups",
    "governmentFormations",
    "unions",
    "collectiveAgreements",
    "countryState",
    "states",
    "stateDemographics",
    "stateDemographicTurnout",
    "stateRegistrationPool",
    "debateSessions",
    "legislationTypes",
  ],
  economy: [
    "corporations",
    "corporateSectors",
    "commodityPrices",
    "commodityPriceHistory",
    "supplyAgreements",
    "extractionContracts",
    "prospectingSurveys",
    "stateResourceCapacity",
    "productVentures",
    "energyPlants",
    "infraProjects",
    "subsidies",
    "tariffs",
    "tradeEmbargoes",
    "economicVitalSigns",
    "countryTurnTelemetry",
    "macroCountries",
  ],
  money: [
    "bankLoans",
    "bonds",
    "centralBanks",
    "exchangeRates",
    "moneySupplySnapshots",
    "federalBudget",
    "stateBudgets",
    "regionalBudgets",
    "savingsAccounts",
    "depositInsuranceFunds",
    "indexFunds",
    "indexFundPositions",
    "bondMarketPools",
    "equityMarketPools",
    "ledgerReconciliations",
    "organizationFunds",
  ],
  war: [
    "militaryUnits",
    "militaryFormations",
    "livingConflicts",
    "conflictCapacityObligations",
    "nationalArsenal",
    "nationalManpower",
    "nationalDoctrine",
    "defenceContracts",
    "nuclearPrograms",
    "intelligenceAgencies",
    "intelligenceNetworks",
    "crises",
    "crisisLeverUses",
    "coldWarTension",
    "countryAlignments",
    "organizationMemberships",
  ],
  health: ["gameHealthSnapshots", "turnLogs", "auditAnomalies"],
};
export const TABLE_NAMES = Object.values(GAME_TABLES).flat();
const MOST_ROWS = 300_000;

export interface BrokenFigure {
  table: string;
  field: string;
  rows: number;
  example: string;
}

async function pullTable(db: Db, name: string, python: string): Promise<BrokenFigure[]> {
  const directory = folder("data", name);
  const raw = path.join(directory, "all.jsonl.gz");
  const broken = new Map<string, BrokenFigure>();
  let rows = 0;
  async function* lines() {
    let block = "";
    const cursor = db.collection(name).find({}).sort({ _id: -1 }).limit(MOST_ROWS).batchSize(2000);
    for await (const record of cursor) {
      const flat = flatten(record);
      for (const field of flat.broken) {
        const seen = broken.get(field);
        if (seen) seen.rows++;
        else broken.set(field, { table: name, field, rows: 1, example: String(record._id) });
      }
      block += `${JSON.stringify(flat.row)}\n`;
      rows++;
      if (block.length > 1_000_000) {
        yield block;
        block = "";
      }
    }
    if (block) yield block;
  }
  await pipeline(Readable.from(lines()), createGzip({ level: 1 }), createWriteStream(raw));
  const finished = path.join(directory, "all.parquet");
  if (rows > 0) {
    const script = path.join(__dirname, "stats", "estimate.py");
    await promisify(execFile)(python, [script, "store", raw, `${finished}.partial`]);
    renameSync(`${finished}.partial`, finished);
  } else rmSync(finished, { force: true });
  rmSync(raw, { force: true });
  return [...broken.values()];
}

export async function pullGameTables(
  db: Db,
  names: readonly string[],
  python: string,
  turn: number
) {
  const waiting = [...names];
  const broken: BrokenFigure[] = [];
  const failed: string[] = [];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let name = waiting.shift(); name; name = waiting.shift())
        try {
          broken.push(...(await pullTable(db, name, python)));
        } catch (error) {
          failed.push(`${name}: ${error instanceof Error ? error.message : error}`.slice(0, 300));
        }
    })
  );
  // A partial pull must not hide what a full one found.
  if (names.length === TABLE_NAMES.length)
    writeJson(path.join(folder("stats"), "broken-figures.json"), { turn, broken });
  return { pulled: names.length - failed.length, failed, broken: broken.length };
}
