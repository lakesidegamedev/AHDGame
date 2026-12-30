import type { CountryCreationInfo } from "@/lib/registration/types";

interface CountryLimitNoticeProps {
  fullCountries: CountryCreationInfo[];
  /** Open countries with the most offices no player holds. */
  suggestedCountries: CountryCreationInfo[];
  onSelect: (countryId: string) => void;
}

/** Says which countries are full, why, and where there is room instead. */
export function CountryLimitNotice({
  fullCountries,
  suggestedCountries,
  onSelect,
}: CountryLimitNoticeProps) {
  const names = fullCountries.map((c) => c.name);
  const subject =
    names.length === 1
      ? `${names[0]} is`
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are`;
  return (
    <div
      role="status"
      className="mb-3 rounded-xl border border-card-border bg-card-muted/60 px-4 py-3 text-body-sm text-foreground"
    >
      <p className="font-semibold">{subject} full for now</p>
      <p className="mt-1 text-muted">
        A country pauses new arrivals when it holds 30% or more of active players. Places open again
        as players leave or go inactive.
      </p>
      {suggestedCountries.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-muted">Most open seats:</span>
          {suggestedCountries.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelect(c.id)}
              className="inline-flex min-h-[2.75rem] items-center rounded-xl border border-card-border bg-card px-4 font-medium text-foreground transition-colors hover:border-primary/50"
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
