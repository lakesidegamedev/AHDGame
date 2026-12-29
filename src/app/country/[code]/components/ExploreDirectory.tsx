import Link from "next/link";

export interface DirectoryRow {
  label: string;
  href: string;
  available: boolean;
  /** Live figure (e.g. "6 active", "4 bills", "4.25%"); null/undefined shows no figure. */
  figure?: string | null;
  /** warning = live-attention figures (e.g. elections under way). */
  figureTone?: "default" | "warning";
  /** Highlighted row (e.g. an active presidential race). */
  highlight?: boolean;
}

export interface DirectoryGroup {
  label: string;
  rows: DirectoryRow[];
}

/**
 * The country's directory: four plain lists (politics, government, economy,
 * nation), each a sentence-case heading over a list of links. A row's live
 * figure sits on the right in body type; a row without one is just its link,
 * and an unavailable row reads "Unavailable".
 *
 * One column on a phone (most players are on one), two on a tablet, and one
 * again beside the page's main column on a wide screen. Rows keep a 44px tap
 * target on phones and tablets.
 */
export function ExploreDirectory({ groups }: { groups: DirectoryGroup[] }) {
  return (
    <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2 lg:grid-cols-1">
      {groups.map((group) => (
        <section key={group.label} className="min-w-0">
          <h3 className="text-body-lg font-semibold text-foreground">{group.label}</h3>
          <ul className="mt-1 divide-y divide-card-border/60">
            {group.rows.map((row) => (
              <li key={row.label}>
                {row.available ? (
                  <Link
                    href={row.href}
                    className="group flex min-h-[44px] lg:min-h-9 items-center justify-between gap-3 py-2 lg:py-1.5"
                  >
                    <span
                      className={`truncate text-body text-foreground underline-offset-4 group-hover:underline ${
                        row.highlight ? "font-semibold" : "font-medium"
                      }`}
                    >
                      {row.label}
                    </span>
                    {row.figure && (
                      <span
                        className={`shrink-0 text-body-sm tabular-nums ${
                          row.figureTone === "warning" ? "text-warning" : "text-muted"
                        }`}
                      >
                        {row.figure}
                      </span>
                    )}
                  </Link>
                ) : (
                  <div className="flex min-h-[44px] lg:min-h-9 items-center justify-between gap-3 py-2 lg:py-1.5">
                    <span className="truncate text-body font-medium text-muted">{row.label}</span>
                    <span className="shrink-0 text-body-sm text-muted">Unavailable</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
