"use client";

import { CountryFlag } from "@/components/CountryFlag";
import type { OpenableCountry } from "@/lib/world/openCountries";

/** Chooses which countries players may join when the world starts. */
export function OpenCountriesPicker({
  countries,
  open,
  onChange,
  disabled,
}: {
  countries: readonly OpenableCountry[];
  /** Null uses the era's default countries. */
  open: readonly string[] | null;
  onChange: (open: string[] | null) => void;
  disabled: boolean;
}) {
  const defaults = countries.filter((country) => country.openByDefault).map(({ id }) => id);
  const chosen: readonly string[] = open ?? defaults;
  const ready = countries.filter((country) => !country.blocked);
  const toggle = (id: string) =>
    onChange(chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id]);
  const shortcut = "text-body-sm text-primary hover:underline disabled:opacity-50";
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-body-sm font-medium text-muted">
          Players can join {chosen.length} of {countries.length} countries
        </p>
        <div className="flex gap-4">
          <button
            type="button"
            className={shortcut}
            disabled={disabled}
            onClick={() => onChange(ready.map(({ id }) => id))}
          >
            Open all that are ready
          </button>
          <button
            type="button"
            className={shortcut}
            disabled={disabled || open === null}
            onClick={() => onChange(null)}
          >
            Use the usual list
          </button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {countries.map(({ id, name, blocked }) => {
          const on = chosen.includes(id);
          return (
            <button
              key={id}
              type="button"
              aria-label={name}
              aria-pressed={on}
              disabled={disabled || blocked !== null}
              title={blocked ?? undefined}
              onClick={() => toggle(id)}
              className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-body-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                on
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-card-border text-muted hover:text-foreground"
              }`}
            >
              <CountryFlag country={id} size="sm" />
              {name}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-body-sm text-muted">
        {chosen.length === 0
          ? "Choose at least one country."
          : "The computer runs every other country. Faded countries are not finished for this era."}
      </p>
    </div>
  );
}
