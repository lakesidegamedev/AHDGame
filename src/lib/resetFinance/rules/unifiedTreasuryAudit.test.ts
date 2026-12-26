import { describe, expect, it } from "vitest";
import {
  CABINET_V2_2027_MAJORS,
  evaluateUnifiedTreasuryAudit,
  FULL_SIM_2027_MAJORS,
  LEGACY_FUNDED_2027_MAJORS,
} from "./unifiedTreasuryAudit";

describe("evaluateUnifiedTreasuryAudit", () => {
  it("passes cleanly for all six 2027 full-sim majors when Cabinet v2 and legacy funded ledgers have zero drift", () => {
    const report = evaluateUnifiedTreasuryAudit([
      ...CABINET_V2_2027_MAJORS.map((countryId) => ({
        countryId,
        cabinetVersion: "v2" as const,
        resetCashLocal: 250_000,
        legacyCashLocal: 0,
      })),
      ...LEGACY_FUNDED_2027_MAJORS.map((countryId) => ({
        countryId,
        cabinetVersion: "v1" as const,
        resetCashLocal: null,
        legacyCashLocal: 180_000,
      })),
    ]);

    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect([...report.countries.map((c) => c.countryId)].sort()).toEqual(
      [...FULL_SIM_2027_MAJORS].sort()
    );
    expect(
      report.countries
        .filter((c) => c.canonicalLedger === "resetNationalTreasuries")
        .map((c) => c.countryId)
    ).toEqual(["US", "CA", "UK", "JP"]);
    expect(
      report.countries
        .filter((c) => c.canonicalLedger === "federalBudget.treasuryCashLocal")
        .map((c) => c.countryId)
    ).toEqual(["DE", "CN"]);
  });

  it("flags dual-ledger drift when a Cabinet v2 major also holds non-zero legacy treasuryCashLocal", () => {
    const report = evaluateUnifiedTreasuryAudit([
      {
        countryId: "UK",
        cabinetVersion: "v2",
        resetCashLocal: 500_000,
        legacyCashLocal: 25_000,
      },
    ]);

    expect(report.ok).toBe(false);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0]).toMatchObject({
      countryId: "UK",
      kind: "dual_ledger_drift",
    });
  });

  it("flags missing resetNationalTreasuries row for a Cabinet v2 major", () => {
    const report = evaluateUnifiedTreasuryAudit([
      {
        countryId: "JP",
        cabinetVersion: "v2",
        resetCashLocal: null,
        legacyCashLocal: 0,
      },
    ]);

    expect(report.ok).toBe(false);
    expect(report.issues[0]).toMatchObject({
      countryId: "JP",
      kind: "missing_reset_treasury",
    });
  });

  it("flags dual-ledger drift and negative cash for non-v2 majors", () => {
    const report = evaluateUnifiedTreasuryAudit([
      {
        countryId: "DE",
        cabinetVersion: "v1",
        resetCashLocal: 10_000,
        legacyCashLocal: 50_000,
      },
      {
        countryId: "CN",
        cabinetVersion: "v1",
        resetCashLocal: null,
        legacyCashLocal: -500,
      },
    ]);

    expect(report.ok).toBe(false);
    expect(report.issues.map((i) => [i.countryId, i.kind])).toEqual([
      ["DE", "dual_ledger_drift"],
      ["CN", "negative_cash"],
    ]);
  });
});
