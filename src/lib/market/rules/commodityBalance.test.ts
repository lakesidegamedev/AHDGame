import { describe, expect, it } from "vitest";
import { classifyCommodityBalance } from "./commodityBalance";

describe("classifyCommodityBalance", () => {
  it("marks zero supply and demand as no-trade", () => {
    const result = classifyCommodityBalance({ supply: 0, demand: 0 });
    expect(result).toEqual({
      kind: "no-trade",
      totalSupply: 0,
      newSupply: 0,
      stock: 0,
      totalRatio: null,
      newRatio: null,
      drawingDownStock: false,
    });
  });

  it("marks a real shortage when total supply including old stock is below 95% of demand", () => {
    const result = classifyCommodityBalance({ supply: 90, demand: 100, carriedStock: 15 });
    expect(result.kind).toBe("short");
    expect(result.newSupply + result.stock).toBe(result.totalSupply);
    expect(result.drawingDownStock).toBe(false);
  });

  it("marks a surplus only when new output alone exceeds 105% of demand", () => {
    const result = classifyCommodityBalance({ supply: 150, demand: 100, carriedStock: 10 });
    expect(result.kind).toBe("surplus");
    expect(result.newSupply).toBe(140);
    expect(result.stock).toBe(10);
    expect(result.newSupply + result.stock).toBe(result.totalSupply);
    expect(result.drawingDownStock).toBe(false);
  });

  it("marks old-stock when total supply exceeds 105% and new output roughly matches orders", () => {
    const result = classifyCommodityBalance({ supply: 150, demand: 100, carriedStock: 52 });
    expect(result.kind).toBe("old-stock");
    expect(result.newSupply).toBe(98);
    expect(result.stock).toBe(52);
    expect(result.drawingDownStock).toBe(false);
  });

  it("marks old-stock (never short) when total supply exceeds 105% while new output is below 95%", () => {
    // Reproduces Steel (113,492 / 102,880) and Rare Earths (361 / 312) where
    // carried stock covers demand with excess even as plants cut new output.
    const result = classifyCommodityBalance({
      supply: 113492,
      demand: 102880,
      carriedStock: 25000,
    });
    expect(result.kind).toBe("old-stock");
    expect(result.drawingDownStock).toBe(true);
    expect(result.newSupply + result.stock).toBe(result.totalSupply);
    expect(result.totalRatio).toBeGreaterThan(1.05);
    expect(result.newRatio).toBeLessThan(0.95);
  });

  it("marks balanced (never short) when total supply is within 5% while old stock bridges new output", () => {
    const result = classifyCommodityBalance({ supply: 100, demand: 100, carriedStock: 15 });
    expect(result.kind).toBe("balanced");
    expect(result.drawingDownStock).toBe(true);
    expect(result.newSupply).toBe(85);
    expect(result.newSupply + result.stock).toBe(result.totalSupply);
  });

  it("marks balanced when both total supply and new output sit within 5% of demand", () => {
    const result = classifyCommodityBalance({ supply: 100, demand: 100, carriedStock: 3 });
    expect(result.kind).toBe("balanced");
    expect(result.drawingDownStock).toBe(false);
  });

  it("clamps carried stock to total supply and handles zero demand cleanly", () => {
    const stockOnly = classifyCommodityBalance({ supply: 50, demand: 0, carriedStock: 80 });
    expect(stockOnly.kind).toBe("old-stock");
    expect(stockOnly.stock).toBe(50);
    expect(stockOnly.newSupply).toBe(0);

    const newOnly = classifyCommodityBalance({ supply: 50, demand: 0, carriedStock: 10 });
    expect(newOnly.kind).toBe("surplus");
    expect(newOnly.stock).toBe(10);
    expect(newOnly.newSupply).toBe(40);
  });
});
