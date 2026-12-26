/** Lightweight skeleton for the banking hub. */
export default function BankingLoading() {
  return (
    <div className="min-h-screen bg-background pb-16" aria-busy="true">
      <main className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6" aria-hidden="true">
        <div className="space-y-2">
          <div className="h-8 w-44 animate-pulse rounded bg-muted" />
          <div className="h-4 w-72 animate-pulse rounded bg-muted" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="h-24 animate-pulse rounded-xl border border-card-border bg-card"
            />
          ))}
        </div>
        <div className="h-80 animate-pulse rounded-xl border border-card-border bg-card" />
      </main>
    </div>
  );
}
