/** Sized placeholder matching MarketHub layout so hydration does not shift sections. */
export default function MarketLoading() {
  return (
    <div className="min-h-screen bg-background pb-16" aria-busy="true">
      <main className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="h-8 w-36 animate-pulse rounded-md bg-muted" aria-hidden="true" />
          <div className="h-9 w-36 animate-pulse rounded-lg bg-muted" aria-hidden="true" />
        </div>

        <section aria-hidden="true" className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="h-7 w-32 animate-pulse rounded-md bg-muted" />
            <div className="h-8 w-28 animate-pulse rounded-md bg-muted" />
          </div>
          <div className="flex justify-end">
            <div className="h-8 w-64 animate-pulse rounded-md bg-muted" />
          </div>
          <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-sm">
            <div className="space-y-2 border-b border-card-border px-4 pt-4 pb-3">
              <div className="h-5 w-48 animate-pulse rounded bg-muted" />
              <div className="h-4 w-3/4 max-w-xl animate-pulse rounded bg-muted" />
              <div className="h-5 w-40 animate-pulse rounded bg-muted" />
              <div className="h-7 w-72 animate-pulse rounded bg-muted" />
            </div>
            <div className="px-4 pt-3">
              <div className="mb-2 h-4 w-56 animate-pulse rounded bg-muted" />
              <div className="mb-2 h-4 w-48 animate-pulse rounded bg-muted" />
              <div className="h-60 w-full animate-pulse rounded bg-muted sm:h-80" />
            </div>
            <div className="mt-3 border-t border-card-border px-4 py-2">
              <div className="h-8 w-full animate-pulse rounded bg-muted" />
            </div>
          </div>
        </section>

        <div
          className="flex gap-2 overflow-hidden border-b border-card-border pb-2"
          aria-hidden="true"
        >
          {Array.from({ length: 7 }).map((_, idx) => (
            <div key={idx} className="h-6 w-20 shrink-0 animate-pulse rounded bg-muted" />
          ))}
        </div>

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-56 animate-pulse rounded-xl border border-card-border bg-card p-4 shadow-card"
            />
          ))}
        </div>
      </main>
    </div>
  );
}
