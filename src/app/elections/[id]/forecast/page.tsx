import type { Metadata } from "next";
import { ForecastLeagueClient } from "./ForecastLeagueClient";

export const metadata: Metadata = {
  title: "Forecast league | A House Divided",
  description: "Score the election result against the whole field, for free.",
};

export default async function ForecastPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8">
      <ForecastLeagueClient electionId={id} />
    </main>
  );
}
