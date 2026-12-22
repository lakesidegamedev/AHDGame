import type { Metadata } from "next";
import Link from "next/link";
import { publicPageMetadata } from "@/lib/siteMetadata";

export const metadata: Metadata = publicPageMetadata({
  title: "API automation guide | A House Divided",
  description:
    "What A House Divided API keys can and cannot automate: fund transfers, forex orders, donations, plus the security checklist and how to get started with a scoped key.",
  pathname: "/guides/api-automation",
});

export default function ApiAutomationGuidePage() {
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-10">
      <nav className="mb-6 flex items-center gap-1.5 text-body text-muted">
        <Link href="/guides" className="hover:text-foreground transition-colors">
          Guides
        </Link>
        <span>/</span>
        <span className="text-foreground">API automation</span>
      </nav>

      <h1 className="text-display font-bold">API automation guide</h1>
      <p className="mt-2 text-body text-muted">Last updated: September 3, 2026 (UTC)</p>

      <section className="mt-8 space-y-3 rounded-2xl border border-card-border bg-card/70 p-6">
        <h2 className="text-heading font-semibold">What this covers</h2>
        <p className="text-body text-muted">
          A House Divided exposes a read API (world state, markets, elections, politicians) and a
          narrow set of write endpoints for money movement, so players can build Discord bots,
          trading dashboards, and portfolio trackers on top of the live simulation. This page covers
          what scoped keys are allowed to do and how to handle them safely. For the full endpoint
          reference (routes, parameters, response shapes, and example requests), see the{" "}
          <a
            className="text-primary underline"
            href="https://docs.lakesidegames.net/api/public-v1.html"
            target="_blank"
            rel="noopener noreferrer"
          >
            complete API documentation
          </a>
          .
        </p>
      </section>

      <section className="mt-6 space-y-3 rounded-2xl border border-card-border bg-card/70 p-6">
        <h2 className="text-heading font-semibold">What you can read</h2>
        <p className="text-body text-muted">
          Public-scope keys can read the live game clock, countries and regions, national metrics
          and budgets, governments, elections, legislation, referendums, international
          organizations, trade restrictions and flows, sovereign risk, historical economic and
          fiscal series, conflicts, corporations, stocks, bonds, commodities, funds, and forex.
        </p>
        <p className="text-body text-muted">
          Start with <code>/api/public/v1/meta</code> for the machine-readable route catalog. The
          catalog is tested against the route tree, so it cannot silently omit an implemented v1
          endpoint. OpenAPI clients can load the complete contract from{" "}
          <code>/api/public/v1/openapi.json</code>.
        </p>
      </section>

      <section className="mt-8 space-y-3 rounded-2xl border border-card-border bg-card/70 p-6">
        <h2 className="text-heading font-semibold">What API keys can do</h2>
        <p className="text-body text-muted">
          View endpoints accept any personal API key (public or private scope) sent in the{" "}
          <code>X-API-Key</code> header. Write endpoints require a <code>private</code> scope key.
          To check which scope a key has and what it is allowed to do, call{" "}
          <code>GET /api/v1/key</code> with the key: it reports the key&apos;s scope, allowed
          operations, and usage metadata, and never returns the secret itself.
        </p>
        <div className="mt-2 space-y-2">
          <p className="text-body font-medium">Allowed via automation:</p>
          <ul className="list-disc space-y-1 pl-5 text-body text-muted">
            <li>Campaign donations</li>
            <li>Character-to-character fund transfers</li>
            <li>Forex limit orders and market exchanges</li>
            <li>Party and coalition fund transfers</li>
          </ul>
        </div>
        <div className="mt-2 space-y-2">
          <p className="text-body font-medium">Not permitted via automation:</p>
          <ul className="list-disc space-y-1 pl-5 text-body text-muted">
            <li>Political actions (campaign, advertise, fundraise, polls, etc.)</li>
            <li>Economy attacks and sector captures</li>
            <li>Election endorsements</li>
            <li>Any endpoint that changes game-state beyond fund transfers</li>
          </ul>
        </div>
      </section>

      <section className="mt-6 space-y-3 rounded-2xl border border-card-border bg-card/70 p-6">
        <h2 className="text-heading font-semibold">Rate limits</h2>
        <p className="text-body text-muted">
          Read endpoints are limited per key, per endpoint, in a one-minute window. The base
          allowance is 60 requests per minute. Supporter+ keys get 1.5x that (90/min) and
          Supporter++ keys 3x (180/min), applied automatically to every key the account owns for as
          long as the pledge is active. Write endpoints keep their own limits: 20/min for transfers
          and 30/min for forex.
        </p>
        <p className="text-body text-muted">
          Every response carries <code>X-RateLimit-Limit</code>, <code>X-RateLimit-Remaining</code>,
          and <code>X-RateLimit-Reset</code>, so read your live allowance from the headers rather
          than hardcoding it. Over the limit you get HTTP 429 with a <code>Retry-After</code>{" "}
          header. <code>/api/public/v1/meta</code> lists the current allowance for each tier.
        </p>
      </section>

      <section className="mt-6 space-y-3 rounded-2xl border border-card-border bg-card/70 p-6">
        <h2 className="text-heading font-semibold">Security checklist</h2>
        <ul className="list-disc space-y-2 pl-5 text-body text-muted">
          <li>Store keys in environment variables, never in public repos.</li>
          <li>Use one key per app or bot for easier revocation.</li>
          <li>Revoke keys immediately if leaked or shared accidentally.</li>
          <li>Treat full-access keys like your account password.</li>
        </ul>
      </section>

      <section className="mt-6 space-y-3 rounded-2xl border border-card-border bg-card/70 p-6">
        <h2 className="text-heading font-semibold">Common integration patterns</h2>
        <p className="text-body text-muted">
          Most player-built tools fall into three categories: read-only Discord bots that post
          hourly turn summaries, spreadsheet or web dashboards that track commodity and bond yields
          across countries, and automated treasury scripts that rebalance forex positions or
          distribute party campaign grants. Because the simulation ticks once every real hour,
          polling once per turn after the turn timestamp advances gives you fresh numbers while
          staying well below the per-minute rate limit.
        </p>
        <p className="text-body text-muted">
          When building a read-only bot or market tracker, always prefer a <code>public</code> scope
          key. If a public key is accidentally exposed, it cannot move funds or place orders on your
          account. Reserve <code>private</code> scope keys for dedicated scripts running in a locked
          environment, and check <code>GET /api/v1/key</code> on startup so your script fails fast
          if a key was rotated or lacks the required scope.
        </p>
      </section>

      <section className="mt-6 space-y-3 rounded-2xl border border-card-border bg-card/70 p-6">
        <h2 className="text-heading font-semibold">Handling errors and retries cleanly</h2>
        <p className="text-body text-muted">
          Well-behaved clients inspect both HTTP status codes and rate-limit headers before
          retrying. A <code>429 Too Many Requests</code> response includes a{" "}
          <code>Retry-After</code> header telling you how many seconds to wait before sending the
          next request. Tight retry loops without backoff will stay rate-limited and waste your
          allowance. For write endpoints such as transfers and forex orders, log the response
          payload and verify your updated balance via a read call before retrying after a network
          timeout so you do not submit duplicate orders.
        </p>
      </section>

      <section className="mt-6 space-y-3 rounded-2xl border border-card-border bg-card/70 p-6">
        <h2 className="text-heading font-semibold">Getting started</h2>
        <ol className="list-decimal space-y-2 pl-5 text-body text-muted">
          <li>Create a key from Settings &gt; API Keys and pick the narrowest scope you need.</li>
          <li>Copy it once and save it in your bot or app secret store.</li>
          <li>
            Send your key in the <code>X-API-Key</code> header on every request, and inspect{" "}
            <code>/api/public/v1/meta</code> to discover live routes and tier limits.
          </li>
        </ol>
        <p className="text-body">
          Return to{" "}
          <Link className="text-primary underline" href="/settings">
            Settings
          </Link>
          .
        </p>
      </section>
    </main>
  );
}
