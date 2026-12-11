import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse, handleRouteError, notFound } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import {
  anchorToCorpLiquidCapital,
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  getCorpFxRate,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";

export const corporationCapitalSchema = z
  .object({
    corporationId: z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid corporation ID"),
    amount: z
      .number()
      .finite()
      .refine((n) => n !== 0, "Amount must be non-zero"),
  })
  .strict();

export async function readCorporationCapital() {
  const db = await getDb();
  const [corps, characters, fxByCurrency] = await Promise.all([
    corporationsCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            name: 1,
            ceoId: 1,
            countryId: 1,
            liquidCapital: 1,
            liquidCurrencyCode: 1,
          },
        }
      )
      .toArray(),
    charactersCollection(db)
      .find({}, { projection: { _id: 1, name: 1 } })
      .toArray(),
    loadValuationFxRates(db),
  ]);

  const charMap = new Map(characters.map((c) => [c._id.toString(), c.name]));
  const corporations: Record<
    string,
    {
      name: string;
      ceoName: string | null;
      liquidCapital: number;
      liquidCapitalAnchor: number;
      liquidCurrencyCode: string | null;
    }
  > = {};

  for (const corp of corps) {
    const id = corp._id.toString();
    const code = resolveCorpLiquidCurrencyCode(corp);
    const fxRate = fxRateForCorpFromMap(corp, fxByCurrency);
    const liquidCapital = corp.liquidCapital ?? 0;
    corporations[id] = {
      name: corp.name,
      ceoName: corp.ceoId ? (charMap.get(corp.ceoId.toString()) ?? "Unknown") : null,
      liquidCapital,
      liquidCapitalAnchor: corpCapitalToAnchor(liquidCapital, code, fxRate),
      liquidCurrencyCode: corp.liquidCurrencyCode ?? null,
    };
  }

  return NextResponse.json({ corporations });
}

export async function adjustCorporationCapital(
  corporationId: string,
  amount: number,
  operator: string
) {
  if (!ObjectId.isValid(corporationId)) {
    return errorResponse(400, "Invalid corporation ID");
  }
  const db = await getDb();
  const objectId = new ObjectId(corporationId);
  const corp = await corporationsCollection(db).findOne({ _id: objectId });
  if (!corp) throw notFound("Corporation not found");

  const fxRate = await getCorpFxRate(db, corp);
  const amountInCorpCapital = anchorToCorpLiquidCapital(amount, corp, fxRate);
  const previousLiquidCapital = corp.liquidCapital ?? 0;
  const result = await corporationsCollection(db).updateOne(
    { _id: objectId },
    { $inc: { liquidCapital: amountInCorpCapital }, $set: { updatedAt: new Date() } }
  );
  if (result.matchedCount === 0) throw notFound("Corporation not found");

  const liquidCapital = previousLiquidCapital + amountInCorpCapital;
  const code = resolveCorpLiquidCurrencyCode(corp);
  const liquidCapitalAnchor = corpCapitalToAnchor(liquidCapital, code, fxRate);

  await createAdminLog({
    category: "system",
    action: "corporation_capital_adjusted",
    username: operator,
    adminUsername: operator,
    details: `${corp.name} (${corporationId}): delta ₳${amount.toLocaleString()} (local ${amountInCorpCapital.toLocaleString()}), new liquidCapital ${liquidCapital.toLocaleString()}`,
  });

  return NextResponse.json({
    success: true,
    corporationId,
    name: corp.name,
    amountAnchor: amount,
    amountLocal: amountInCorpCapital,
    previousLiquidCapital,
    liquidCapital,
    liquidCapitalAnchor,
  });
}

export async function changeCorporationCapital(request: Request, operator: string) {
  try {
    const parsed = await parseJsonBody(request, corporationCapitalSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    return await adjustCorporationCapital(parsed.data.corporationId, parsed.data.amount, operator);
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/discord-bot/operator-controls" });
  }
}
