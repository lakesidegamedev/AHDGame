import { describe, expect, it } from "vitest";
import { readBaseline } from "./ratchetBaseline";
import {
  BASELINE_PATH,
  adminRoutePattern,
  collectAdminReferences,
  findRegressions,
  findUnreferencedRoutes,
  lowerBaseline,
  scanRepo,
  type AdminRouteBaseline,
} from "./unreferencedAdminRoutesRatchet";

describe("admin route references", () => {
  it("extracts complete paths from static and interpolated URL literals", () => {
    const source = [
      'fetch("/api/admin/one?search=test");',
      'fetch("https://example.com/api/admin/two/#section");',
      "fetch(`${origin}/api/admin/country/${pick({ id: 1 })}/elections?${params}`);",
      "fetch(`/api/admin/two${search}`);",
      'fetch("/other?next=/api/admin/ignored");',
      '// fetch("/api/admin/comment");',
      'const log = "Missing /api/admin/embedded";',
    ].join("\n");
    expect(collectAdminReferences("src/ui.tsx", source)).toEqual([
      "/api/admin/one",
      "/api/admin/two",
      "/api/admin/country/${}/elections",
      "/api/admin/two${}",
    ]);
  });

  it("matches concrete and interpolated segments exactly", () => {
    const pattern = adminRoutePattern("/api/admin/country/[code]/region/[id]/status");
    expect(pattern.test("/api/admin/country/us/region/${}/status")).toBe(true);
    expect(pattern.test("/api/admin/country/${}/region/ny/status")).toBe(true);
    for (const path of [
      "/api/admin/country/us/region//status",
      "/api/admin/country/us/region/ny/status-other",
      "/api/admin/country/us/region/ny/status/more",
    ]) {
      expect(pattern.test(path)).toBe(false);
    }
    expect(adminRoutePattern("/api/admin/tasks/[[...id]]").test("/api/admin/tasks")).toBe(true);
    expect(adminRoutePattern("/api/admin/tasks/[...id]").test("/api/admin/tasks")).toBe(false);
    expect(adminRoutePattern("/api/admin/tasks/[...id]").test("/api/admin/tasks/a/b")).toBe(true);
  });

  it("prefers exact routes and ignores a handler's own reference", () => {
    const routes = new Map([
      ["/api/admin/a", "a/route.ts"],
      ["/api/admin/a/[param]", "a/[param]/route.ts"],
      ["/api/admin/a/exact", "a/exact/route.ts"],
      ["/api/admin/x", "x/route.ts"],
    ]);
    expect(
      findUnreferencedRoutes(routes, [
        ["client.ts", ["/api/admin/a/exact", "/api/admin/x${}", "/api/admin/a-suffix"]],
        ["a/route.ts", ["/api/admin/a"]],
      ])
    ).toEqual(["/api/admin/a", "/api/admin/a/[param]"]);
    expect(
      findUnreferencedRoutes(routes, [["scripts/call.ts", ["/api/admin/a/${}"]]])
    ).not.toContain("/api/admin/a/[param]");
  });

  it("prefers fixed segments and accepts an appended query on a dynamic route", () => {
    const routes = new Map([
      ["/api/admin/[section]/status", "general.ts"],
      ["/api/admin/regions/[id]", "regions.ts"],
      ["/api/admin/regions/list", "list.ts"],
      ["/api/admin/country/[code]/elections", "elections.ts"],
    ]);
    expect(
      findUnreferencedRoutes(routes, [
        [
          "client.ts",
          [
            "/api/admin/regions/status",
            "/api/admin/regions/list${}",
            "/api/admin/country/${}/elections${}",
          ],
        ],
      ])
    ).toEqual(["/api/admin/[section]/status"]);
  });

  it("allows explicit exemptions and only lowers legacy orphan entries", () => {
    const baseline = {
      note: "Fixture",
      manualHealAllowlist: ["/manual"],
      externalOpsAllowlist: ["/external"],
      unreferenced: ["/old", "/fixed"],
    };
    const current = ["/manual", "/external", "/old", "/new"];
    expect(findRegressions(baseline, current)).toEqual(["/new"]);
    expect(lowerBaseline(baseline, current)).toEqual({ ...baseline, unreferenced: ["/old"] });
  });

  it("stays within the repository baseline", () => {
    expect(findRegressions(readBaseline<AdminRouteBaseline>(BASELINE_PATH), scanRepo())).toEqual(
      []
    );
  });
});
