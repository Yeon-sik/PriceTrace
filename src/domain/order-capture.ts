import { z } from "zod";

export const ORDER_CAPTURE_SCHEMA_VERSION = 1 as const;
export const ORDER_CAPTURE_PARSER_VERSION = "order-capture-parser.v1" as const;

export const OrderCapturePlatformSchema = z.enum([
  "coupang",
  "iherb",
  "myprotein",
  "naver",
  "unknown",
]);

export const OrderCaptureLinkSchema = z.object({
  state: z.enum([
    "unlinked",
    "verified_mapping_suggested",
    "verified_mapping_confirmed",
    "user_selected_pending_admin",
    "admin_request_pending",
  ]),
  standardProductId: z.string().uuid().nullable(),
  catalogProductId: z.string().uuid().nullable(),
  requestId: z.string().uuid().nullable(),
}).strict().superRefine((link, context) => {
  if (link.catalogProductId !== null && link.standardProductId === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "정확 규격을 연결하려면 표준 상품 ID도 필요합니다.",
      path: ["standardProductId"],
    });
  }
  if (link.state === "unlinked" && (
    link.standardProductId !== null
    || link.catalogProductId !== null
    || link.requestId !== null
  )) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "미연결 상품에는 연결 ID를 저장할 수 없습니다.",
    });
  }
  if (link.state === "admin_request_pending" && link.requestId === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "관리자 검토 대기 상태에는 요청 ID가 필요합니다.",
      path: ["requestId"],
    });
  }
});

export const OrderCaptureItemSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(500),
  optionText: z.string().trim().min(1).max(500).nullable(),
  sourceLabel: z.string().trim().min(1).max(100).nullable(),
  sellerLabel: z.string().trim().min(1).max(300).nullable(),
  sourceProductCode: z.string().trim().min(1).max(128).nullable(),
  quantity: z.number().int().positive().nullable(),
  unitPriceMinor: z.number().int().nonnegative().nullable(),
  lineTotalMinor: z.number().int().nonnegative().nullable(),
  confidence: z.enum(["high", "medium", "low", "user_verified"]),
  link: OrderCaptureLinkSchema,
}).strict();

const nullableAmountSchema = z.number().int().nonnegative().nullable();

export const SanitizedOrderCaptureSchema = z.object({
  schemaVersion: z.literal(ORDER_CAPTURE_SCHEMA_VERSION),
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  state: z.enum(["draft", "reviewed_partial", "verified"]),
  platform: OrderCapturePlatformSchema,
  order: z.object({
    orderNumber: z.string().trim().min(1).max(128).nullable(),
    orderedOn: z.string().date().nullable(),
    deliveredOn: z.string().date().nullable(),
    status: z.enum(["ordered", "paid", "shipped", "delivered", "cancelled", "refunded", "unknown"]),
    currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  }).strict(),
  payment: z.object({
    itemsSubtotalMinor: nullableAmountSchema,
    shippingFeeMinor: nullableAmountSchema,
    discountMinor: nullableAmountSchema,
    paidAmountMinor: nullableAmountSchema,
    method: z.enum(["card", "bank_transfer", "mobile_payment", "points", "mixed", "unknown"]),
  }).strict(),
  items: z.array(OrderCaptureItemSchema).max(100),
  source: z.object({
    captureHashes: z.array(z.string().regex(/^sha256:[a-f0-9]{64}$/)).min(1).max(20),
    captureCount: z.number().int().min(1).max(20),
    ocrEngine: z.literal("tesseract.js@7"),
    ocrLanguages: z.tuple([z.literal("kor"), z.literal("eng")]),
    parserVersion: z.literal(ORDER_CAPTURE_PARSER_VERSION),
    extractedAt: z.string().datetime({ offset: true }),
  }).strict(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
}).strict().superRefine((capture, context) => {
  if (capture.source.captureCount !== capture.source.captureHashes.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "캡처 수와 이미지 지문 수가 일치하지 않습니다.",
      path: ["source", "captureCount"],
    });
  }

  const hasMoney = Object.values(capture.payment).some((value) => typeof value === "number")
    || capture.items.some((item) => item.unitPriceMinor !== null || item.lineTotalMinor !== null);
  if (hasMoney && capture.order.currency === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "금액이 있으면 통화가 필요합니다.",
      path: ["order", "currency"],
    });
  }
});

