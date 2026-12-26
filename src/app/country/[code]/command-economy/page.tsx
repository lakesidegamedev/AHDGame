import { notFound } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { CountryFlag } from "@/components/CountryFlag";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { commandEconomyOffices } from "@/lib/constants/commandEconomyOffices";
import { countryUrl } from "@/lib/urls";
import CommandEconomyDashboardView from "@/components/economy/commandEconomy/CommandEconomyDashboard";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ code: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { code } = await params;
  const id = code.toUpperCase() as CountryId;
  const config = COUNTRY_CONFIGS[id];
  if (!config) return { title: "Command economy | A House Divided" };
  return {
    title: `Command Economy | ${config.name} | A House Divided`,
    description: `Run ${config.name}'s planned economy: the national plan, state enterprises, and Gosbank credit.`,
  };
}

export default async function CommandEconomyPage({ params }: PageProps) {
  const { code } = await params;
  const countryId = code.toUpperCase() as CountryId;
  const config = COUNTRY_CONFIGS[countryId];
  if (!config) notFound();
  // Only command / dual-track countries have this surface at all. The dashboard
  // itself gates on the live flag + regime; a country with no office map never
  // renders it.
  if (!commandEconomyOffices(countryId)) notFound();

  return (
    <div className="min-h-screen bg-background pb-16">
      <main className="mx-auto max-w-4xl px-6 py-10 sm:px-8">
        <div className="mb-6">
          <nav
            className="mb-2 flex items-center gap-1.5 text-body-sm text-muted"
            aria-label="Breadcrumb"
          >
            <Link
              href={countryUrl(countryId)}
              className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
            >
              <CountryFlag country={countryId} size="sm" />
              <span>{config.name}</span>
            </Link>
            <span aria-hidden>/</span>
            <span className="font-medium text-foreground">Command economy</span>
          </nav>
          <h1 className="text-display font-bold tracking-tight text-foreground">
            {config.name} Command economy
          </h1>
          <p className="mt-1 text-body text-muted">
            The national plan, the state enterprises, and Gosbank credit.
          </p>
        </div>
        <CommandEconomyDashboardView countryId={countryId} />
      </main>
    </div>
  );
}
