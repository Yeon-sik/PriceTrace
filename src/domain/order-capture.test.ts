import { describe, expect, it } from "vitest";
import {
  OrderProductLinkRequestInputSchema,
  SanitizedOrderCaptureSchema,
  buildSanitizedOrderCapture,
  mergeOrderCaptureExtractions,
  orderCaptureReviewIssues,
  parseOrderCaptureText,
  reviewOrderCapture,
} from "./order-capture";

const imageHashA = `sha256:${"a".repeat(64)}`;
const imageHashB = `sha256:${"b".repeat(64)}`;
const captureId = "11111111-1111-4111-8111-111111111111";
const now = "2026-08-20T03:00:00+09:00";

const iherbOcr = `
02:21
주문 세부 정보
배송완료
배송 날짜
2024년 7월 19일
NOW Foods, L-아르기닌, 더블
스트렝스, 1,000mg, 120정
개당 가격: ₩24,791
수량: 1
상품 합계: ₩24,791
구매후기 작성하기 재구매하기
Country Farms, Super Greens,
알칼리화 포뮬러, 무맛, 300g
(10.6oz)
개당 가격: ₩25,503
수량: 1
상품 합계: ₩25,503
구매후기 작성하기 재구매하기
NOW Foods, 스포츠, L- 글루타민
분말, 454g(1lbs)
개당 가격: ₩33,069
수량: 1
상품 합계: ₩33,069
`;

const coupangOcr = `
주문상세
결제 정보
상품 가격 7,900 원
배송비 0 원
VISA / 일시불 7,900 원
총 결제금액 7,900 원
카드영수증 보기
SYNTHETIC_RECIPIENT_SHOULD_DROP
SYNTHETIC_ADDRESS_SHOULD_DROP
SYNTHETIC_PHONE_SHOULD_DROP
배송요청사항 · SYNTHETIC_DELIVERY_NOTE_SHOULD_DROP
배송완료 · 7/27(월) 도착
🚀 로켓 아트뮤 네오 C타입-C타입 100W
240W 5A PD 고속충전 케이블, 화이트, 1개,
150cm
7,900 원 · 1개
바로구매
`;