export type OrderCapturePlatform = z.infer<typeof OrderCapturePlatformSchema>;
export type OrderCaptureItem = z.infer<typeof OrderCaptureItemSchema>;
export type SanitizedOrderCapture = z.infer<typeof SanitizedOrderCaptureSchema>;

export type OrderCaptureExtraction = Pick<
  SanitizedOrderCapture,
  "platform" | "order" | "payment" | "items"
>;

const emptyLink = (): OrderCaptureItem["link"] => ({
  state: "unlinked",
  standardProductId: null,
  catalogProductId: null,
  requestId: null,
});

const ignoredNameLine = /^(?:주문\s*세부\s*정보|주문상세|결제\s*정보|배송\s*날짜|배송완료|카드영수증\s*보기|구매후기\s*작성하기|재구매하기|바로구매|상품\s*가격|배송비|총\s*결제금액|수량|상품\s*합계|개당\s*가격)/i;

function linesFrom(rawText: string) {
  return rawText
    .replace(/\r/g, "\n")
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function integerAmount(value: string | undefined) {
  if (!value) return null;
  const amount = Number(value.replace(/[^0-9]/g, ""));
  return Number.isSafeInteger(amount) ? amount : null;
}

function amountForLabel(lines: string[], label: RegExp, field: string) {
  const values: (number | null)[] = [];
  for (const line of lines) {
    if (!label.test(line)) continue;
    const match = line.match(/(?:₩|￦|W)?\s*([0-9][0-9,\s]*)\s*원?/i);
    values.push(integerAmount(match?.[1]));
  }
  return consistentFact(field, values, null);
}

function hasVisibleOrderNumber(value: string | null): value is string {
  return value !== null && /[\p{L}\p{N}]/u.test(value) && !/[*＊•●]/.test(value);
}

function fullKoreanDate(rawText: string, prefix?: RegExp) {
  const datePattern = /(20\d{2})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/;
  const dateLines = rawText.split(/\n+/);
  const prefixIndex = prefix ? dateLines.findIndex((line) => prefix.test(line)) : -1;
  const source = prefix
    ? prefixIndex >= 0 ? dateLines.slice(prefixIndex, prefixIndex + 3).join(" ") : ""
    : rawText;
  const match = source.match(datePattern);
  if (!match) return null;
  return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
}

function cleanProductName(lines: string[]) {
  return lines
    .filter((line) => !ignoredNameLine.test(line))
    .filter((line) => !/^(?:주문\s*(?:번호|일|날짜)|order\s*(?:number|no\.?|date))/i.test(line))
    .filter((line) => !/^\d{1,2}:\d{2}$/.test(line))
    .filter((line) => !/^20\d{2}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일$/.test(line))
    .filter((line) => !/^\d{1,2}[/.]\d{1,2}(?:\([^)]+\))?\s*(?:도착)?$/.test(line))
    .filter((line) => !/^\(?\d{5}\)?\s/.test(line))
    .filter((line) => !/^0\d{1,2}\*+\d+$/.test(line))
    .map((line) => line.replace(/^(?:🚀\s*)?로켓\s*/u, "").trim())
    .filter(Boolean)
    .join(" ")
    .trim();
}

function baseExtraction(platform: OrderCapturePlatform): OrderCaptureExtraction {
  return {
    platform,
    order: {
      orderNumber: null,
      orderedOn: null,
      deliveredOn: null,
      status: "unknown",
      currency: null,
    },
    payment: {
      itemsSubtotalMinor: null,
      shippingFeeMinor: null,
      discountMinor: null,
      paidAmountMinor: null,
      method: "unknown",
    },
    items: [],
  };
}

