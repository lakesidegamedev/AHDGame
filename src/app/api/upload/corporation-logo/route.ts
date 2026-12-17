import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { Corporation } from "@/lib/db/types/corporation";
import { optimizeImage, IMAGE_PRESETS } from "@/lib/imageOptimize";
import { isR2Enabled, uploadFile, deleteByPrefix, deleteFileByUrl } from "@/lib/r2";
import { assertLocalUploadsAllowed } from "@/lib/config/localUploads";
import { parseFormData } from "@/lib/api/validate";
import { loadGroupManagement } from "@/lib/corporations/groups/management";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_SIZE = 2 * 1024 * 1024; // 2 MB

// POST /api/upload/corporation-logo — Uploads a corporation logo image; the requester must be the active CEO of the corporation, or the controlling parent's CEO of an AI-run managed subsidiary.
// Auth: requireBasicAuth
// Errors: 400, 401, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const rateLimit = checkRateLimit(`api/upload/corporation-logo:${authUser.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseFormData(request);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const formData = parsed.data;
    const file = formData.get("file");

    if (!file || !(file instanceof Blob)) {
      return errorResponse(400, "No file uploaded");
    }
    if (!ALLOWED_TYPES.has(file.type)) {
      return errorResponse(400, "Only JPEG, PNG, WebP, and GIF images are allowed.");
    }
    if (file.size > MAX_SIZE) {
      return errorResponse(400, "File must be under 2 MB.");
    }

    const db = await getDb();

    // Prefer the explicit target. A user can hold more than one corporation
    // record (founding again after a dissolution or a cooldown reset leaves the
    // earlier document in place), and an unscoped findOne then picks an
    // arbitrary one — so the logo silently lands on the wrong corporation and
    // the upload looks like it did nothing.
    const corporationId = formData.get("corporationId");
    let corporation: Corporation | null;
    let directingParentId: ObjectId | null = null;

    if (typeof corporationId === "string" && corporationId.length > 0) {
      const resolved = await resolveCorporation(db, corporationId, {
        _id: 1,
        userId: 1,
        ceoId: 1,
        ceoType: 1,
        ceoVacant: 1,
        caretakerCeo: 1,
        countryOwnerId: 1,
        subsidiaryFormalizedAtTurn: 1,
        "shareholders.corporationId": 1,
        "shareholders.shares": 1,
        "shareholders.superShares": 1,
        superShareMultiplier: 1,
        totalShares: 1,
        publicFloat: 1,
        pendingIpoShares: 1,
        "pendingShareIssuance.issuedUpfront": 1,
        "pendingShareIssuance.source": 1,
        "pendingShareIssuance.remainingShares": 1,
        countryId: 1,
        headquartersState: 1,
        "groupManagement.logoUrl": 1,
      });
      if (!resolved.ok) return resolved.response;
      const authorized = await requireCeoOrDirectingParent(db, resolved.corporation, authUser);
      if (!authorized.ok) return authorized.response;
      directingParentId = authorized.directingParentId;
      corporation = resolved.corporation;
    } else {
      // Legacy callers that send no target: the corporation this character runs.
      const activeId = authUser.activeCharacterId;
      const found = await corporationsCollection(db).findOne(
        {
          userId: new ObjectId(authUser.userId),
          ceoVacant: { $ne: true },
          ...(activeId && ObjectId.isValid(activeId)
            ? {
                $or: [
                  { ceoId: new ObjectId(activeId) },
                  { "caretakerCeo.underlyingCharacterId": new ObjectId(activeId) },
                  { ceoType: "imperial" as const },
                  { ceoId: { $exists: false } },
                ],
              }
            : {}),
        },
        {
          projection: {
            _id: 1,
            userId: 1,
            ceoId: 1,
            ceoType: 1,
            ceoVacant: 1,
            caretakerCeo: 1,
          },
        }
      );
      corporation = found && isCeoActor(found, authUser) ? found : null;
    }

    if (!corporation) {
      return errorResponse(400, "You don't own a corporation");
    }

    const target = formData.get("target");
    if (target != null && target !== "group" && target !== "corporation") {
      return errorResponse(400, "Invalid logo target.");
    }
    if (target === "group" && !(typeof corporationId === "string" && corporationId.length > 0)) {
      return errorResponse(400, "Choose the parent corporation for the group logo.");
    }
    const groupTarget = target === "group";
    if (groupTarget && directingParentId) {
      return errorResponse(403, "Only the parent CEO can change the group logo.");
    }
    if (groupTarget) {
      const origin = assertSameOrigin(request);
      if (origin) return origin;
      const context = await loadGroupManagement(db, corporation, authUser);
      if (!context?.parent || !context.root._id.equals(corporation._id)) {
        return errorResponse(403, "Only the parent CEO can change the group logo.");
      }
    }
    const storageKind = groupTarget ? "subsidiary-group-logos" : "corporation-logos";

    const rawBuffer = Buffer.from(await file.arrayBuffer());
    const { buffer: optimized, ext } = await optimizeImage(
      rawBuffer,
      file.type,
      IMAGE_PRESETS.corporationLogo
    );

    const timestamp = groupTarget ? randomUUID() : Date.now();
    let url: string;

    if (isR2Enabled()) {
      try {
        if (!groupTarget) await deleteByPrefix(`${storageKind}/${corporation._id.toString()}`);
      } catch {
        /* ignore delete errors */
      }

      url = await uploadFile(
        `${storageKind}/${corporation._id.toString()}-${timestamp}.${ext}`,
        optimized
      );
    } else {
      assertLocalUploadsAllowed();
      const fs = await import("fs/promises");
      const path = await import("path");

      const uploadsDir = path.join(process.cwd(), "uploads", storageKind);
      await fs.mkdir(uploadsDir, { recursive: true });

      try {
        const files = await fs.readdir(uploadsDir);
        const corpPrefix = corporation._id.toString();
        const oldFiles = groupTarget ? [] : files.filter((f) => f.startsWith(corpPrefix));
        await Promise.all(oldFiles.map((f) => fs.unlink(path.join(uploadsDir, f)).catch(() => {})));
      } catch {
        /* ignore */
      }

      const filename = `${corporation._id.toString()}-${timestamp}.${ext}`;
      const filePath = path.join(uploadsDir, filename);
      await fs.writeFile(filePath, optimized);

      url = `/api/uploads/${storageKind}/${filename}`;
    }

    // Update corporation record
    const saved = await corporationsCollection(db).updateOne(
      {
        _id: corporation._id,
        ...(groupTarget
          ? {
              "groupManagement.logoUrl": corporation.groupManagement?.logoUrl,
              userId: new ObjectId(authUser.userId),
              ceoId: corporation.ceoId,
              ceoVacant: { $ne: true },
              suspended: { $ne: true },
              countryOwnerId: corporation.countryOwnerId,
              $or: [
                { subsidiaryFormalizedAtTurn: { $exists: false } },
                { subsidiaryFormalizedAtTurn: { $type: "null" } },
              ],
            }
          : {}),
      },
      {
        $set: {
          [groupTarget ? "groupManagement.logoUrl" : "logoUrl"]: url,
          ...(directingParentId
            ? {
                logoSetByParent: {
                  byCorporationId: directingParentId,
                  byUserId: new ObjectId(authUser.userId),
                  at: new Date(),
                },
              }
            : {}),
          updatedAt: new Date(),
        },
      }
    );

    if (groupTarget) {
      // Cleanup only the exact obsolete image after the compare-and-set result.
      // Never delete a whole prefix while another upload might be publishing.
      const obsolete = saved.matchedCount ? corporation.groupManagement?.logoUrl : url;
      if (obsolete && obsolete !== (saved.matchedCount ? url : undefined)) {
        try {
          if (isR2Enabled()) {
            const pathname = new URL(obsolete).pathname;
            if (pathname.includes(`/subsidiary-group-logos/${corporation._id.toString()}-`))
              await deleteFileByUrl(obsolete);
          } else {
            const prefix = `/api/uploads/subsidiary-group-logos/${corporation._id.toString()}-`;
            const filename = obsolete.split("/").at(-1)!;
            if (
              obsolete.startsWith(prefix) &&
              /^[a-f0-9-]+\.(png|jpg|jpeg|webp|gif)$/.test(filename)
            ) {
              const fs = await import("fs/promises");
              const path = await import("path");
              await fs.unlink(path.join(process.cwd(), "uploads", storageKind, filename));
            }
          }
        } catch {
          /* A cleanup failure must not invalidate a published image. */
        }
      }
      if (!saved.matchedCount)
        return errorResponse(
          409,
          "The parent CEO, corporation or logo changed. Refresh and try again."
        );
    }
    return NextResponse.json({ url });
  } catch (error) {
    return handleRouteError(error);
  }
}
