/**
 * The Corporation guide page: how to run a corporation, covering sector focus,
 * profit margins, commodities, sprawl, shares, bonds and political strategy.
 * Rendered by CorporationGuidePage.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { publicPageMetadata } from "@/lib/siteMetadata";
import {
  getSprawlModifier,
  LOGISTICS_MAX_SPRAWL_EFFECT,
  LOGISTICS_SECTOR_SPRAWL_SCALE,
  SPRAWL_MIN_SITE_WEIGHT,
  SPRAWL_SECTOR_THRESHOLD,
  sprawlLimits,
} from "@/lib/constants/corporations";
import { PURE_SPECIALIST_COST_DISCOUNT } from "@/lib/stores/rules/stock/conglomerateScope";
import {
  Callout,
  FormulaBlock,
  SectionHeader,
  SubHeader,
  TableOfContents,
  Tag,
} from "@/app/guides/_components/GuideBlocks";

const BASE_SPRAWL = sprawlLimits(0, false);
const BEST_SPRAWL = sprawlLimits(LOGISTICS_MAX_SPRAWL_EFFECT, false);

/** Penalty figures come from the live rules so this page cannot drift from them. */
function sprawlPercent(value: number): string {
  return `−${Math.abs(value).toFixed(2)}%`;
}

export const metadata: Metadata = publicPageMetadata({
  title: "Corporation guide | A House Divided",
  description:
    "How to run a successful corporation in A House Divided: sector focus, profit margins, commodities, sprawl, shares, bonds, and political strategy.",
  pathname: "/guides/corporations",
});

const TOC_ITEMS = [
  { id: "founding", label: "Founding your corporation" },
  { id: "focus", label: "Choosing sector focus" },
  { id: "expansion", label: "Expanding into states" },
  { id: "margins", label: "Profit margin modifiers" },
  { id: "commodities", label: "The commodity market" },
  { id: "strategies", label: "Operating strategies" },
  { id: "sprawl", label: "Managing sprawl" },
  { id: "ceo", label: "CEO controls: salary, marketing & policy" },
  { id: "shares", label: "Shares & dividends" },
  { id: "bonds", label: "Corporate bonds" },
  { id: "politics", label: "The political angle" },
  { id: "shareprice", label: "How share price works" },
  { id: "tips", label: "Quick tips" },
];

