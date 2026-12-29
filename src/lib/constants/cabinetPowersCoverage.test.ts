import { describe, expect, it } from "vitest";
import { getCabinetMechanics } from "./cabinetMechanics";
import { getMinisterialOrders } from "./cabinetOrders";
import { getCabinetCountryIds, getCabinetPositions } from "./cabinetPositions";
import { ENERGY_POSITION_BY_COUNTRY } from "./cabinetEnergy";
import { ESTATE_PORTFOLIO_BY_COUNTRY } from "./cabinetEstatesTables";
import { INFRA_POSITION_BY_COUNTRY } from "./cabinetInfraTables";
import { COUNTRY_CLIENT_CONFIGS } from "./countryClientConfig";
import type { CountryId } from "./countriesCore";
import { FOREIGN_AFFAIRS_POSITION_BY_COUNTRY } from "./internationalOrganizations";
import { metricCategories } from "./metricDefinitions";
import { DEFENSE_POSITION_BY_COUNTRY } from "./military";
import { isMacroMetricPath } from "@/lib/macroMetrics/paths";
import { CABINET_KEY_TO_POLITICAL } from "@/lib/politicalMetrics/cabinetResidual";
import { AID_PRIORITY_EFFECTS, TRADE_ENVOY_EFFECTS } from "@/lib/cabinet/foreignSettingEffects";
import { resolveMetricPath } from "@/lib/cabinet/resolveMetricPath";

const countries = getCabinetCountryIds();
const seats = countries.flatMap((countryId) =>
  getCabinetPositions(countryId).map((position) => ({ countryId, positionId: position.id }))
);
const KNOWN = new Set(
  metricCategories.flatMap((category) => category.metrics.map((m) => `${category.id}.${m.id}`))
);
/** Routed to the central bank by the turn instead of a metric. */
const INFLATION_LEAVES = new Set(["inflationRate", "inflationPressure"]);

/**
 * Older cabinets key some effects on approval, which no effect can move. Pointing
 * them at real metrics is a balance decision (see cabinetTierEffects.test.ts), so
 * they are exempt here. Seats on the shared powers must not use it.
 */
const KNOWN_UNROUTED = "governmentApproval";

/** True when the turn does something with this path, not just when it exists. */
function lands(path: string): boolean {
  const leaf = path.slice(path.lastIndexOf(".") + 1);
  if (INFLATION_LEAVES.has(leaf)) return true;
  if (CABINET_KEY_TO_POLITICAL[leaf]) return true;
  return isMacroMetricPath(path) && KNOWN.has(path);
}

describe("every minister has something to do", () => {
  it("gives every seat its own power", () => {
    const idle = seats
      .filter(({ countryId, positionId }) => {
        // Runs its own console with agents and operations.
        if (positionId === "director_of_intelligence") return false;
        const m = getCabinetMechanics(countryId, positionId);
        return !(
          m &&
          (m.tierSetting ||
            m.tierSettings?.length ||
            m.regionalTarget ||
            m.allocation ||
            m.advocacy ||
            m.emergency ||
            getMinisterialOrders(countryId, positionId).length > 0)
        );
      })
      .map((s) => `${s.countryId}:${s.positionId}`);
    expect(idle).toEqual([]);
  });

  it("gives every seat orders to issue", () => {
    const missing = seats
      .filter(({ positionId }) => positionId !== "director_of_intelligence")
      .filter((s) => getMinisterialOrders(s.countryId, s.positionId).length === 0)
      .map((s) => `${s.countryId}:${s.positionId}`);
    expect(missing).toEqual([]);
  });

  it("points every special office at a seat the country has", () => {
    const wrong: string[] = [];
    const check = (label: string, countryId: string, positionId: string | null | undefined) => {
      if (!positionId || !countries.includes(countryId)) return;
      if (!getCabinetPositions(countryId).some((p) => p.id === positionId))
        wrong.push(`${label} ${countryId}:${positionId}`);
    };
    for (const id of countries) {
      const country = id as CountryId;
      check("finance", id, COUNTRY_CLIENT_CONFIGS[country]?.financeMinisterCabinetId);
      check("foreign", id, FOREIGN_AFFAIRS_POSITION_BY_COUNTRY[country]);
      check("defense", id, DEFENSE_POSITION_BY_COUNTRY[country]);
      check("energy", id, ENERGY_POSITION_BY_COUNTRY[country]);
      check("transport", id, INFRA_POSITION_BY_COUNTRY[country]);
      for (const seat of Object.keys(ESTATE_PORTFOLIO_BY_COUNTRY[country] ?? {}))
        check("estate", id, seat);
    }
    expect(wrong).toEqual([]);
  });

  it("only changes metrics the game tracks", () => {
    const dead = new Set<string>();
    for (const { countryId, positionId } of seats) {
      const m = getCabinetMechanics(countryId, positionId);
      const own = m ? [...m.nationalMetrics, ...m.regionalMetrics] : [];
      const metrics = [
        ...(m?.tierSetting ? [m.tierSetting] : []),
        ...(m?.tierSettings ?? []),
      ].flatMap((tier) => tier.options.flatMap((o) => Object.keys(o.effects)));
      for (const effects of [
        m?.regionalTarget?.effects,
        m?.regionalTarget?.nonTargetEffects,
        m?.advocacy?.effects,
        m?.emergency?.effects,
        m?.emergency?.sideEffects,
      ])
        metrics.push(...Object.keys(effects ?? {}));
      for (const order of getMinisterialOrders(countryId, positionId))
        metrics.push(...order.effects.map((e) => e.metric));
      for (const metric of metrics) {
        const path = resolveMetricPath(metric, own);
        if (metric !== KNOWN_UNROUTED && !lands(path))
          dead.add(`${countryId}:${positionId}:${metric}`);
      }
    }
    for (const effects of [TRADE_ENVOY_EFFECTS, ...Object.values(AID_PRIORITY_EFFECTS)])
      for (const metric of Object.keys(effects)) if (!lands(metric)) dead.add(metric);
    expect([...dead]).toEqual([]);
  });
});
