import Link from "next/link";
import { redirect } from "next/navigation";
import { ObjectId } from "mongodb";
import { getAuthUser } from "@/lib/auth";
import { getDb } from "@/lib/mongodb";
import { authConfig } from "@/lib/config/auth";
import { applyPendingWorldAccessGrant, isUserAdmittedToWorld } from "@/lib/auth/worldAccess";
import { usersCollection } from "@/lib/db/repositories/users";
import { loadIntakeStatus, type IntakeStatus } from "@/lib/auth/intakeStatus";
import { loadCountryPlayerCounts } from "@/lib/world/countryPlayerCounts";
import { IntakeClosedPanel } from "@/components/intake/IntakeClosedPanel";
import CreateCharacterClient from "./CreateCharacterClient";

export const dynamic = "force-dynamic";

/**
 * Server gate in front of the form: verifies a real session and
 * that character creation is open.
 */
export default async function CreateCharacterPage() {
  const user = await getAuthUser();
  if (!user) redirect("/login?returnUrl=" + encodeURIComponent("/create-character"));

  let intake: IntakeStatus | null = null;
  let countryPlayerCounts: Record<string, number> = {};
  try {
    const db = await getDb();
    if (authConfig.worldAccessGateEnabled() && !user.isAdmin && user.role !== "moderator") {
      const userDoc = await usersCollection(db).findOne({ _id: new ObjectId(user.userId) });
      const resolved = userDoc ? await applyPendingWorldAccessGrant(db, userDoc) : null;
      if (
        !resolved ||
        !isUserAdmittedToWorld({
          role: typeof resolved.role === "string" ? resolved.role : undefined,
          isAdmin: resolved.isAdmin === true,
          worldAccessGrantedAt: resolved.worldAccessGrantedAt as Date | null | undefined,
        })
      ) {
        redirect("/access");
      }
    }
    [intake, countryPlayerCounts] = await Promise.all([
      loadIntakeStatus(db),
      loadCountryPlayerCounts(db).catch(() => ({})),
    ]);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "digest" in error &&
      String((error as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT")
    ) {
      throw error;
    }
    // Fail open to the form: POST /api/auth/character still enforces the gate,
    // and the form now explains a closed response instead of failing silently.
  }

  // Admins bypass the maintenance gate on creation so they can check a freshly
  // reset world before reopening it, matching POST /api/auth/character.
  if (intake && !intake.characterCreation.open && !user.isAdmin) {
    return (
      <IntakeClosedPanel
        surface="create_character"
        reason={intake.characterCreation.reason}
        title="Your account is ready"
        expectedEnd={intake.expectedEnd}
        body={
          intake.maintenanceMode === "full" ? (
            <p>
              A new world is being prepared. Character creation opens when it starts, and your
              account is saved, so you can come straight back here.
            </p>
          ) : (
            <p>
              Character creation is paused for a short maintenance window. Your account is saved.
              Come back here when it ends and you can pick up where you left off.
            </p>
          )
        }
        actions={
          <Link
            href="/"
            className="inline-flex h-10 items-center justify-center rounded-lg border border-card-border bg-card px-5 text-body font-medium transition-all hover:bg-card-elevated"
          >
            Back to home
          </Link>
        }
      />
    );
  }

  return <CreateCharacterClient countryPlayerCounts={countryPlayerCounts} />;
}
