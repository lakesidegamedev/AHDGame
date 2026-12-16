import { BSON, ObjectId, type Document } from "mongodb";
import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { loadCorporationLookupInputs } from "./buildLookupsLoad";

it.skipIf(!REAL_MONGO_ENABLED)(
  "preserves occupied and vacant seats without loading prior loan and tax history",
  async () => {
    const mongo = await startIsolatedMongod("ahd-opening-fields-", { monitorCommands: true });
    try {
      const { db, client } = mongo;
      const directorCharacterId = new ObjectId();
      const corporationId = new ObjectId();
      await db.collection("corporations").insertOne({
        _id: corporationId,
        boardOfDirectors: [
          { directorCharacterId, directorName: "Director", termEndTurn: 40 },
          { directorCharacterId: null, termEndTurn: 0 },
          { termEndTurn: 0 },
        ],
        bankLoanInterestPaidByTurn: Object.fromEntries(
          Array.from({ length: 64 }, (_, i) => [i, i + 0.5])
        ),
        bankLoanInterestCurrencyByTurn: Object.fromEntries(
          Array.from({ length: 64 }, (_, i) => [i, "USD"])
        ),
      });
      await db.collection("corporateSectors").insertOne({
        corporationId,
        sectorType: "retail",
        corporateTaxAssessment: { taxableProfit: 100, tax: 25 },
      });
      const monitored = new Set<number>();
      let bytes = 0;
      client.on("commandStarted", ({ requestId, command }) => {
        if (command.find === "corporations" || command.find === "corporateSectors")
          monitored.add(requestId);
      });
      client.on("commandSucceeded", ({ requestId, reply }) => {
        if (monitored.has(requestId)) bytes += BSON.calculateObjectSize(reply as Document);
      });
      const input = await loadCorporationLookupInputs({
        db,
        gameState: null,
        options: { funded: true },
        embargoTurn: Promise.resolve(65),
        gameConfigRead: Promise.resolve(null),
        reconciliation: { tariffs: Promise.resolve(), embargoes: Promise.resolve() },
      });
      process.stdout.write(
        JSON.stringify({ openingCommands: monitored.size, openingReplyBytes: bytes }) + "\n"
      );
      const corp = input.loadedCorporations[0];
      expect(corp.boardOfDirectors).toEqual([
        { directorCharacterId },
        { directorCharacterId: null },
        {},
      ]);
      expect(corp).not.toHaveProperty("bankLoanInterestPaidByTurn");
      expect(corp).not.toHaveProperty("bankLoanInterestCurrencyByTurn");
      expect(input.loadedSectors[0]).not.toHaveProperty("corporateTaxAssessment");
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  60000
);
