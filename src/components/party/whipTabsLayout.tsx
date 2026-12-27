"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState, type ReactNode } from "react";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { useRuntimeCountryConfig } from "@/hooks/useRuntimeCountryConfig";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";

export type WhipSubTarget = "bills" | "leadership" | "cabinet";

export interface WhipTabsLayoutProps {
  countryId: string;
  isNational: boolean;
  includeSubNationalChamber?: boolean;
  /** Render bill content for the given chamber key. */
  renderBills: (chamberKey: string) => ReactNode;
  renderLeadership: () => ReactNode;
  renderCabinet?: () => ReactNode;
  preferredBillChamberKey?: string;
}

/**
 * Shared Bills/Leadership/Cabinet sub-sub-tab shell used by both
 * PlayerWhipPanel and NppWhipPanel. Chamber chips appear only under Bills
 * and are derived from country config per the spec's country-chamber table.
 */
export function WhipTabsLayout({
  countryId,
  isNational,
  includeSubNationalChamber = true,
  renderBills,
  renderLeadership,
  renderCabinet,
  preferredBillChamberKey,
}: WhipTabsLayoutProps) {
  const t = useTranslations("parties.whips");
  const config = getCountryClientConfig(countryId.toUpperCase() as CountryId);
  const { config: runtime } = useRuntimeCountryConfig(countryId);

  const chamberChips = useMemo(() => {
    const chips: Array<{ key: string; label: string }> = [];
    if (config.upperElectionSystem && config.legislature.upperChamber) {
      chips.push({
        key: config.legislature.upperChamber.key,
        label: config.legislature.upperChamber.shortName,
      });
    }
    chips.push({
      key: config.legislature.lowerChamber.key,
      label: config.legislature.lowerChamber.shortName,
    });
    if (includeSubNationalChamber && config.subNationalChamber) {
      chips.push({
        key: isNational ? "stateLegislature" : config.subNationalChamber.key,
        label: config.subNationalChamber.shortName,
      });
    }
    return chips;
  }, [config, includeSubNationalChamber, isNational]);

  // Runtime governmentType so a post-Stage-4 conversion shows/hides the
  // Cabinet tab accordingly (Cabinet appointments exist for presidential
  // systems). Falls back to seed config while the fetch loads — same
  // value pre-conversion, so no visible flash for unconverted countries.
  const runtimeGovType = runtime?.governmentType ?? config.governmentType;
  const showCabinet = runtimeGovType === "presidential" && renderCabinet !== undefined;

  const [subTarget, setSubTarget] = useState<WhipSubTarget>("bills");
  const [userSelectedChamberKey, setUserSelectedChamberKey] = useState<string | null>(null);
  const chamberKey =
    userSelectedChamberKey ?? preferredBillChamberKey ?? chamberChips[0]?.key ?? "house";

  const targets: Array<{ key: WhipSubTarget; label: string; show: boolean }> = [
    { key: "bills", label: "Bills", show: true },
    { key: "leadership", label: "Leadership", show: true },
    {
      key: "cabinet",
      label: countryHasFeature("usUi", config.id) ? t("nominationsTab") : "Cabinet",
      show: showCabinet,
    },
  ];

  return (
    <div className="space-y-4">
      <div role="tablist" className={`${PILL_TRACK} w-fit`}>
        {targets
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={subTarget === t.key}
              onClick={() => setSubTarget(t.key)}
              className={`whitespace-nowrap px-4 py-1.5 text-body ${pillClass(subTarget === t.key)}`}
            >
              {t.label}
            </button>
          ))}
      </div>

      {subTarget === "bills" && (
        <>
          <div className="flex flex-wrap gap-4 overflow-x-auto border-b border-card-border">
            {chamberChips.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setUserSelectedChamberKey(c.key)}
                className={`whitespace-nowrap border-b-2 px-1 pb-2 pt-1 text-body-sm font-medium transition-colors ${
                  chamberKey === c.key
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:text-foreground"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
          {renderBills(chamberKey)}
        </>
      )}

      {subTarget === "leadership" && renderLeadership()}
      {subTarget === "cabinet" && showCabinet && renderCabinet!()}
    </div>
  );
}
