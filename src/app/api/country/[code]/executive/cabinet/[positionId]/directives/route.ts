import { NextResponse } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";
import { getCabinetMechanics } from "@/lib/constants/cabinetMechanics";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { getCabinetSettingsCollection } from "@/lib/db/collections/cabinetSettings";
import { statesCollection } from "@/lib/db/repositories/states";
import { getDb } from "@/lib/mongodb";
import { cabinetDirectives } from "@/lib/cabinet/directives/store";
import { fenceDirectiveHead } from "@/lib/cabinet/directives/headFence";
import { isDirectiveActionEffective, validDirectiveAction } from "@/lib/cabinet/directives/rules";

const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tier"), value: z.string().min(1) }),
  z.object({ kind: z.literal("keyedTier"), key: z.string().min(1), value: z.string().min(1) }),
  z.object({ kind: z.literal("region"), value: z.string().min(1).nullable() }),
]);
const bodySchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), requestId: z.string().uuid(), action: actionSchema }),
  z.object({ operation: z.literal("accept"), id: z.string().refine(ObjectId.isValid) }),
  z.object({ operation: z.literal("cancel"), id: z.string().refine(ObjectId.isValid) }),
]);
type Params = { params: Promise<{ code: string; positionId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const character = auth.user.character;
    if (!character) return errorResponse(403, "Character required");
    const { code, positionId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId] || !getCabinetMechanics(countryId, positionId))
      return errorResponse(404, "Unknown office");
    const db = await getDb();
    const member = await getCabinetMembersCollection(db).findOne({ countryId, positionId });
    const headId = await getHeadOfGovernmentCharacterId(db, countryId);
    const isHead = !!headId?.equals(character._id);
    const isMinister = !!member?.characterId?.equals(character._id);
    if (!isHead && !isMinister)
      return errorResponse(403, "Only the head of government or minister can view directives");
    const currentHead = headId ? await fenceDirectiveHead(db, countryId, headId, false) : null;
    const directives =
      currentHead && member && headId
        ? await cabinetDirectives(db)
            .find({
              countryId,
              positionId,
              memberId: member._id,
              headCharacterId: headId,
              headOffice: currentHead,
            })
            .sort({ createdAt: -1 })
            .limit(50)
            .toArray()
        : [];
    return NextResponse.json(
      { directives, isHead, isMinister },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const character = auth.user.character;
    if (!character) return errorResponse(403, "Character required");
    const { code, positionId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    const mechanics = COUNTRY_CONFIGS[countryId] && getCabinetMechanics(countryId, positionId);
    if (!mechanics) return errorResponse(404, "Unknown office");
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (tx) => {
      const members = getCabinetMembersCollection(tx);
      const member = await members.findOne({ countryId, positionId });
      if (!member?.characterId) return errorResponse(409, "This office has no player minister");
      const fence = await members.updateOne(
        { _id: member._id, characterId: member.characterId },
        { $inc: { directiveRevision: 1 } }
      );
      if (!fence.matchedCount) return errorResponse(409, "The minister has changed");
      const col = cabinetDirectives(tx);
      if (parsed.data.operation === "create") {
        const head = await fenceDirectiveHead(tx, countryId, character._id);
        if (!head)
          return errorResponse(403, "Only the current head of government can issue directives");
        const action = parsed.data.action;
        const existing = await col.findOne({
          countryId,
          positionId,
          requestId: parsed.data.requestId,
        });
        if (existing) {
          if (
            !existing.headCharacterId.equals(character._id) ||
            !existing.memberId.equals(member._id) ||
            JSON.stringify(existing.action) !== JSON.stringify(action)
          ) {
            return errorResponse(409, "Request identifier already used");
          }
          return NextResponse.json({ success: true });
        }
        let regionIds: string[] = [];
        if (action.kind === "region" && action.value !== null) {
          const region = await statesCollection(tx).findOne(
            { _id: action.value, countryId },
            { projection: { _id: 1 } }
          );
          if (region) regionIds = [region._id];
        }
        if (!validDirectiveAction(action, mechanics, regionIds))
          return errorResponse(400, "Invalid directive action");
        const settings = await getCabinetSettingsCollection(tx).findOne({
          _id: `${countryId}_${positionId}`,
        });
        if (isDirectiveActionEffective(action, settings, mechanics))
          return errorResponse(409, "This setting already has the requested value");
        if (
          (await col.countDocuments({
            countryId,
            positionId,
            memberId: member._id,
            headCharacterId: character._id,
            headOffice: head,
            status: { $in: ["proposed", "accepted"] },
          })) >= 20
        )
          return errorResponse(409, "Too many active directives");
        await col.insertOne({
          _id: new ObjectId(),
          requestId: parsed.data.requestId,
          countryId,
          positionId,
          headCharacterId: character._id,
          headOffice: head,
          memberId: member._id,
          ministerCharacterId: member.characterId,
          action,
          status: "proposed",
          createdAt: new Date(),
        });
      } else if (parsed.data.operation === "cancel") {
        const head = await fenceDirectiveHead(tx, countryId, character._id);
        if (!head)
          return errorResponse(403, "Only the current head of government can cancel directives");
        const directive = await col.findOne({
          _id: new ObjectId(parsed.data.id),
          countryId,
          positionId,
          memberId: member._id,
          headCharacterId: character._id,
        });
        if (!directive || JSON.stringify(head) !== JSON.stringify(directive.headOffice))
          return errorResponse(404, "Directive is unavailable");
        if (directive.status === "cancelled") return NextResponse.json({ success: true });
        if (directive.status === "completed")
          return errorResponse(409, "Directive is already completed");
        await col.updateOne(
          { _id: directive._id, status: { $in: ["proposed", "accepted"] } },
          { $set: { status: "cancelled" } }
        );
      } else {
        if (!member.characterId.equals(character._id))
          return errorResponse(403, "Only the minister can accept directives");
        const directive = await col.findOne({
          _id: new ObjectId(parsed.data.id),
          countryId,
          positionId,
          memberId: member._id,
          ministerCharacterId: character._id,
        });
        if (!directive) return errorResponse(404, "Directive is unavailable");
        if (directive.status === "accepted" || directive.status === "completed")
          return NextResponse.json({ success: true });
        const head = await fenceDirectiveHead(tx, countryId, directive.headCharacterId);
        if (!head || JSON.stringify(head) !== JSON.stringify(directive.headOffice))
          return errorResponse(409, "The issuing government has changed");
        const settings = await getCabinetSettingsCollection(tx).findOne({
          _id: `${countryId}_${positionId}`,
        });
        if (isDirectiveActionEffective(directive.action, settings, mechanics))
          return errorResponse(409, "This setting already has the requested value");
        if (directive.action.kind === "region" && directive.action.value !== null) {
          const region = await statesCollection(tx).findOne(
            { _id: directive.action.value, countryId },
            { projection: { _id: 1 } }
          );
          if (!region)
            return errorResponse(409, "The target region no longer belongs to this country");
        }
        const accepted = await col.updateOne(
          { _id: directive._id, status: "proposed" },
          { $set: { status: "accepted", acceptedAt: new Date() } }
        );
        if (!accepted.matchedCount) return errorResponse(409, "Directive has changed");
      }
      return NextResponse.json({ success: true });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