export function detectOrderCapturePlatform(rawText: string): OrderCapturePlatform {
  if (/iherb|아이허브|구매후기\s*작성하기|재구매하기/i.test(rawText)) return "iherb";
  if (/쿠팡|카드영수증\s*보기|바로구매|(?:🚀\s*)?로켓/iu.test(rawText)) return "coupang";
  if (/myprotein|마이프로틴/i.test(rawText)) return "myprotein";
  if (/네이버\s*페이|npay|스마트스토어|네이버\s*배송/i.test(rawText)) return "naver";
  return "unknown";
}

function parseIherb(rawText: string): OrderCaptureExtraction {
  const extraction = baseExtraction("iherb");
  const lines = linesFrom(rawText);
  extraction.order.deliveredOn = fullKoreanDate(rawText, /배송\s*날짜/i);
  extraction.order.status = /배송완료/i.test(rawText) ? "delivered" : "unknown";
  extraction.order.currency = /₩|￦|\bKRW\b/i.test(rawText) ? "KRW" : null;

  let blockStart = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const unitMatch = lines[index].match(/개당\s*가격\s*[:：]?\s*(?:₩|￦|W)?\s*([0-9][0-9,\s]*)/i);
    if (!unitMatch) continue;
    const unitPriceMinor = integerAmount(unitMatch[1]);
    let quantity: number | null = null;
    let lineTotalMinor: number | null = null;
    let blockEnd = index;
    for (let cursor = index + 1; cursor < Math.min(lines.length, index + 8); cursor += 1) {
      if (/개당\s*가격/i.test(lines[cursor])) break;
      const quantityMatch = lines[cursor].match(/수량\s*[:：]?\s*(\d+)/i);
      const totalMatch = lines[cursor].match(/상품\s*합계\s*[:：]?\s*(?:₩|￦|W)?\s*([0-9][0-9,\s]*)/i);
      if (quantityMatch) quantity = Number(quantityMatch[1]);
      if (totalMatch) {
        lineTotalMinor = integerAmount(totalMatch[1]);
        blockEnd = cursor;
        break;
      }
    }
    const name = cleanProductName(lines.slice(blockStart, index));
    blockStart = blockEnd + 1;
    if (!name) throw new Error("상품명이 없는 가격 행이 있습니다. 상품명이 보이도록 다시 선택하세요.");
    extraction.items.push({
      id: `item-${extraction.items.length + 1}`,
      name,
      optionText: null,
      sourceLabel: null,
      sellerLabel: null,
      sourceProductCode: null,
      quantity,
      unitPriceMinor,
      lineTotalMinor,
      confidence: unitPriceMinor !== null && quantity !== null && lineTotalMinor !== null
        ? "medium"
        : "low",
      link: emptyLink(),
    });
  }
  return extraction;
}

function parseCoupang(rawText: string): OrderCaptureExtraction {
  const extraction = baseExtraction("coupang");
  const lines = linesFrom(rawText);
  extraction.order.status = /배송완료/i.test(rawText) ? "delivered" : "unknown";
  extraction.order.deliveredOn = fullKoreanDate(rawText, /배송완료|도착/i);
  extraction.order.currency = /원|₩|￦|\bKRW\b/i.test(rawText) ? "KRW" : null;
  extraction.payment.itemsSubtotalMinor = amountForLabel(lines, /^상품\s*가격/i, "상품 합계");
  extraction.payment.shippingFeeMinor = amountForLabel(lines, /^배송비/i, "배송비");
  extraction.payment.paidAmountMinor = amountForLabel(lines, /^총\s*결제금액/i, "총 결제금액");
  extraction.payment.method = /VISA|MASTER|AMEX|카드|일시불/i.test(rawText) ? "card" : "unknown";

  const priceQuantityPattern = /([0-9][0-9,\s]*)\s*원?\s*[·•]\s*(\d+)\s*개/i;
  let blockStart = lines.findIndex((line) => /배송완료/i.test(line)) + 1;
  // The header can contain recipient details. Never treat it as a product name.
  if (lines.slice(0, blockStart).some(line => priceQuantityPattern.test(line))) {
    throw new Error("첫 배송완료 표시 앞에 상품 금액이 있습니다. 상품별로 캡처를 나눠 다시 선택하세요.");
  }
  for (let index = blockStart; index < lines.length; index += 1) {
    if (/배송완료/i.test(lines[index])) {
      blockStart = index + 1;
      continue;
    }
    const priceQuantity = lines[index].match(priceQuantityPattern);
    if (!priceQuantity) continue;
    const lineTotalMinor = integerAmount(priceQuantity[1]);
    const quantity = Number(priceQuantity[2]);
    const name = cleanProductName(lines.slice(blockStart, index));
    blockStart = index + 1;
    if (!name) throw new Error("상품명이 없는 가격 행이 있습니다. 상품명이 보이도록 다시 선택하세요.");
    extraction.items.push({
      id: `item-${extraction.items.length + 1}`,
      name,
      optionText: null,
      sourceLabel: null,
      sellerLabel: null,
      sourceProductCode: null,
      quantity,
      unitPriceMinor: lineTotalMinor !== null && lineTotalMinor % quantity === 0
        ? lineTotalMinor / quantity
        : null,
      lineTotalMinor,
      confidence: lineTotalMinor !== null ? "medium" : "low",
      link: emptyLink(),
    });
  }
  return extraction;
}