export default function CorporationGuidePage() {
  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 py-10">
        {/* Breadcrumb */}
        <nav className="mb-6 flex items-center gap-1.5 text-body text-muted">
          <Link href="/guides" className="hover:text-foreground transition-colors">
            Guides
          </Link>
          <span>/</span>
          <span className="text-foreground">Running a corporation</span>
        </nav>

        {/* Page header */}
        <div className="mb-8">
          <h1 className="text-display font-bold tracking-tight">
            Running a successful corporation
          </h1>
          <p className="mt-2 text-body text-muted">
            A player&apos;s guide from founding to market leadership
          </p>
        </div>

        <div className="space-y-10">
          <TableOfContents items={TOC_ITEMS} />

          {/* ── 1. Founding ── */}
          <section className="space-y-4">
            <SectionHeader id="founding">1. Founding your corporation</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Head to{" "}
              <Link
                href="/corporations"
                className="text-primary hover:underline font-mono text-body-sm"
              >
                /corporations
              </Link>{" "}
              and click <strong className="text-foreground">Found corporation</strong>. You pay{" "}
              <strong className="text-foreground">$1,000,000</strong> from your character&apos;s
              cash on hand. The corporation starts with that same amount as liquid capital.
              It&apos;s a transfer, not a loss.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-card-border bg-card p-4 space-y-2">
                <p className="text-body font-semibold text-foreground">What you start with</p>
                <ul className="space-y-1 text-body text-muted">
                  <li>• $1,000,000 liquid capital (in the corp)</li>
                  <li>• 10,000,000 CEO shares @ $0.10</li>
                  <li>• Marketing strength (MS): 10</li>
                  <li>• No sectors yet</li>
                </ul>
              </div>
              <div className="rounded-xl border border-card-border bg-card p-4 space-y-2">
                <p className="text-body font-semibold text-foreground">Key rules</p>
                <ul className="space-y-1 text-body text-muted">
                  <li>• One corporation per character</li>
                  <li>• HQ set to your current home state</li>
                  <li>• CEOs can relocate the company independently of their own character</li>
                </ul>
              </div>
            </div>
            <Callout kind="warning" label="Residence lock:">
              If you plan to run for office in another state, be aware that relocating to any state
              auto-resigns you as CEO. Plan your political career around your corporation&apos;s HQ
              state, or hand off the CEO role before relocating.
            </Callout>
          </section>

          {/* ── 2. Sector Focus ── */}
          <section className="space-y-4">
            <SectionHeader id="focus">2. Choosing sector focus</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Your corporation has a <strong className="text-foreground">primary type</strong>{" "}
              (required) and an optional <strong className="text-foreground">secondary type</strong>
              , set from the CEO Office. Each sector outside both types loses up to 7.5% of its own
              sales. Opening another sector leaves that rate unchanged. Sector fit affects revenue
              once and leaves production unchanged. State-owned companies are exempt.
            </p>
            <div className="overflow-x-auto rounded-xl border border-card-border">
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-card-border bg-card">
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Sector owned</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Modifier</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Why</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60">
                  <tr>
                    <td className="px-4 py-2.5 text-foreground">Matches your primary type</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="positive">+5%</Tag>
                    </td>
                    <td className="px-4 py-2.5 text-muted">Core competency bonus</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground">Matches your secondary type</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="positive">+2.5%</Tag>
                    </td>
                    <td className="px-4 py-2.5 text-muted">Half-strength diversification bonus</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground">Everything else</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="negative">−7.5%</Tag>
                    </td>
                    <td className="px-4 py-2.5 text-muted">Off-focus penalty</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-body text-muted leading-relaxed">
              There are <strong className="text-foreground">15 sector lines</strong>: Financial,
              Media, Manufacturing, Healthcare, Retail, Technology, Energy, Agriculture, Real
              Estate, Defense, Telecommunications, Logistics, Extraction, Chemical Industries, and
              Construction.
            </p>
            <SubHeader>Secondary type trade-off</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              A secondary type gives matching sectors a margin bonus of 2.5 percentage points.
              Choosing one <strong className="text-foreground">doubles the sprawl penalty</strong>{" "}
              once you exceed the 15-sector threshold (see Sprawl section). Worth it if you
              genuinely want two sector classes and invest in Logistics & Operations Strength.
            </p>
            <Callout kind="warning" label="Type switching costs you:">
              Changing your primary or secondary type triggers a{" "}
              <strong className="text-foreground">
                −10% margin penalty on all sectors for 24 hours
              </strong>
              , followed by a 48-hour cooldown. Total lockout: 72 hours. Don&apos;t switch on a
              whim.
            </Callout>
          </section>

          {/* ── 3. Expansion ── */}
          <section className="space-y-4">
            <SectionHeader id="expansion">3. Expanding into states</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Each sector you own is a specific type in a specific state. Expand from the CEO Office
              Overview tab.
            </p>
            <FormulaBlock>{`State market size per sector = State GDP (millions) × 100 ÷ 17
  → bigger states = bigger potential revenue pools`}</FormulaBlock>
            <div className="overflow-x-auto rounded-xl border border-card-border">
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-card-border bg-card">
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Parameter</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60">
                  {[
                    ["Expansion cost", "$100,000 per new state sector"],
                    ["Starting revenue", "$1,000,000 per sector"],
                    ["Starting workers", "500"],
                    ["Default profit margin", "35% (before modifiers)"],
                  ].map(([k, v]) => (
                    <tr key={k}>
                      <td className="px-4 py-2.5 text-muted">{k}</td>
                      <td className="px-4 py-2.5 text-foreground">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <SubHeader>Attacking a rival (sector splits)</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              A <strong className="text-foreground">split</strong> is an attempt to take whole
              plants off a rival&apos;s sector in a state. You do not choose the size: your
              Marketing Strength (MS) against theirs sets how many of their plants are at stake and
              your odds. You pay half the book value of those plants plus MS whether or not it
              lands. On a win the plants move to you intact.
            </p>
            <Callout label="Headroom:">
              There is no unowned pool to buy a slice of. A market grows as you build plants into
              demand that buyers are not yet getting served.
            </Callout>
          </section>

          {/* ── 4. Margins ── */}
          <section className="space-y-4">
            <SectionHeader id="margins">4. Profit margin modifiers</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Sectors start at <strong className="text-foreground">35% margin</strong> and receive
              additive modifiers from state conditions, national macro, and your corporation&apos;s
              structure. Margins can go negative (a sector that costs you money every turn). All
              active modifiers are visible on each sector&apos;s detail card in the CEO Office.
            </p>
            <div className="overflow-x-auto rounded-xl border border-card-border">
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-card-border bg-card">
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Modifier</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Max effect</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Sectors</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60 text-muted">
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">
                      Corporate type match
                    </td>
                    <td className="px-4 py-2.5">
                      <Tag variant="positive">+5%</Tag> / <Tag variant="negative">−7.5%</Tag>
                    </td>
                    <td className="px-4 py-2.5">All</td>
                    <td className="px-4 py-2.5">
                      Primary sectors earn 5% extra on sales, secondary sectors earn 2.5% extra, and
                      other sectors lose up to 7.5% each.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">
                      Regional industry specialization
                    </td>
                    <td className="px-4 py-2.5">
                      <Tag variant="positive">+5 pp</Tag> / <Tag variant="positive">+2.5 pp</Tag>
                    </td>
                    <td className="px-4 py-2.5">Matching types</td>
                    <td className="px-4 py-2.5">
                      Region&apos;s primary industry +5 pp, secondary industry +2.5 pp. Stacks with
                      corporate type match.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Home location</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="positive">+5%</Tag> / <Tag variant="positive">+2.5%</Tag>
                    </td>
                    <td className="px-4 py-2.5">All</td>
                    <td className="px-4 py-2.5">HQ state +10%, same country +5%, abroad +0%</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Subsidies</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="positive">+15% each</Tag>
                    </td>
                    <td className="px-4 py-2.5">Qualifying types</td>
                    <td className="px-4 py-2.5">Federal and state stack independently</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Unemployment</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="neutral">±5%</Tag>
                    </td>
                    <td className="px-4 py-2.5">All</td>
                    <td className="px-4 py-2.5">Pivot at 3%. High unemployment → better margins</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Inflation</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="positive">+2%</Tag> / <Tag variant="negative">−8%</Tag>
                    </td>
                    <td className="px-4 py-2.5">All (country-wide)</td>
                    <td className="px-4 py-2.5">Target 2%; −8% at 10%+ inflation</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Deficit spending</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="positive">+5% max</Tag>
                    </td>
                    <td className="px-4 py-2.5">All (country-wide)</td>
                    <td className="px-4 py-2.5">+0.5% per 1% of GDP deficit; stimulative</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Debt-to-GDP</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="negative">−15% cap</Tag>
                    </td>
                    <td className="px-4 py-2.5">All (country-wide)</td>
                    <td className="px-4 py-2.5">Kicks in above 50% D/GDP</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Power grid</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="negative">−4%</Tag>
                    </td>
                    <td className="px-4 py-2.5">All</td>
                    <td className="px-4 py-2.5">No effect above 95% uptime; scales 85-95%</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Corruption</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="negative">−3%</Tag>
                    </td>
                    <td className="px-4 py-2.5">All</td>
                    <td className="px-4 py-2.5">Linear to −3% at index 100</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Workforce skill</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="neutral">±4%</Tag>
                    </td>
                    <td className="px-4 py-2.5">
                      Tech, Chemicals, Healthcare, Manufacturing, Defense
                    </td>
                    <td className="px-4 py-2.5">Pivot at skill index 50</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Crime rate</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="negative">−5%</Tag>
                    </td>
                    <td className="px-4 py-2.5">Retail, Real Estate</td>
                    <td className="px-4 py-2.5">1,500-3,500 per 100k</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Broadband</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="negative">−4%</Tag>
                    </td>
                    <td className="px-4 py-2.5">Tech, Telecom, Media, Financial</td>
                    <td className="px-4 py-2.5">Gate 70%, full penalty below 40%</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Road condition</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="neutral">±3%</Tag>
                    </td>
                    <td className="px-4 py-2.5">
                      Manufacturing, Retail, Agriculture, Autos, Construction, Logistics, Extraction
                    </td>
                    <td className="px-4 py-2.5">Pivot at condition index 60</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Carbon emissions</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="negative">Up to 0.75 pp penalty</Tag>
                    </td>
                    <td className="px-4 py-2.5">Varies by sector and operating strategy</td>
                    <td className="px-4 py-2.5">
                      No penalty at or below 3 metric tons per person. The base penalty rises
                      through 25 metric tons per person before strategy weights and caps apply.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Cost of living</td>
                    <td className="px-4 py-2.5">
                      <Tag variant="neutral">±3%</Tag>
                    </td>
                    <td className="px-4 py-2.5">
                      Chemicals, Manufacturing, Retail, Agriculture, Construction, Logistics,
                      Extraction
                    </td>
                    <td className="px-4 py-2.5">Pivot at index 100</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Commodity market</td>
                    <td className="px-4 py-2.5 text-muted">Uncapped</td>
                    <td className="px-4 py-2.5">Sector-dependent</td>
                    <td className="px-4 py-2.5">See commodity market section</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-foreground font-medium">Logistical sprawl</td>
                    <td className="px-4 py-2.5 text-muted">Uncapped</td>
                    <td className="px-4 py-2.5">All (corp-wide)</td>
                    <td className="px-4 py-2.5">See Sprawl section</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <Callout label="Three national macro modifiers">
              (inflation, debt/GDP, deficit/GDP) apply to your entire corporation based on the
              country your HQ is in. These can swing margins ±13% on top of everything else. Watch
              national fiscal health as much as state conditions.
            </Callout>

            <SubHeader>Home location bonus</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              Sectors in your <strong className="text-foreground">HQ state</strong> get +5%; sectors
              in the same country (different state) get +2.5%. This makes early expansion in your
              home state somewhat stronger. You effectively start with 40% base margin before any
              other modifier.
            </p>

            <SubHeader>Subsidies are large</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              Each active subsidy adds{" "}
              <strong className="text-foreground">+7.5 percentage points</strong> to qualifying
              sectors. Federal and state subsidies stack. A sector with both starts at 55% margin.
              Use your political influence to champion subsidy bills for your sector type.
            </p>
          </section>

          {/* ── 5. Commodities ── */}
          <section className="space-y-4">
            <SectionHeader id="commodities">5. The commodity market</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Your sectors buy and sell commodities each turn. Commodity prices and supply/demand
              ratios modify your margins, sometimes dramatically. Check{" "}
              <Link
                href="/commodity/steel"
                className="text-primary hover:underline font-mono text-body-sm"
              >
                /commodity/[type]
              </Link>{" "}
              for live price charts and supply/demand data. There are 29 commodity types covering
              everything from steel and oil to software, healthcare services, and real estate.
            </p>
            <p className="text-body text-muted leading-relaxed">
              In short: prices rise when demand outstrips supply and fall when supply outstrips
              demand, but the curve is logarithmic, so the first bit of shortage moves price a lot
              and each further bit moves it less. No ratio sends price to infinity. A shortage that
              is not getting worse no longer pushes the price up each turn: prices rise when a
              shortage deepens and fall when it eases.
            </p>
            <FormulaBlock>{`rawRatio = demand / supply
effectiveRatio = rawRatio through 3x, then softened in the tail

Market price (effectiveRatio ≥ 1) = basePrice × (1 + 0.7 × ln(effectiveRatio))
Market price (effectiveRatio < 1) = basePrice / (1 + 0.7 × |ln(effectiveRatio)|)

Margin modifier = 40 × Σ(rate × ln(effectiveRatio))
  → raw D/S is visible, but prices and margins soften above 3x`}</FormulaBlock>
            <div className="overflow-x-auto rounded-xl border border-card-border">
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-card-border bg-card">
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">
                      Raw D/S ratio
                    </th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Seller bonus</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">
                      Buyer penalty
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60 text-muted">
                  {[
                    ["0.5× (oversupply)", "−27.7%", "+27.7%"],
                    ["1× (balanced)", "0%", "0%"],
                    ["1.5×", "+16.2%", "−16.2%"],
                    ["2×", "+27.7%", "−27.7%"],
                    ["3×", "+43.9%", "−43.9%"],
                  ].map(([ratio, sell, buy]) => (
                    <tr key={ratio}>
                      <td className="px-4 py-2.5 text-foreground">{ratio}</td>
                      <td className="px-4 py-2.5">
                        <Tag
                          variant={
                            sell?.startsWith("+")
                              ? "positive"
                              : sell === "0%"
                                ? "neutral"
                                : "negative"
                          }
                        >
                          {sell}
                        </Tag>
                      </td>
                      <td className="px-4 py-2.5">
                        <Tag
                          variant={
                            buy?.startsWith("+")
                              ? "positive"
                              : buy === "0%"
                                ? "neutral"
                                : "negative"
                          }
                        >
                          {buy}
                        </Tag>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Callout label="Be a seller in shortage markets.">
              If your output commodity is in shortage (demand &gt; supply), you get a large positive
              margin modifier. Watch commodity pages to identify which sector types are underserved,
              then expand into them.
            </Callout>
            <p className="text-body text-muted leading-relaxed">
              <strong className="text-foreground">Retail is special:</strong> Retail sectors take
              only <strong className="text-foreground">25%</strong> of the downside from negative
              commodity input modifiers. They can substitute or absorb shortages better than other
              sectors. Their demand also scales with national GDP growth, making them more sensitive
              to the macro economy.
            </p>
          </section>

          {/* ── 6. Strategies ── */}
          <section className="space-y-4">
            <SectionHeader id="strategies">6. Operating strategies</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Each sector has an <strong className="text-foreground">operating strategy</strong>{" "}
              that changes which commodities it buys and sells (and at what rates), plus a separate{" "}
              <strong className="text-foreground">production policy level</strong> that adjusts the
              volume/margin trade-off. Both are configurable from the CEO Office.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-card-border bg-card p-4 space-y-3">
                <p className="text-body font-semibold text-foreground">Operating strategy</p>
                <p className="text-body text-muted">
                  Each sector type has 3-4 named strategies that change commodity supply/demand
                  rates.
                </p>
                <ul className="space-y-1 text-body text-muted">
                  <li>
                    • Switching costs{" "}
                    <strong className="text-foreground">25% of daily sector revenue</strong>
                  </li>
                  <li>
                    • 12-turn transition with <Tag variant="negative">−5%</Tag> margin penalty
                  </li>
                  <li>• 12-turn cooldown from initiation (matches the transition window)</li>
                </ul>
              </div>
              <div className="rounded-xl border border-card-border bg-card p-4 space-y-3">
                <p className="text-body font-semibold text-foreground">Production policy</p>
                <p className="text-body text-muted">
                  A continuous <strong className="text-foreground">−25 to +25 scale</strong>. You
                  set a target; the active level moves toward it at 1 unit per turn.
                </p>
                <ul className="space-y-1 text-body text-muted">
                  <li>
                    • <strong className="text-foreground">Positive (+25):</strong> More volume,
                    lower margins
                  </li>
                  <li>
                    • <strong className="text-foreground">Zero:</strong> Balanced default
                  </li>
                  <li>
                    • <strong className="text-foreground">Negative (−25):</strong> Less volume,
                    higher margins
                  </li>
                </ul>
              </div>
            </div>
            <Callout>
              Before switching strategy, the confirmation panel shows a per-commodity comparison
              (old vs new rates) and current market status. Use it. Don&apos;t switch into a
              strategy that demands an already-scarce commodity.
            </Callout>
          </section>

          {/* ── 7. Sprawl ── */}
          <section className="space-y-4">
            <SectionHeader id="sprawl">7. Managing sprawl</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Every site uses up to one slot. Sites in small regions use less, but never under{" "}
              {SPRAWL_MIN_SITE_WEIGHT}. Going past {SPRAWL_SECTOR_THRESHOLD} slots applies a{" "}
              <strong className="text-foreground">logistical sprawl penalty</strong> to the margin
              of every site you own, including your best one. Logistics sites pay{" "}
              {Math.round(LOGISTICS_SECTOR_SPRAWL_SCALE * 100)}% of it.
            </p>
            <FormulaBlock>{`Sprawl penalty = ${sprawlPercent(BASE_SPRAWL.penaltyPerPair)} per 2 slots over ${BASE_SPRAWL.threshold}
  doubled to ${sprawlPercent(sprawlLimits(0, true).penaltyPerPair)} per pair if a secondary type is set

Logistics & Operations Strength (LS) raises the threshold and lowers the rate:
  LS = 0   → threshold ${BASE_SPRAWL.threshold}, ${sprawlPercent(BASE_SPRAWL.penaltyPerPair)} per pair
  LS = ${LOGISTICS_MAX_SPRAWL_EFFECT} → threshold ${BEST_SPRAWL.threshold}, ${sprawlPercent(BEST_SPRAWL.penaltyPerPair)} per pair`}</FormulaBlock>
            <div className="overflow-x-auto rounded-xl border border-card-border">
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-card-border bg-card">
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Slots used</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">
                      Over threshold
                    </th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">
                      Penalty (LS 0, no secondary)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60 text-muted">
                  {[
                    [`≤ ${SPRAWL_SECTOR_THRESHOLD}`, "0", "0%"],
                    ...[2, 6, 10, 20].map((over) => [
                      String(SPRAWL_SECTOR_THRESHOLD + over),
                      String(over),
                      sprawlPercent(getSprawlModifier(SPRAWL_SECTOR_THRESHOLD + over, 0, false)),
                    ]),
                  ].map(([total, over, penalty]) => (
                    <tr key={total}>
                      <td className="px-4 py-2.5 text-foreground">{total}</td>
                      <td className="px-4 py-2.5">{over}</td>
                      <td className="px-4 py-2.5">
                        <Tag variant={penalty === "0%" ? "neutral" : "negative"}>{penalty}</Tag>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Callout>
              Invest in <strong className="text-foreground">Logistics & operations strength</strong>{" "}
              before expanding past {SPRAWL_SECTOR_THRESHOLD} slots. At LS{" "}
              {LOGISTICS_MAX_SPRAWL_EFFECT}, your penalty-free threshold rises to{" "}
              {BEST_SPRAWL.threshold} and the rate falls to{" "}
              {sprawlPercent(BEST_SPRAWL.penaltyPerPair)} per pair. Find the spending option in CEO
              Office → Settings.
            </Callout>
            <p className="text-body text-muted leading-relaxed">
              A corporation whose active sites are all in one industry may also pay{" "}
              {Math.round(PURE_SPECIALIST_COST_DISCOUNT * 100)}% less to run them. Your Sectors tab
              says when this applies. Opening a site in a second industry ends it.
            </p>
          </section>

          {/* ── 8. CEO: Salary, Marketing, Policy ── */}
          <section className="space-y-4">
            <SectionHeader id="ceo">8. CEO controls: salary, marketing & policy</SectionHeader>

            <SubHeader>CEO salary</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              You can configure a daily salary for yourself in CEO Office → Settings. The amount is
              deducted from the corporation&apos;s liquid capital each turn (spread evenly over 24
              turns per day) and deposited as personal cash. There&apos;s no enforced minimum or
              maximum, but high salaries drain capital and depress the share price over time.
            </p>

            <SubHeader>Marketing budget & marketing strength</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              Marketing Strength (MS) decides how many plants you can take, and your odds, when you
              split a rival&apos;s sector. It grows each turn based on your daily marketing budget
              (set in CEO Office → Settings).
            </p>
            <FormulaBlock>{`Base growth    = 1 MS/turn (if any spend at all)
Scaled growth  = 0.65 × ln(1 + dailyBudget / 100,000)
  → strong returns up to ~$100k/day; heavy diminishing returns above that
  → both components slow further once MS exceeds 100`}</FormulaBlock>
            <p className="text-body text-muted leading-relaxed">
              Starting MS is 10. Effective range is 0-200+, but MS above ~100 gives diminishing
              capture gains. The marketing budget is deducted from liquid capital each turn like any
              other cost.
            </p>

            <SubHeader>Autopilot & overview view</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              The Overview has an <strong className="text-foreground">Autopilot</strong> switch. You
              stay CEO and can still act by hand. Each turn it sets your marketing, logistics and
              R&D budgets and the dividend, grows plants that sell, pauses plants stuck in a glut,
              and opens new plants when cash allows. It never borrows, picks research, retools,
              sells or closes plants, or buys rivals; anything in those categories is listed for you
              instead. A company on autopilot is not penalised for an inactive CEO, but its
              CEO&apos;s national influence is capped at the standard rate.
            </p>
            <p className="text-body text-muted leading-relaxed">
              The same tab has a <strong className="text-foreground">Simple / Pro</strong> switch,
              also in Settings. Simple shows what needs attention, the core figures at a glance and
              your five biggest sectors; Pro is the full detail view and the default. The choice is
              saved to your account.
            </p>
          </section>

          {/* ── 9. Shares ── */}
          <section className="space-y-4">
            <SectionHeader id="shares">9. Shares & dividends</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              You can trade shares in any corporation from its page, accessible via the stock
              exchange (
              <Link
                href="/stockmarket/us"
                className="text-primary hover:underline font-mono text-body-sm"
              >
                /stockmarket/us
              </Link>{" "}
              or{" "}
              <Link
                href="/stockmarket/uk"
                className="text-primary hover:underline font-mono text-body-sm"
              >
                /stockmarket/uk
              </Link>
              ).
            </p>

            <SubHeader>As CEO: raising capital</SubHeader>
            <ul className="space-y-1.5 text-body text-muted">
              <li>
                <strong className="text-foreground">Public issuance</strong>. Sell up to 50% of
                outstanding shares into the public float. Dilutes your ownership but raises liquid
                capital. A very large issue fills over several turns rather than all at once.
              </li>
              <li>
                <strong className="text-foreground">Self-issuance</strong>. Issue shares to yourself
                at a 15% premium; proceeds go directly to corporate capital.
              </li>
              <li>
                <strong className="text-foreground">Stock splits / reverse splits</strong>. Adjust
                total share count. Market cap and ownership percentages stay the same. All open
                limit orders must be cancelled first.
              </li>
            </ul>

            <SubHeader>Dividends</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              Set your dividend rate (0-25%) in CEO Office → Settings. Dividends are paid pro-rata
              to all shareholders each turn from post-tax income. 12-hour cooldown on rate changes.
            </p>
            <Callout label="High dividends vs. reinvestment:">
              Dividends move money from the corporation to shareholders. Early-stage corps should
              reinvest. Retain capital for expansion and logistics spend. Mature corps with excess
              capital can reward shareholders.
            </Callout>

            <SubHeader>CEO elections</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              When the CEO position is contested, votes are{" "}
              <strong className="text-foreground">weighted by share count</strong>, not
              one-per-holder. A voter with 500,000 shares contributes 500,000 votes. Maintain
              majority ownership (or build a loyal shareholder bloc) to control any leadership vote.
            </p>

            <SubHeader>Board of Directors</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              Shareholders can elect a Board of Directors to oversee corporate governance. Board
              members are chosen through weighted shareholder votes, with super-share holders
              carrying extra voting power. Directors serve fixed terms and can resign at any time.
              The board approves dividend changes, vetoes major acquisitions, calls confidence votes
              on the CEO, and sets investment thresholds. Larger corporations get larger boards.
            </p>
            <Callout label="Board powers:">
              Dividend approval, major deal veto, CEO confidence votes, investment authority, and
              committee oversight (audit, compensation, nomination, executive). Directors receive
              compensation each turn based on their committee roles and board effectiveness.
            </Callout>

            <SubHeader>Shareholder address</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              CEOs can broadcast a message to all current shareholders via CEO Office → Admin
              subtab. Useful for announcing strategy changes or rallying investors. Limited to once
              per 12 hours.
            </p>
          </section>

          {/* ── 10. Bonds ── */}
          <section className="space-y-4">
            <SectionHeader id="bonds">10. Corporate bonds</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Issue bonds to raise capital without diluting equity. Other players and corporations
              can buy them as investments.
            </p>
            <div className="overflow-x-auto rounded-xl border border-card-border">
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-card-border bg-card">
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Parameter</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60 text-muted">
                  {[
                    ["Minimum issuance", "$100,000"],
                    ["Maximum total debt", "2× equity"],
                    ["Maturity options", "1 yr (48 turns), 2 yr (96), 5 yr (240)"],
                    ["Coupon rate", "Auto-set: prime rate + credit spread"],
                    ["Face value per unit", "$1,000"],
                  ].map(([k, v]) => (
                    <tr key={k}>
                      <td className="px-4 py-2.5">{k}</td>
                      <td className="px-4 py-2.5 text-foreground">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <SubHeader>Leverage rating</SubHeader>
            <p className="text-body text-muted leading-relaxed">
              Your leverage rating (0-100, shown as AAA to CCC) is a credit score built from four
              factors: <strong className="text-foreground">debt-to-equity ratio</strong> (is the
              company overleveraged),{" "}
              <strong className="text-foreground">interest coverage ratio</strong> (can it pay
              interest from earnings), <strong className="text-foreground">profitability</strong>{" "}
              (is it actually making money), and{" "}
              <strong className="text-foreground">liquidity</strong> (does it have cash on hand).
              Debt carries most of the weight, so a company with no debt rates AAA even when it is
              losing money: read it as how safely the company can borrow, not how well it is doing.
              A higher rating means a lower credit spread and cheaper borrowing.
            </p>
            <Callout kind="warning" label="Debt ceiling:">
              Total debt cannot exceed 2× equity. If equity shrinks through losses or heavy
              dividends, you may lose issuance capacity or face pressure to retire outstanding
              bonds.
            </Callout>
          </section>

          {/* ── 11. Politics ── */}
          <section className="space-y-4">
            <SectionHeader id="politics">11. The political angle</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              Your corporation lives in states with legislators, governors, and national policies
              that directly affect your margins. The political and economic systems are deeply
              intertwined.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-success/25 bg-success/5 p-4 space-y-2">
                <p className="text-body font-semibold text-success">Legislation that helps</p>
                <ul className="space-y-1 text-body text-muted">
                  <li>
                    • <strong className="text-foreground">Sector subsidies</strong>. +7.5% margin
                    each
                  </li>
                  <li>
                    • <strong className="text-foreground">Infrastructure bills</strong>. Improve
                    grid, roads, broadband
                  </li>
                  <li>
                    • <strong className="text-foreground">Low corporate tax rates</strong>. Straight
                    to the bottom line. Each country now sets two rates: a <strong>domestic</strong>{" "}
                    rate (for corps HQ&apos;d in that country) and a <strong>foreign</strong> rate
                    (for everyone else). When expanding abroad you pay the host country&apos;s
                    foreign rate on those sectors&apos; profits.
                  </li>
                  <li>
                    • <strong className="text-foreground">Crime reduction</strong>. Helps Retail and
                    Real Estate
                  </li>
                  <li>
                    • <strong className="text-foreground">Deficit spending</strong>. +0.5% per 1% of
                    GDP deficit
                  </li>
                </ul>
              </div>
              <div className="rounded-xl border border-error/25 bg-error/5 p-4 space-y-2">
                <p className="text-body font-semibold text-error">Legislation that hurts</p>
                <ul className="space-y-1 text-body text-muted">
                  <li>
                    • <strong className="text-foreground">High corporate tax rates</strong>. The
                    domestic rate on your home country hurts every sector; foreign rates on
                    countries you&apos;ve expanded into hurt only those sectors.
                  </li>
                  <li>
                    • <strong className="text-foreground">Tariffs</strong>. Hurts cross-border
                    operations
                  </li>
                  <li>
                    • <strong className="text-foreground">High sovereign debt</strong>. −15% cap on
                    all margins
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* ── 12. Share Price ── */}
          <section className="space-y-4">
            <SectionHeader id="shareprice">12. How share price works</SectionHeader>
            <p className="text-body text-muted leading-relaxed">
              In multiplayer, share price is recalculated every 15 minutes as a weighted blend of
              three components. Earnings update on the hourly turn:
            </p>
            <p className="text-body text-muted leading-relaxed">
              In short: price blends what the corporation owns (book value) with what it earns,
              valued at a <strong className="text-foreground">P/E multiple</strong> of 6 (a
              price-to-earnings multiple: investors pay $6 of price for every $1 of annual income),
              plus recent price momentum, with owned assets weighted most heavily. Sector profits
              are converted into a lump-sum value using a{" "}
              <strong className="text-foreground">25% discount rate</strong> (the annual return
              investors demand before a future profit stream is worth paying for today).
            </p>
            <FormulaBlock>{`Share price = 0.15 × previousPrice + 0.60 × bookValue + 0.25 × incomeValue

bookValue   = (liquidCapital + income + sectorNPV) ÷ totalShares
incomeValue = (annualIncome ÷ totalShares) × 6    ← P/E multiple of 6
incomeValue is capped at 4 × bookValue

sectorNPV = (yearly sector profit) ÷ 0.25         ← 25% discount rate`}</FormulaBlock>
            <div className="overflow-x-auto rounded-xl border border-card-border">
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-card-border bg-card">
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Component</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">Weight</th>
                    <th className="px-4 py-2.5 text-left font-semibold text-muted">
                      What it rewards
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/60 text-muted">
                  <tr>
                    <td className="px-4 py-2.5">Momentum (previous price)</td>
                    <td className="px-4 py-2.5 text-foreground">15%</td>
                    <td className="px-4 py-2.5">Stability. Prevents violent swings</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5">Book value per share</td>
                    <td className="px-4 py-2.5 text-foreground">60%</td>
                    <td className="px-4 py-2.5">
                      Liquid capital + sector NPV. The actual asset base
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5">Income valuation</td>
                    <td className="px-4 py-2.5 text-foreground">25%</td>
                    <td className="px-4 py-2.5">Profitability at a P/E of 6</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-body text-muted leading-relaxed">
              <strong className="text-foreground">Book value dominates</strong> at 60%. Growing
              sector revenue, protecting margins, and accumulating liquid capital all increase book
              value, which drives share price more reliably than chasing short-term income.
            </p>
          </section>

          {/* ── 13. Quick Tips ── */}
          <section className="space-y-4">
            <SectionHeader id="tips">13. Quick tips</SectionHeader>
            <div className="rounded-xl border border-card-border bg-card p-5">
              <ul className="space-y-3 text-body text-muted">
                {[
                  [
                    "Stay focused.",
                    "A sector outside your focus that sells 1,000 loses at most 75 for sector fit. Your other sectors keep their own rates.",
                  ],
                  [
                    "Scout states before expanding.",
                    "Check unemployment, crime, grid reliability, and corruption on the state page before buying in. High unemployment is actually better for your margins.",
                  ],
                  [
                    "Expand in your home country first.",
                    "The +5% same-country bonus (and +10% in your HQ state) makes domestic expansion significantly cheaper to sustain.",
                  ],
                  [
                    "Don't over-split.",
                    "MS escalation doubles with each split. Wait a turn or two for costs to decay before splitting again.",
                  ],
                  [
                    "Watch the commodity pages.",
                    "If a commodity your sectors supply is in shortage, your margins are boosted. If oversupplied, consider switching strategies.",
                  ],
                  [
                    "Never leave the CEO seat vacant.",
                    "A corp without a CEO loses 10% of its plant capacity every turn, and that capacity is gone, not handed to anyone. Fill vacancies immediately.",
                  ],
                  [
                    "Subsidies stack.",
                    "A federal + state subsidy on your primary sector type = +30 percentage points. Push for both.",
                  ],
                  [
                    "Invest in Logistics & Operations Strength early.",
                    "Raise it before you hit 15 sectors so the threshold is already extended when you need it.",
                  ],
                  [
                    "Use bonds before equity issuance.",
                    "Bonds are cheaper than diluting your shares as long as your credit rating stays healthy.",
                  ],
                  [
                    "Retain capital early, pay dividends later.",
                    "Young corps need capital for expansion and logistics. Once established, dividends reward your holdings.",
                  ],
                  [
                    "Watch national macro.",
                    "Inflation above 2% and sovereign debt above 50% of GDP directly cut your margins. These are worth watching on the national metrics page.",
                  ],
                ].map(([bold, rest]) => (
                  <li key={String(bold)} className="flex gap-2">
                    <span className="mt-0.5 text-primary">•</span>
                    <span>
                      <strong className="text-foreground">{bold}</strong> {rest}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>

        {/* Footer nav */}
        <div className="mt-10 flex items-center justify-between border-t border-card-border pt-6 text-body text-muted">
          <Link
            href="/guides"
            className="flex items-center gap-1.5 hover:text-foreground transition-colors"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 19l-7-7 7-7"
              />
            </svg>
            All guides
          </Link>
          <Link href="/stockmarket/us" className="hover:text-foreground transition-colors">
            NYSE →
          </Link>
        </div>
      </div>
    </div>
  );
}
