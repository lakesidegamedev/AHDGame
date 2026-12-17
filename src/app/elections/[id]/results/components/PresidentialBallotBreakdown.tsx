import type { ElectionResultsResponse } from "@/lib/elections/liveResults/types";

const ballotShares = [
  { label: "Listed candidates", share: "98.0%" },
  { label: "Write-ins", share: "0.5%" },
  { label: "Other minor parties", share: "1.0%" },
  { label: "Spoiled ballots", share: "0.5%" },
] as const;

export function PresidentialBallotBreakdown({ data }: { data: ElectionResultsResponse }) {
  const { election, summary } = data;
  if (
    election.electionType !== "president" ||
    election.status !== "resolved" ||
    election.ballotLabel ||
    summary.totalVotes <= 0
  ) {
    return null;
  }

  return (
    <section
      className="rounded-xl border border-card-border bg-card p-5"
      aria-label="Modeled presidential ballot breakdown"
    >
      <h3 className="text-body-lg font-semibold">Modeled ballot breakdown</h3>
      <p className="mt-1 text-body-sm text-muted">
        Estimated shares of all ballots. Certified candidate totals are shown separately.
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {ballotShares.map(({ label, share }) => (
          <div key={label}>
            <dt className="text-body-sm text-muted">{label}</dt>
            <dd className="text-body font-semibold tabular-nums">{share}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