function parseGeneric(rawText: string, platform: OrderCapturePlatform): OrderCaptureExtraction {
  const extraction = baseExtraction(platform);
  const lines = linesFrom(rawText);
  extraction.order.status = /배송완료|delivered/i.test(rawText) ? "delivered" : "unknown";
  extraction.order.currency = /원|₩|￦|\bKRW\b/i.test(rawText) ? "KRW" : null;
  extraction.payment.paidAmountMinor = amountForLabel(lines, /^(?:총\s*결제금액|결제금액|order\s*total|total)/i, "총 결제금액");
  return extraction;
}

export function parseOrderCaptureText(rawText: string): OrderCaptureExtraction {
  const platform = detectOrderCapturePlatform(rawText);
  const extraction = platform === "iherb" ? parseIherb(rawText)
    : platform === "coupang" ? parseCoupang(rawText)
    : parseGeneric(rawText, platform);
  // A missing field must not consume a payment label or the delivery date below it.
  const orderNumbers = rawText.matchAll(/(?:주문[ \t]*번호|order[ \t]*(?:number|no\.?))[ \t]*[:：#]?[ \t]*([A-Z0-9-]{4,128})(?=\s|$)/gi);
  const orderDates = rawText.matchAll(/(?:주문\s*(?:일(?:자)?|날짜)|order\s*date)\s*[:：]?\s*(20\d{2}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일)/gi);
  extraction.order.orderNumber = consistentFact("주문번호", Array.from(orderNumbers, match => match[1]).filter(hasVisibleOrderNumber), null);
  extraction.order.orderedOn = consistentFact("주문일", Array.from(orderDates, match => fullKoreanDate(match[1])), null);
  return extraction;
}

function consistentFact<T>(label: string, values: T[], missing: T): T {
  const known = new Set(values);
  known.delete(missing);
  if (known.size > 1) {
    throw new Error(`캡처에서 서로 다른 ${label} 값이 확인됐습니다. 주문별로 나눠 다시 선택하세요.`);
  }
  return known.values().next().value ?? missing;
}

function sumLineTotals(items: OrderCaptureItem[]) {
  let total = 0;
  for (const item of items) {
    if (item.lineTotalMinor === null) return null;
    total += item.lineTotalMinor;
  }
  return total;
}

function mergeCaptureItems(extractions: OrderCaptureExtraction[], subtotal: number | null) {
  const all = extractions.flatMap((extraction) => extraction.items);
  // A single screenshot can contain several genuine, identical purchase lines.
  // Across screenshots, count occurrences per image before testing any overlap.
  const maxOccurrences = new Map<string, number>();
  const minimumRows: OrderCaptureItem[] = [];
  let ambiguousAmount = false;
  for (const { items } of extractions) {
    const occurrences = new Map<string, number>();
    for (const item of items) {
      const key = JSON.stringify([item.name, item.optionText, item.sourceLabel, item.sellerLabel,
        item.sourceProductCode, item.quantity, item.unitPriceMinor, item.lineTotalMinor, item.link]);
      const count = (occurrences.get(key) ?? 0) + 1;
      occurrences.set(key, count);
      if (count > (maxOccurrences.get(key) ?? 0)) {
        minimumRows.push(item);
        maxOccurrences.set(key, count);
      } else if (item.lineTotalMinor === null || item.lineTotalMinor === 0) {
        ambiguousAmount = true;
      }
    }
  }
  if (minimumRows.length === all.length) return all;
  // Only a positive, known overlap can be disambiguated by an explicit subtotal.
  // A paid amount may also contain shipping or discounts.
  if (!ambiguousAmount && subtotal !== null) {
    if (sumLineTotals(all) === subtotal) return all;
    if (sumLineTotals(minimumRows) === subtotal) return minimumRows;
  }
  throw new Error("캡처 간 상품이 겹칩니다. 상품 합계가 보이도록 선택하거나 겹치지 않는 캡처를 사용하세요.");
}

export function mergeOrderCaptureExtractions(extractions: OrderCaptureExtraction[]) {
  const platform = consistentFact("플랫폼", extractions.map((item) => item.platform), "unknown");
  const order = {
    orderNumber: consistentFact("주문번호", extractions.map((item) => item.order.orderNumber), null),
    orderedOn: consistentFact("주문일", extractions.map((item) => item.order.orderedOn), null),
    deliveredOn: consistentFact("배송완료일", extractions.map((item) => item.order.deliveredOn), null),
    status: consistentFact("주문 상태", extractions.map((item) => item.order.status), "unknown"),
    currency: consistentFact("통화", extractions.map((item) => item.order.currency), null),
  };
  const payment = {
    itemsSubtotalMinor: consistentFact("상품 합계", extractions.map((item) => item.payment.itemsSubtotalMinor), null),
    shippingFeeMinor: consistentFact("배송비", extractions.map((item) => item.payment.shippingFeeMinor), null),
    discountMinor: consistentFact("할인", extractions.map((item) => item.payment.discountMinor), null),
    paidAmountMinor: consistentFact("총 결제금액", extractions.map((item) => item.payment.paidAmountMinor), null),
    method: consistentFact("결제수단", extractions.map((item) => item.payment.method), "unknown"),
  };
  const items = mergeCaptureItems(extractions, payment.itemsSubtotalMinor);

  return {
    platform,
    order,
    payment,
    items: items.map((item, index) => ({ ...item, id: `item-${index + 1}` })),
  } satisfies OrderCaptureExtraction;
}

export function buildSanitizedOrderCapture({
  id,
  extraction,
  captureHashes,
  now = new Date().toISOString(),
}: {
  id: string;
  extraction: OrderCaptureExtraction;
  captureHashes: string[];
  now?: string;
}) {
  return SanitizedOrderCaptureSchema.parse({
    schemaVersion: ORDER_CAPTURE_SCHEMA_VERSION,
    id,
    revision: 1,
    state: "draft",
    ...extraction,
    items: extraction.items.map((item) => ({
      ...item,
      sourceLabel: item.sourceLabel ?? (extraction.platform === "unknown"
        ? null
        : sourceLabelForPlatform(extraction.platform)),
    })),
    source: {
      captureHashes,
      captureCount: captureHashes.length,
      ocrEngine: "tesseract.js@7",
      ocrLanguages: ["kor", "eng"],
      parserVersion: ORDER_CAPTURE_PARSER_VERSION,
      extractedAt: now,
    },
    createdAt: now,
    updatedAt: now,
  });
}

export function orderCaptureReviewIssues(capture: SanitizedOrderCapture) {
  const issues: string[] = [];
  if (capture.platform === "unknown") issues.push("주문 플랫폼을 확인하세요.");
  if (!hasVisibleOrderNumber(capture.order.orderNumber)) issues.push("주문번호가 보이지 않습니다.");
  if (capture.order.orderedOn === null) issues.push("주문일이 보이지 않습니다.");
  if (capture.payment.paidAmountMinor === null) issues.push("총 결제금액이 보이지 않습니다.");
  if (capture.items.length === 0) issues.push("추출된 상품이 없습니다.");
  if (capture.items.some((item) => item.quantity === null || item.lineTotalMinor === null)) {
    issues.push("수량 또는 상품금액이 누락된 상품이 있습니다.");
  }
  if (capture.items.some(({ quantity, unitPriceMinor, lineTotalMinor }) =>
    quantity !== null && unitPriceMinor !== null && lineTotalMinor !== null
    && quantity * unitPriceMinor !== lineTotalMinor)) {
    issues.push("수량과 개당 가격을 곱한 값이 상품금액과 다릅니다.");
  }
  const { itemsSubtotalMinor, shippingFeeMinor, discountMinor, paidAmountMinor } = capture.payment;
  const total = capture.items.length ? sumLineTotals(capture.items) : null;
  if (total !== null && itemsSubtotalMinor !== null && total !== itemsSubtotalMinor) {
    issues.push("상품별 금액을 더한 값이 상품 합계와 다릅니다.");
  }
  const subtotal = itemsSubtotalMinor ?? total;
  if (subtotal !== null && paidAmountMinor !== null) {
    let expectedPayment = subtotal;
    if (shippingFeeMinor !== null) expectedPayment += shippingFeeMinor;
    if (discountMinor !== null) expectedPayment -= discountMinor;
    if (expectedPayment !== paidAmountMinor) {
      issues.push("상품 합계와 확인된 배송비·할인으로 총 결제금액을 확인할 수 없습니다.");
    }
  }
  return issues;
}

export function reviewOrderCapture(capture: SanitizedOrderCapture, now = new Date().toISOString()) {
  const issues = orderCaptureReviewIssues(capture);
  return SanitizedOrderCaptureSchema.parse({
    ...capture,
    revision: capture.revision + 1,
    state: issues.length === 0 ? "verified" : "reviewed_partial",
    items: capture.items.map((item) => ({ ...item, confidence: "user_verified" as const })),
    updatedAt: now,
  });
}

export const OrderProductLinkRequestInputSchema = z.object({
  clientRequestId: z.string().uuid(),
  requestFingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  requestKind: z.enum(["link_existing", "create_variant", "register_new"]),
  platform: OrderCapturePlatformSchema.exclude(["unknown"]),
  sourceLabel: z.string().trim().min(1).max(100),
  sellerLabel: z.string().trim().min(1).max(300).nullable(),
  sourceProductCode: z.string().trim().min(1).max(128).nullable(),
  productName: z.string().trim().min(1).max(500),
  optionText: z.string().trim().min(1).max(500).nullable(),
  suggestedStandardProductId: z.string().uuid().nullable(),
  suggestedCatalogProductId: z.string().uuid().nullable(),
}).strict().superRefine((request, context) => {
  if (request.requestKind === "link_existing" && request.suggestedCatalogProductId === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "기존 정확 규격 연결 요청에는 정확 규격 ID가 필요합니다.",
      path: ["suggestedCatalogProductId"],
    });
  }
  if (request.requestKind === "create_variant" && request.suggestedStandardProductId === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "새 규격 요청에는 표준 상품 ID가 필요합니다.",
      path: ["suggestedStandardProductId"],
    });
  }
  if (request.requestKind === "register_new" && (
    request.suggestedStandardProductId !== null
    || request.suggestedCatalogProductId !== null
  )) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "신규 표준 상품 요청에는 기존 상품 ID를 넣지 않습니다.",
    });
  }
});

export type OrderProductLinkRequestInput = z.infer<typeof OrderProductLinkRequestInputSchema>;

export function sourceLabelForPlatform(platform: Exclude<OrderCapturePlatform, "unknown">) {
  return {
    coupang: "쿠팡",
    iherb: "iHerb",
    myprotein: "MyProtein",
    naver: "네이버",
  }[platform];
}
