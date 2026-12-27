"use client";

export type CabinetTabKey = "overview" | "admin";

/**
 * Overview | Admin tab strip for the cabinet pages. Matches the hairline
 * underline convention and dashed Admin override pill from ExecutiveTabsClient.
 */
export function CabinetTabNav({
  active,
  showAdmin,
  onChange,
}: {
  active: CabinetTabKey;
  showAdmin: boolean;
  onChange: (tab: CabinetTabKey) => void;
}) {
  return (
    <nav
      className="flex items-center gap-1 overflow-x-auto border-b border-card-border"
      aria-label="Cabinet sections"
    >
      <button
        onClick={() => onChange("overview")}
        className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors ${
          active === "overview"
            ? "border-primary text-foreground"
            : "border-transparent text-muted hover:border-card-border hover:text-foreground"
        }`}
        aria-current={active === "overview" ? "page" : undefined}
      >
        Overview
      </button>
      {showAdmin && (
        <div className="ml-auto flex shrink-0 items-center pb-1 pl-2">
          <button
            onClick={() => onChange("admin")}
            className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-1 text-body-sm font-medium transition-colors ${
              active === "admin"
                ? "border border-error/50 bg-error/15 text-error"
                : "border border-dashed border-card-border text-muted hover:border-foreground/30 hover:text-foreground"
            }`}
            aria-current={active === "admin" ? "page" : undefined}
          >
            Admin
          </button>
        </div>
      )}
    </nav>
  );
}
