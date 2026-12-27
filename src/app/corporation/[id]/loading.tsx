/** Lightweight skeleton for corporation detail navigation. */
export default function CorporationLoading() {
  return (
    <div className="min-h-screen bg-background pb-16" aria-busy="true">
      <div className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6" aria-hidden="true">
        <div className="flex flex-wrap items-center gap-4">
          <div className="h-14 w-14 animate-pulse rounded-xl bg-muted" />
          <div className="space-y-2">
            <div className="h-7 w-64 animate-pulse rounded bg-muted" />
            <div className="h-4 w-44 animate-pulse rounded bg-muted" />
          </div>
        </div>
        <div className="flex gap-2 overflow-hidden border-b border-card-border pb-2">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-7 w-24 shrink-0 animate-pulse rounded bg-muted" />
          ))}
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
      </div>
    </div>
  );
}
