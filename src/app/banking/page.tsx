import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAuthUser } from "@/lib/auth";
import { BankingHubClient } from "./BankingHubClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Banking | A House Divided",
  description: "Manage personal and corporate bank accounts, loans, repayments, and FX conversion.",
};

export default async function BankingHubPage() {
  const user = await getAuthUser();
  if (!user) redirect("/login");
  // Balances and loan details are excluded from PostHog session replay.
  return (
    <div data-replay-block>
      <BankingHubClient />
    </div>
  );
}
