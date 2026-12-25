/** Lightweight skeleton for country economy pages. */
export default function CountryEconomyLoading() {
  return (
    <div className="min-h-screen bg-background pb-16" aria-busy="true">
      <main className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6" aria-hidden="true">
        <div className="space-y-2">
          <div className="h-8 w-56 animate-pulse rounded bg-muted" />
          <div className="h-4 w-80 max-w-full animate-pulse rounded bg-muted" />
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl border border-card-border bg-card"
            />
          ))}
        </div>
        <div className="h-96 animate-pulse rounded-xl border border-card-border bg-card" />
      </main>
    </div>
  );
}
