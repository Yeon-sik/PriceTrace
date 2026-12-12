import { describe, expect, it } from "vitest";
import { mergeTrendPoints, orderedSellerPoints, summarizeSellerPrices, type SellerPricePoint } from "./seller-price-insights";

function point(sellerLabel: string, observedAt: string, priceKrw: number, confidence: SellerPricePoint["confidence"] = "high"): SellerPricePoint {
  return { sellerLabel, observedAt, priceKrw, confidence, source: "receipt" };
}

describe("seller price insights", () => {
  it("ranks sellers by each seller's latest observation rather than an old historical minimum", () => {
    const summaries = summarizeSellerPrices([
      point("판매처 A", "2026-06-01", 500),
      point("판매처 A", "2026-07-01", 2_000),
      point("판매처 B", "2026-07-02", 1_000),
    ]);

    expect(summaries.map((summary) => summary.sellerLabel)).toEqual(["판매처 B", "판매처 A"]);
    expect(summaries[1]).toMatchObject({ latestPriceKrw: 2_000, minimumPriceKrw: 500 });
  });

  it("calculates the previous change only within the same seller", () => {
    const summaries = summarizeSellerPrices([
      point("판매처 A", "2026-07-01", 1_000),
      point("판매처 B", "2026-07-02", 5_000),
      point("판매처 A", "2026-07-03", 1_200),
    ]);

    const sellerA = summaries.find((summary) => summary.sellerLabel === "판매처 A");
    expect(sellerA).toMatchObject({ previousPriceKrw: 1_000, changeKrw: 200, changePercent: 20 });
  });

  it("selects the package from the winning seller's latest snapshot, including same-date ties", () => {
    const old = { ...point("A", "2026-01-01", 100), packagePriceKrw: 500, packageLabel: "500g" };
    const latest = { ...point("A", "2026-02-01", 300), packagePriceKrw: 600, packageLabel: "200g" };
    const expensive = { ...point("B", "2026-01-10", 250), packagePriceKrw: 250, packageLabel: "100g" };
    const winner = { ...point("B", "2026-01-10", 200), packagePriceKrw: 2000, packageLabel: "1kg" };
    const [best] = summarizeSellerPrices([old, latest, expensive, winner]);

    expect(best).toMatchObject({ sellerLabel: "B", latestPriceKrw: 200, latestObservedAt: "2026-01-10" });
    expect(best.latestPoint).toBe(winner);
  });

  it("keeps same-name sellers distinct and joins a changed label to its original identity", () => {
    const first = { ...point("가게", "2026-01-01", 100), sellerKey: "store:1" };
    const second = { ...first, sellerKey: "store:2", source: "stored" as const };
    const renamed = { ...first, sellerLabel: "새 이름", observedAt: "2026-02-01", priceKrw: 300 };
    const points = mergeTrendPoints([renamed, first], [second, { ...first, sellerLabel: "새 이름", source: "stored" }]);
    const summaries = summarizeSellerPrices(points);

    expect(points).toHaveLength(3);
    expect(summaries.map((row) => row.sellerKey)).toEqual(["store:2", "store:1"]);
    expect(orderedSellerPoints(points, "store:1")).toEqual([first, renamed]);
    expect(orderedSellerPoints(points, "store:2")).toEqual([second]);
  });

  it("only uses a normalized name as a fallback for rows without an ID", () => {
    const local = point("가게", "2026-01-01", 100);
    const points = mergeTrendPoints([local], [{ ...local, sellerLabel: " 가게 " }, { ...local, sellerKey: "store:2" }]);
    expect(orderedSellerPoints(points, "label:가게")).toEqual([local]);
    expect(summarizeSellerPrices(points)).toHaveLength(2);
  });

  it("uses the lowest recorded price as one snapshot when date precision is identical", () => {
    const summaries = summarizeSellerPrices([
      point("PX", "2026-07", 1_100),
      point("PX", "2026-07", 900),
      point("PX", "2026-06", 1_000),
    ]);

    expect(summaries[0]).toMatchObject({
      latestPriceKrw: 900,
      previousPriceKrw: 1_000,
      changeKrw: -100,
      observationCount: 3,
      snapshotCount: 2,
    });
  });

  it("reports confidence coverage without treating unknown stored observations as low confidence", () => {
    const summaries = summarizeSellerPrices([
      point("A", "2026-07-01", 1_000, "high"),
      point("A", "2026-07-02", 1_100, "low"),
      point("B", "2026-07-01", 900, null),
    ]);

    expect(summaries.find((summary) => summary.sellerLabel === "A")?.highConfidenceRatio).toBe(0.5);
    expect(summaries.find((summary) => summary.sellerLabel === "B")?.highConfidenceRatio).toBeNull();
  });
});
