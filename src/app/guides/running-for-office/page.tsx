import type { Metadata } from "next";
import Link from "next/link";
import { publicPageMetadata } from "@/lib/siteMetadata";

export const metadata: Metadata = publicPageMetadata({
  title: "Running for office | A House Divided",
  description:
    "Strategy guides for running for office in A House Divided: US elections, UK parliamentary races, and Japanese Diet elections.",
  pathname: "/guides/running-for-office",
});

const OPTIONS = [
  {
    href: "/guides/running-for-office/us",
    label: "United States",
    description:
      "House, Senate, Governor, and State Legislature races. Covers FPTP and RCV, campaign upgrades, Political Influence, favorability, and the vote formula.",
    tags: ["FPTP / RCV", "Federal + State"],
    icon: (
      <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"
        />
      </svg>
    ),
  },
  {
    href: "/guides/running-for-office/intl",
    label: "UK & Japan",
    description:
      "Parliamentary systems: MPs, Diet seats, proportional representation, snap elections, cabinet bills, and how government formation actually works.",
    tags: ["Parliamentary", "Proportional / FPTP"],
    icon: (
      <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
    ),
  },
];

export default function RunningForOfficeIndexPage() {
  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 py-10">
        {/* Breadcrumb */}
        <nav className="mb-6 flex items-center gap-1.5 text-body text-muted">
          <Link href="/guides" className="hover:text-foreground transition-colors">
            Guides
          </Link>
          <span>/</span>
          <span className="text-foreground">Running for office</span>
        </nav>

        <div className="mb-8">
          <h1 className="text-display font-bold tracking-tight">Running for office</h1>
          <p className="mt-2 text-body text-muted">Choose your country to get started</p>
        </div>

        <div className="mb-8 space-y-4">
          <p className="text-body text-muted leading-relaxed">
            Elections are the beating heart of A House Divided. Every seat in the simulation, from a
            US state legislature district to Prime Minister, is won at the ballot box against other
            players and NPC politicians, on a live clock where one real hour is one game week.
            Campaigns are fought with the same levers everywhere: build{" "}
            <strong className="text-foreground">favorability</strong> with the demographics that
            actually live in your district, raise and spend campaign funds on ads and ground game,
            bank <strong className="text-foreground">Political influence</strong> to unlock bigger
            moves, and time your push so you peak in the final weeks, not the first ones.
          </p>
          <p className="text-body text-muted leading-relaxed">
            What differs is the system you&apos;re playing in. American races are candidate-first:
            you win a primary before you ever see the general, and first-past-the-post (or
            ranked-choice in some states) decides the winner. Parliamentary races in the UK and
            Japan are party-first: your list position, coalition math, and the threat of snap
            elections matter as much as your personal polling. The two guides below walk through
            each path office-by-office: what it costs, what the vote formula rewards, and the
            mistakes that sink first campaigns.
          </p>
          <p className="text-body text-muted leading-relaxed">
            New to the game entirely? Start with the{" "}
            <Link href="/wiki/first-campaign-walkthrough" className="text-primary hover:underline">
              First campaign walkthrough
            </Link>{" "}
            on the wiki, then come back here when you know which country you&apos;re playing.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {OPTIONS.map((opt) => (
            <Link
              key={opt.href}
              href={opt.href}
              className="group rounded-xl border border-card-border bg-card p-5 transition-all hover:border-primary/40 hover:shadow-md"
            >
              <div className="mb-3 flex items-start justify-between">
                <div className="rounded-lg border border-card-border bg-background p-2 text-muted transition-colors group-hover:text-primary">
                  {opt.icon}
                </div>
                <svg
                  className="h-4 w-4 text-muted opacity-0 transition-opacity group-hover:opacity-100"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 5l7 7-7 7"
                  />
                </svg>
              </div>
              <h2 className="mb-1.5 font-semibold text-foreground">{opt.label}</h2>
              <p className="text-body text-muted leading-relaxed">{opt.description}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {opt.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </Link>
          ))}
        </div>

        <section className="mt-10 space-y-6 rounded-xl border border-card-border bg-card p-6 sm:p-8">
          <h2 className="text-heading font-bold tracking-tight">
            Core campaign mechanics across every country
          </h2>
          <div className="space-y-4 text-body text-muted leading-relaxed">
            <p>
              Even though electoral rules vary sharply between presidential and parliamentary
              systems, every campaign in A House Divided rests on four shared pillars: local
              favorability, campaign funding, Political Influence, and timing. Understanding how
              these four resources interact before you file for office prevents the most common
              early mistake, which is burning through cash and energy weeks before voters lock in
              their preferences.
            </p>
            <div>
              <h3 className="mb-1 font-semibold text-foreground">
                1. Start with a winnable first race
              </h3>
              <p>
                New politicians begin with limited name recognition and modest personal funds.
                Jumping straight into a statewide or national race against an entrenched incumbent
                rarely pays off. State legislature seats, regional council districts, and open
                constituencies let you learn the campaign cycle, build a voting record, and
                accumulate Political Influence without draining your bank account. Holding a lower
                office also gives you real legislative votes to campaign on when you move up.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-foreground">
                2. Match your message to district demographics
              </h3>
              <p>
                Every region and constituency has its own demographic mix and policy priorities.
                Voters react to how closely your stated policy positions align with local concerns
                such as taxes, healthcare, trade, defense, and public services. Before spending
                money on ads or rallies, inspect the electorate breakdown for your race and check
                whether your party label helps or hurts you there. Running a generic national
                platform in a specialized district hands an easy opening to a rival who tailors
                their outreach to local voters.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-foreground">
                3. Pace fundraising and spending for the final stretch
              </h3>
              <p>
                Because the game clock runs continuously at one real hour per game week, campaign
                momentum decays if you peak too early. Spend the opening phase of a race
                fundraising, securing endorsements from party colleagues or aligned organizations,
                and building baseline name recognition. Save your heaviest ad buys, rallies, and
                ground-game pushes for the final turns before election day so your polling lead
                holds when ballots are counted.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-foreground">
                4. Coordinate with your party and coalition
              </h3>
              <p>
                Solo campaigns can win small local districts, but higher offices depend on party
                infrastructure. Party treasuries can transfer campaign funds, senior politicians can
                boost your credibility with endorsements, and coordinated slates prevent friendly
                candidates from splitting the same voter base. In parliamentary countries, party
                standing also decides list placement and whether you are invited into a governing
                cabinet after the election.
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
