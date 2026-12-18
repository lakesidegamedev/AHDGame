import * as Sentry from "@sentry/nextjs";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { NotificationType, Notification } from "@/lib/db/types/notifications";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export interface NotificationInput {
  userId: ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
}

/**
 * NPP-run corporations carry this placeholder owner. No player signs in as
 * it, so anything written to it is a wasted turn-time insert (the contract
 * book alone sent it tens of thousands of alerts a week).
 */
const SYSTEM_USER_ID = "000000000000000000000000";

function hasRecipient(input: NotificationInput): boolean {
  return Boolean(input.userId) && input.userId.toString() !== SYSTEM_USER_ID;
}

/**
 * Alerts are player copy, which never uses em or en dashes. Producers are
 * spread across the codebase, so the rule is applied once where every alert
 * is stored: a spaced dash becomes a colon in titles and a comma in messages,
 * and a dash between numbers becomes a hyphen.
 */
export function plainDashes(text: string, kind: "title" | "message"): string {
  return text
    .replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, "$1-$2")
    .replace(/\s+[\u2013\u2014]\s+/g, kind === "title" ? ": " : ", ")
    .replace(/[\u2013\u2014]/g, kind === "title" ? ": " : ", ");
}

function toDoc(input: NotificationInput): Omit<Notification, "_id"> {
  return {
    userId: input.userId,
    type: input.type,
    title: plainDashes(input.title, "title"),
    message: plainDashes(input.message, "message"),
    read: false,
    metadata: input.metadata,
    createdAt: new Date(),
  };
}

/**
 * A corporation alert belongs to the character who runs the corporation, not
 * to every character on the account. Stamps the recipient character from the
 * corporation's CEO when the alert is addressed to the owning account and the
 * producer did not already name a character. Lookup failures leave the alert
 * account-wide rather than losing it.
 */
async function stampCorporationOwners(
  db: Awaited<ReturnType<typeof getDb>>,
  inputs: NotificationInput[]
): Promise<NotificationInput[]> {
  const corpIds = new Set<string>();
  for (const input of inputs) {
    const id = input.metadata?.corporationId;
    if (typeof id === "string" && ObjectId.isValid(id) && !input.metadata?.recipientCharacterId) {
      corpIds.add(id);
    }
  }
  if (corpIds.size === 0) return inputs;
  try {
    const corps = await corporationsCollection(db)
      .find(
        { _id: { $in: [...corpIds].map((id) => new ObjectId(id)) } },
        { projection: { _id: 1, userId: 1, ceoId: 1, ceoType: 1, ceoVacant: 1 } }
      )
      .toArray();
    const owners = new Map<string, { userId: string; characterId: string }>();
    for (const corp of corps) {
      if (corp.ceoVacant || !corp.ceoId || !corp.userId) continue;
      if (corp.ceoType && corp.ceoType !== "character") continue;
      owners.set(corp._id.toString(), {
        userId: corp.userId.toString(),
        characterId: corp.ceoId.toString(),
      });
    }
    return inputs.map((input) => {
      const id = input.metadata?.corporationId;
      if (typeof id !== "string" || input.metadata?.recipientCharacterId) return input;
      const owner = owners.get(id);
      if (!owner || owner.userId !== input.userId.toString()) return input;
      return {
        ...input,
        metadata: { ...input.metadata, recipientCharacterId: owner.characterId },
      };
    });
  } catch (err) {
    Sentry.captureException(err, { tags: { operation: "stamp_corporation_owners" } });
    return inputs;
  }
}

const COALESCED_WINDOW_MS = 6 * 60 * 60 * 1000;
const CRISIS_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

const COALESCED_ROUTINE_TYPES: ReadonlySet<NotificationType> = new Set([
  "turn_advance",
  "resource_income",
  "corp_credit_rating_change",
  "corp_bond_repaid",
  "corp_bond_auto_refinanced",
  "corp_sba_available",
  "prospect_succeeded",
  "prospect_failed",
  "rd_breakthrough",
  "contract_expired",
  "corp_supply_agreement_update",
  "cb_auction_shortfall",
  "transfer_pricing_assessed",
  "extraction_capacity_bound",
  "new_post",
]);

function coalescingScope(input: NotificationInput): { key: string; windowMs: number } | null {
  const uid = input.userId.toString();
  if (input.type === "crisis" || input.type === "crisis_resolved") {
    const crisisId = typeof input.metadata?.crisisId === "string" ? input.metadata.crisisId : "";
    return { key: `${uid}|${input.type}|${crisisId}`, windowMs: CRISIS_DEDUPE_WINDOW_MS };
  }
  const isNonDistressAdvisory =
    input.type === "corp_autopilot_advisory" && input.metadata?.advisory !== "distress";
  if (!COALESCED_ROUTINE_TYPES.has(input.type) && !isNonDistressAdvisory) return null;
  const corpId =
    typeof input.metadata?.corporationId === "string" ? input.metadata.corporationId : "";
  const countryId = typeof input.metadata?.countryId === "string" ? input.metadata.countryId : "";
  return {
    key: `${uid}|${input.type}|${corpId}|${countryId}`,
    windowMs: COALESCED_WINDOW_MS,
  };
}