describe("online order capture parsing", () => {
  it("extracts only visible iHerb product facts and keeps the partial order incomplete", () => {
    const extraction = parseOrderCaptureText(iherbOcr);

    expect(extraction.platform).toBe("iherb");
    expect(extraction.order.deliveredOn).toBe("2024-07-19");
    expect(extraction.order.orderNumber).toBeNull();
    expect(extraction.payment.paidAmountMinor).toBeNull();
    expect(extraction.items).toEqual([
      expect.objectContaining({
        name: "NOW Foods, L-아르기닌, 더블 스트렝스, 1,000mg, 120정",
        quantity: 1,
        unitPriceMinor: 24_791,
        lineTotalMinor: 24_791,
      }),
      expect.objectContaining({
        name: "Country Farms, Super Greens, 알칼리화 포뮬러, 무맛, 300g (10.6oz)",
        quantity: 1,
        lineTotalMinor: 25_503,
      }),
      expect.objectContaining({
        name: "NOW Foods, 스포츠, L- 글루타민 분말, 454g(1lbs)",
        quantity: 1,
        lineTotalMinor: 33_069,
      }),
    ]);

    const capture = buildSanitizedOrderCapture({
      id: captureId,
      extraction,
      captureHashes: [imageHashA],
      now,
    });
    expect(orderCaptureReviewIssues(capture)).toContain("총 결제금액이 보이지 않습니다.");
    expect(reviewOrderCapture(capture, now).state).toBe("reviewed_partial");
  });

  it("drops synthetic Coupang recipient fields while extracting payment and product facts", () => {
    const extraction = parseOrderCaptureText(coupangOcr);

    expect(extraction).toMatchObject({
      platform: "coupang",
      order: {
        orderNumber: null,
        deliveredOn: null,
        status: "delivered",
        currency: "KRW",
      },
      payment: {
        itemsSubtotalMinor: 7_900,
        shippingFeeMinor: 0,
        paidAmountMinor: 7_900,
        method: "card",
      },
    });
    expect(extraction.items).toEqual([
      expect.objectContaining({
        name: "아트뮤 네오 C타입-C타입 100W 240W 5A PD 고속충전 케이블, 화이트, 1개, 150cm",
        quantity: 1,
        unitPriceMinor: 7_900,
        lineTotalMinor: 7_900,
      }),
    ]);

    const stored = JSON.stringify(buildSanitizedOrderCapture({
      id: captureId,
      extraction,
      captureHashes: [imageHashA],
      now,
    }));
    expect(stored).not.toContain("SYNTHETIC_RECIPIENT_SHOULD_DROP");
    expect(stored).not.toContain("SYNTHETIC_ADDRESS_SHOULD_DROP");
    expect(stored).not.toContain("SYNTHETIC_PHONE_SHOULD_DROP");
    expect(stored).not.toContain("VISA");
  });

  it("merges multiple screenshots without inventing missing order facts or duplicate products", () => {
    const first = parseOrderCaptureText(coupangOcr);
    const second = {
      ...first,
      order: { ...first.order, orderNumber: "123456789" },
    };
    const merged = mergeOrderCaptureExtractions([first, second]);

    expect(merged.order.orderNumber).toBe("123456789");
    expect(merged.order.orderedOn).toBeNull();
    expect(merged.items).toHaveLength(1);
    expect(buildSanitizedOrderCapture({
      id: captureId,
      extraction: merged,
      captureHashes: [imageHashA, imageHashB],
      now,
    }).source.captureCount).toBe(2);
  });

  it("keeps two equal purchase lines in one screenshot and across shipment blocks", () => {
    const first = parseOrderCaptureText(coupangOcr);
    const repeated = { ...first.items[0], id: "item-2" };
    const merged = mergeOrderCaptureExtractions([{ ...first, items: [...first.items, repeated] }]);
    expect(merged.items).toEqual([...first.items, repeated]);

    const product = "로켓 테스트 케이블\n7,900 원 · 1개";
    const parsed = parseOrderCaptureText(`쿠팡\n배송완료\n${product}\n배송완료\n${product}`);
    expect(parsed.items.map((item) => item.name)).toEqual(["테스트 케이블", "테스트 케이블"]);
  });

  it("preserves separate rows from different captures when their subtotal confirms both", () => {
    const first = parseOrderCaptureText(coupangOcr);
    first.payment.itemsSubtotalMinor = 15_800;
    first.payment.paidAmountMinor = 15_800;
    const merged = mergeOrderCaptureExtractions([first, first]);
    expect(merged.items.map((item) => item.id)).toEqual(["item-1", "item-2"]);
    const capture = buildSanitizedOrderCapture({
      id: captureId, extraction: merged, captureHashes: [imageHashA, imageHashB], now,
    });
    capture.order = { ...capture.order, orderNumber: "123456", orderedOn: "2026-08-01" };
    expect(reviewOrderCapture(capture).state).toBe("verified");
    capture.items.pop();
    expect(reviewOrderCapture(capture).state).toBe("reviewed_partial");
  });

  it("does not collapse options or silently guess at overlapping partial captures", () => {
    const first = parseOrderCaptureText(coupangOcr);
    first.payment.itemsSubtotalMinor = null;
    const other = { ...first, items: [{ ...first.items[0], optionText: "다른 규격" }] };
    expect(mergeOrderCaptureExtractions([first, other]).items).toHaveLength(2);
    expect(() => mergeOrderCaptureExtractions([first, first])).toThrow(/겹/);
  });

  it("keeps the within-image multiplicity when a second screenshot overlaps one of two lines", () => {
    const first = parseOrderCaptureText(coupangOcr);
    first.payment.itemsSubtotalMinor = 15_800;
    first.payment.paidAmountMinor = 15_800;
    const second = { ...first, items: [...first.items, { ...first.items[0], id: "item-2" }] };
    for (const images of [[first, second], [second, first]]) {
      expect(mergeOrderCaptureExtractions(images).items).toEqual(second.items);
    }
    first.items[0].lineTotalMinor = 0;
    first.payment.itemsSubtotalMinor = 0;
    expect(() => mergeOrderCaptureExtractions([first, first])).toThrow(/겹/);
  });

  it("does not borrow the next iHerb item's quantity and total for a partial line", () => {
    const parsed = parseOrderCaptureText(`아이허브
첫 상품
개당 가격: ₩1,000
두 번째 상품
개당 가격: ₩2,000
수량: 2
상품 합계: ₩4,000`);
    expect(parsed.items).toMatchObject([
      { quantity: null, lineTotalMinor: null },
      { name: "두 번째 상품", quantity: 2, lineTotalMinor: 4_000 },
    ]);
  });

  it("does not fill missing order metadata from other fields or silently choose conflicting dates", () => {
    const partial = parseOrderCaptureText("쿠팡\n주문번호:\nVISA\n주문일:\n배송완료 2026년 7월 4일");
    expect(partial.order).toMatchObject({ orderNumber: null, orderedOn: null, deliveredOn: "2026-07-04" });
    expect(parseOrderCaptureText("주문일자: 2026년 7월 1일").order.orderedOn).toBe("2026-07-01");
    expect(() => parseOrderCaptureText("주문일 2026년 7월 1일\n주문일 2026년 7월 2일")).toThrow(/주문일/);
  });

  it("refuses conflicting known facts instead of picking one order or platform", () => {
    const first = parseOrderCaptureText(`주문번호: 123456\n${coupangOcr}`);
    const second = parseOrderCaptureText(`주문번호: 789012\n${coupangOcr}`);
    expect(() => mergeOrderCaptureExtractions([first, second])).toThrow(/주문번호/);
    expect(() => mergeOrderCaptureExtractions([first, parseOrderCaptureText(iherbOcr)])).toThrow(/플랫폼/);
    const changed = { ...first, payment: { ...first.payment, paidAmountMinor: 0 } };
    expect(() => mergeOrderCaptureExtractions([first, changed])).toThrow(/결제금액/);
    expect(() => mergeOrderCaptureExtractions([first, {
      ...first, order: { ...first.order, currency: "USD" },
    }])).toThrow(/통화/);
  });

  it("checks every payment label in a single image, including repeated headers", () => {
    expect(parseOrderCaptureText(coupangOcr + "\n총 결제금액 7,900 원").payment.paidAmountMinor).toBe(7900);
    for (const extra of ["총 결제금액 15,800 원", "상품 가격 8,000 원", "배송비 500 원"]) {
      expect(() => parseOrderCaptureText(coupangOcr + "\n" + extra)).toThrow(/서로 다른/);
    }
  });

  it("does not treat separators or a masked order number as verified", () => {
    const extraction = parseOrderCaptureText("주문번호: ----\n주문일: 2026년 7월 4일\n" + coupangOcr);
    expect(extraction.order.orderNumber).toBeNull();
    const capture = buildSanitizedOrderCapture({ id: captureId, extraction, captureHashes: [imageHashA], now });
    for (const orderNumber of ["----", "****", "1234-****"]) {
      capture.order.orderNumber = orderNumber;
      expect(reviewOrderCapture(capture, now).state).toBe("reviewed_partial");
    }
  });

  it("stops when a line before the first shipment or a nameless line would be dropped", () => {
    expect(() => parseOrderCaptureText("로켓 상품2\n7,900 원 · 1개\n" + coupangOcr)).toThrow(/배송/);
    expect(() => parseOrderCaptureText(coupangOcr + "\n배송완료\n7,900 원 · 1개")).toThrow(/상품명/);
  });

  it("checks line math and payment adjustments without fabricating a missing discount", () => {
    const capture = buildSanitizedOrderCapture({
      id: captureId, extraction: parseOrderCaptureText(coupangOcr), captureHashes: [imageHashA], now,
    });
    capture.order = { ...capture.order, orderNumber: "123456", orderedOn: "2026-08-01" };
    expect(reviewOrderCapture(capture).payment.discountMinor).toBeNull();
    capture.items[0].quantity = 2;
    expect(reviewOrderCapture(capture).state).toBe("reviewed_partial");
    capture.items[0].quantity = 1;
    capture.payment.shippingFeeMinor = 2_000;
    capture.payment.discountMinor = 1_000;
    expect(reviewOrderCapture(capture).state).toBe("reviewed_partial");
    capture.payment.paidAmountMinor = 8_900;
    expect(reviewOrderCapture(capture).state).toBe("verified");
    capture.payment.discountMinor = null;
    expect(reviewOrderCapture(capture).state).toBe("reviewed_partial");
    capture.payment.paidAmountMinor = 9_900;
    capture.payment.itemsSubtotalMinor = null;
    expect(reviewOrderCapture(capture).payment.itemsSubtotalMinor).toBeNull();
    capture.payment.paidAmountMinor = 15_800;
    expect(reviewOrderCapture(capture).state).toBe("reviewed_partial");
  });

  it("rejects persisted PII and raw OCR fields because the local contract is a strict allowlist", () => {
    const capture = buildSanitizedOrderCapture({
      id: captureId,
      extraction: parseOrderCaptureText(coupangOcr),
      captureHashes: [imageHashA],
      now,
    });

    expect(() => SanitizedOrderCaptureSchema.parse({
      ...capture,
      recipient: { phone: "SYNTHETIC_PHONE_SHOULD_REJECT" },
    })).toThrow();
    expect(() => SanitizedOrderCaptureSchema.parse({
      ...capture,
      source: { ...capture.source, rawText: coupangOcr },
    })).toThrow();
  });

  it("keeps the shared admin request free of order and payment data", () => {
    const request = {
      clientRequestId: "22222222-2222-4222-8222-222222222222",
      requestFingerprint: `sha256:${"c".repeat(64)}`,
      requestKind: "register_new",
      platform: "coupang",
      sourceLabel: "쿠팡",
      sellerLabel: null,
      sourceProductCode: null,
      productName: "아트뮤 네오 C타입-C타입 케이블",
      optionText: "화이트, 150cm",
      suggestedStandardProductId: null,
      suggestedCatalogProductId: null,
    };

    expect(OrderProductLinkRequestInputSchema.parse(request)).toEqual(request);
    expect(() => OrderProductLinkRequestInputSchema.parse({
      ...request,
      paidAmountMinor: 7_900,
      orderNumber: "1234",
    })).toThrow();
  });
});
