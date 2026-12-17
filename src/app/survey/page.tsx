import { redirect } from "next/navigation";
import { getAuthUser } from "@/lib/auth";
import { PlayerSurveyClient } from "./PlayerSurveyClient";

export const dynamic = "force-dynamic";

export default async function PlayerSurveyPage() {
  const user = await getAuthUser();
  if (!user) redirect("/login");
  return (
    <div data-replay-block className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6 sm:py-10">
      <PlayerSurveyClient />
    </div>
  );
}
