import { Suspense } from "react";
import type { Metadata } from "next";
import { ObjectId } from "mongodb";
import { getAuthUser } from "@/lib/auth";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { getDb } from "@/lib/mongodb";
import { publicPageMetadata } from "@/lib/siteMetadata";
import { loadUnionsLeaderboard } from "@/lib/unions/queries/leaderboard";
import UnionsLeaderboardClient from "./UnionsLeaderboardClient";

export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  return publicPageMetadata({
    title: "Labor unions | A House Divided",
    description:
      "Compare labor unions, membership, approval, treasuries, and wage demands across playable nations.",
    pathname: "/unions",
  });
}

async function SeededUnionsLeaderboard() {
  let selectedCountry: string | null = null;
  let initialData: Awaited<ReturnType<typeof loadUnionsLeaderboard>> | null = null;
  let initialNotEnabled = false;

  try {
    const [db, authUser] = await Promise.all([getDb(), getAuthUser().catch(() => null)]);
    if (authUser?.activeCharacterId && ObjectId.isValid(authUser.activeCharacterId)) {
      const char = await charactersCollection(db).findOne(
        { _id: new ObjectId(authUser.activeCharacterId) },
        { projection: { countryId: 1 } }
      );
      selectedCountry = char?.countryId ?? null;
    }
    initialData = await loadUnionsLeaderboard(db, selectedCountry);
  } catch (err) {
    if (err && typeof err === "object" && "status" in err && err.status === 403) {
      initialNotEnabled = true;
    }
  }

  return (
    <UnionsLeaderboardClient
      initialRows={initialData?.unions}
      initialBannedCountries={initialData?.bannedCountries}
      initialAvailableCountries={initialData?.availableCountries}
      initialFounding={initialData?.founding ?? null}
      initialSelectedCountry={selectedCountry}
      initialNotEnabled={initialNotEnabled}
    />
  );
}

export default function UnionsPage() {
  return (
    <Suspense fallback={<UnionsLeaderboardClient />}>
      <SeededUnionsLeaderboard />
    </Suspense>
  );
}
