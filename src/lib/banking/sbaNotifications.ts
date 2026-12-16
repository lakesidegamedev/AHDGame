import { ObjectId, type Db } from "mongodb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { withSessionDb } from "@/lib/db/sessionDb";
import { loadSbaRanks } from "@/lib/mechanicalLaws/sbaSize";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { loadSbaOffer, sbaCreditBlock } from "./sbaOffer";
import { quoteSba } from "./sbaLine";
import { plainDashes } from "@/lib/notifications";

export async function notifySbaEligibility(db: Db, turn: number) {
  const ranks = await loadSbaRanks(db, "player");
  const ids = [...ranks].filter(([, s]) => s.rank <= s.limit).map(([id]) => new ObjectId(id));
  if (!ids.length) return 0;
  // Only price first offers after the turn commits. A deleted inbox item stays dismissed.
  const candidates = await corporationsCollection(db)
    .find({
      _id: { $in: ids },
      ceoType: { $nin: ["npp", "imperial"] },
      ceoVacant: { $ne: true },
      caretakerCeo: { $exists: false },
      suspended: { $ne: true },
      userId: { $exists: true },
      ceoId: { $exists: true },
      $expr: {
        $not: [{ $in: [{ $toString: "$ceoId" }, { $ifNull: ["$sbaNotifiedCeoIds", []] }] }],
      },
    })
    .toArray();
  const ready = await Promise.all(
    candidates.map(async (c) => {
      const size = ranks.get(c._id.toString());
      const currency = resolveCorpLiquidCurrencyCode(c);
      if (
        !currency ||
        !c.ceoId ||
        !c.userId ||
        String(c.userId) === "000000000000000000000000" ||
        sbaCreditBlock(c, size)
      )
        return null;
      const offer = await loadSbaOffer(db, c, currency, turn, { size });
      const quote = await quoteSba(db, c, turn, { offer });
      if (!quote || quote.available <= 0) return null;
      return { c, quote };
    })
  );
  const offers = ready.filter((x) => x != null);
  if (!offers.length) return 0;
  return withSessionDb(db, async (tx) => {
    const writes = offers.map(({ c }) => ({
      updateOne: {
        filter: {
          _id: c._id,
          userId: c.userId,
          ceoId: c.ceoId,
          ceoVacant: { $ne: true },
          sbaNotifiedCeoIds: { $ne: String(c.ceoId) },
        },
        update: { $addToSet: { sbaNotifiedCeoIds: String(c.ceoId) } },
      },
    }));
    const result = await corporationsCollection(tx).bulkWrite(writes);
    if (!result.modifiedCount) return 0;
    if (result.modifiedCount !== offers.length)
      throw new Error("SBA recipients changed during delivery");
    const createdAt = new Date();
    await notificationsCollection(tx).insertMany(
      offers.map(({ c, quote: q }) => ({
        _id: new ObjectId(),
        userId: c.userId,
        type: "corp_sba_available" as const,
        read: false,
        createdAt,
        title: "Small business credit available",
        message: plainDashes(
          c.name +
            " qualified for up to " +
            q.available.toLocaleString("en-US") +
            " " +
            q.currency +
            " at " +
            q.rate.toFixed(2) +
            "% annually on turn " +
            turn +
            ". Check current terms" +
            (q.privateRate != null ? " and compare subsidized bank loans." : "."),
          "message"
        ),
        metadata: {
          corporationId: String(c._id),
          issuerPathId: String(c.sequentialId ?? c._id),
          recipientCharacterId: String(c.ceoId),
          turn,
        },
      }))
    );
    return offers.length;
  });
}