function dedupeBatch(inputs: NotificationInput[]): NotificationInput[] {
  const seen = new Map<string, number>();
  const kept: NotificationInput[] = [];
  for (const input of inputs) {
    const scope = coalescingScope(input);
    if (!scope) {
      kept.push(input);
      continue;
    }
    const existingIndex = seen.get(scope.key);
    if (existingIndex === undefined) {
      seen.set(scope.key, kept.length);
      kept.push(input);
    } else {
      kept[existingIndex] = input;
    }
  }
  return kept;
}

async function coalesceWithExisting(
  db: Awaited<ReturnType<typeof getDb>>,
  inputs: NotificationInput[]
): Promise<NotificationInput[]> {
  const candidates = inputs
    .map((input) => ({ input, scope: coalescingScope(input) }))
    .filter(
      (entry): entry is { input: NotificationInput; scope: { key: string; windowMs: number } } =>
        Boolean(entry.scope)
    );
  if (candidates.length === 0) return inputs;

  const col = notificationsCollection<Omit<Notification, "_id">>(db);
  if (typeof col.find !== "function") return inputs;

  try {
    const now = new Date();
    const earliest = new Date(now.getTime() - Math.max(...candidates.map((c) => c.scope.windowMs)));
    const userIds = [...new Set(candidates.map((c) => c.input.userId))];
    const types = [...new Set(candidates.map((c) => c.input.type))];
    const cursor = col.find(
      {
        userId: { $in: userIds },
        type: { $in: types },
        read: false,
        archivedAt: { $exists: false },
        createdAt: { $gte: earliest },
      },
      { projection: { _id: 1, userId: 1, type: 1, metadata: 1, createdAt: 1 } }
    );
    if (!cursor || typeof cursor.toArray !== "function") return inputs;
    const existing = await cursor.toArray();
    if (!Array.isArray(existing) || existing.length === 0) return inputs;

    const matchByKey = new Map<string, Notification>();
    for (const row of existing as Notification[]) {
      const scope = coalescingScope({
        userId: row.userId,
        type: row.type,
        title: row.title,
        message: row.message,
        metadata: row.metadata,
      });
      if (!scope) continue;
      if (now.getTime() - new Date(row.createdAt).getTime() > scope.windowMs) continue;
      const prior = matchByKey.get(scope.key);
      if (!prior || new Date(row.createdAt) > new Date(prior.createdAt)) {
        matchByKey.set(scope.key, row);
      }
    }

    const updates: Array<{
      updateOne: {
        filter: { _id: ObjectId };
        update: { $set: Partial<Notification> };
      };
    }> = [];
    const remaining: NotificationInput[] = [];

    for (const input of inputs) {
      const scope = coalescingScope(input);
      const match = scope ? matchByKey.get(scope.key) : undefined;
      if (!match) {
        remaining.push(input);
        continue;
      }
      const prevCount =
        typeof match.metadata?.coalescedCount === "number" ? match.metadata.coalescedCount : 1;
      updates.push({
        updateOne: {
          filter: { _id: match._id },
          update: {
            $set: {
              title: plainDashes(input.title, "title"),
              message: plainDashes(input.message, "message"),
              metadata: { ...input.metadata, coalescedCount: prevCount + 1 },
              createdAt: now,
            },
          },
        },
      });
    }

    if (updates.length > 0 && typeof col.bulkWrite === "function") {
      await col.bulkWrite(updates, { ordered: false });
    } else if (updates.length > 0) {
      return inputs;
    }
    return remaining;
  } catch {
    return inputs;
  }
}

export async function createNotification(opts: NotificationInput): Promise<void> {
  if (!hasRecipient(opts)) return;
  try {
    const db = await getDb();
    const [stamped] = await stampCorporationOwners(db, [opts]);
    const remaining = await coalesceWithExisting(db, [stamped!]);
    if (remaining.length === 0) return;
    await notificationsCollection<Omit<Notification, "_id">>(db).insertOne(toDoc(remaining[0]!));
  } catch (err) {
    // Non-fatal — log but don't crash the caller
    console.error("[createNotification] Failed:", err);
  }
}

/**
 * Batch insert notifications. Use when a single turn-phase or write path
 * needs to notify many recipients — collect inputs into an array and call
 * once instead of looping createNotification (one DB round-trip vs. N).
 *
 * Empty arrays are a no-op. Failures are swallowed and logged so the caller
 * does not crash a turn over a notification side effect.
 */
export async function createNotifications(
  inputs: NotificationInput[],
  sourceDb?: Awaited<ReturnType<typeof getDb>>
): Promise<void> {
  const deliverable = dedupeBatch(inputs.filter(hasRecipient));
  if (deliverable.length === 0) return;
  try {
    const db = sourceDb ?? (await getDb());
    const stamped = await stampCorporationOwners(db, deliverable);
    const remaining = await coalesceWithExisting(db, stamped);
    if (remaining.length === 0) return;
    await notificationsCollection<Omit<Notification, "_id">>(db).insertMany(remaining.map(toDoc));
  } catch (err) {
    console.error("[createNotifications] Failed:", err);
  }
}
