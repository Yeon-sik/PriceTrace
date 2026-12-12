import { describe, expect, it, vi } from "vitest";
import { buildSanitizedOrderCapture, parseOrderCaptureText } from "../domain/order-capture";
import {
  ORDER_CAPTURE_STORAGE_KEY,
  OrderCaptureRepository,
  type OrderCaptureStorage,
} from "./order-capture.repository";

function memoryStorage(): OrderCaptureStorage & { value: string | null } {
  return {
    value: null,
    getItem(key) {
      return key === ORDER_CAPTURE_STORAGE_KEY ? this.value : null;
    },
    setItem(key, value) {
      if (key === ORDER_CAPTURE_STORAGE_KEY) this.value = value;
    },
    removeItem(key) {
      if (key === ORDER_CAPTURE_STORAGE_KEY) this.value = null;
    },
  };
}

const ocr = `
주문상세
상품 가격 7,900 원
배송비 0 원
총 결제금액 7,900 원
배송완료 · 7/27(월) 도착
로켓 테스트 케이블, 1개
7,900 원 · 1개
바로구매
`;

function fixture() {
  return buildSanitizedOrderCapture({
    id: "11111111-1111-4111-8111-111111111111",
    extraction: parseOrderCaptureText(ocr),
    captureHashes: [`sha256:${"a".repeat(64)}`],
    now: "2026-08-20T03:00:00+09:00",
  });
}

describe("OrderCaptureRepository", () => {
  it("stores only the strict sanitized snapshot and replaces the same capture atomically", () => {
    const storage = memoryStorage();
    const repository = new OrderCaptureRepository(storage);
    const capture = fixture();

    repository.upsert(capture);
    repository.upsert({
      ...capture,
      revision: 2,
      updatedAt: "2026-08-20T04:00:00+09:00",
    });

    expect(repository.load()).toHaveLength(1);
    expect(repository.load()[0].revision).toBe(2);
    expect(storage.value).not.toContain("rawText");
  });

  it("distinguishes an absent key and a valid empty V1 snapshot from a damaged record", () => {
    const storage = memoryStorage();
    const repository = new OrderCaptureRepository(storage);
    expect(repository.load()).toEqual([]);
    storage.value = JSON.stringify({ schemaVersion: 1, captures: [] });
    expect(repository.load()).toEqual([]);
  });

  it.each([
    ["partially corrupted V1", JSON.stringify({ schemaVersion: 1, captures: [fixture(), { unsafe: true }] }), /손상/],
    ["truncated JSON", '{"captures":[', /손상/],
    ["empty string", "", /손상/],
    ["newer version", JSON.stringify({ schemaVersion: 2, captures: [] }), /지원하지 않는/],
  ] as const)("never partially loads, overwrites or deletes %s", (_, raw, message) => {
    const storage = memoryStorage();
    storage.value = raw;
    const set = vi.spyOn(storage, "setItem");
    const remove = vi.spyOn(storage, "removeItem");
    const repository = new OrderCaptureRepository(storage);
    const capture = fixture();

    expect(() => repository.load()).toThrow(message);
    expect(() => repository.upsert(capture)).toThrow(message);
    expect(() => repository.remove(capture.id)).toThrow(message);
    expect(() => repository.save([capture])).toThrow(message);
    expect(() => repository.save([])).toThrow(message);
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(storage.value).toBe(raw);
  });

  it("protects existing orders when the storage read is blocked", () => {
    const storage = memoryStorage();
    storage.getItem = () => { throw new Error("PRIVATE_STORAGE_ERROR"); };
    const set = vi.spyOn(storage, "setItem");
    const remove = vi.spyOn(storage, "removeItem");
    const repository = new OrderCaptureRepository(storage);
    const capture = fixture();
    for (const operation of [
      () => repository.load(),
      () => repository.save([]),
      () => repository.upsert(capture),
      () => repository.remove(capture.id),
    ]) {
      expect(operation).toThrow(/^이 기기의 주문 저장소에 접근할 수 없습니다\.$/);
    }
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("does not report a successful save when browser storage is unavailable", () => {
    expect(() => new OrderCaptureRepository().upsert(fixture())).toThrow(/접근할 수 없습니다/);
  });

  it("keeps a valid V1 snapshot intact on quota, write and deletion failures", () => {
    const storage = memoryStorage();
    const capture = fixture();
    const raw = JSON.stringify({ schemaVersion: 1, captures: [capture] });
    storage.value = raw;
    const repository = new OrderCaptureRepository(storage);
    expect(repository.load()).toEqual([capture]);

    storage.setItem = () => { throw new DOMException("PRIVATE_QUOTA_ERROR", "QuotaExceededError"); };
    expect(() => repository.upsert({ ...capture, revision: 2 })).toThrow(/저장 공간/);
    storage.setItem = () => { throw new Error("PRIVATE_WRITE_ERROR"); };
    expect(() => repository.upsert(capture)).toThrow(/^주문 기록을 저장하지 못했습니다\.$/);
    storage.removeItem = () => { throw new Error("PRIVATE_DELETE_ERROR"); };
    expect(() => repository.remove(capture.id)).toThrow(/^주문 기록을 삭제하지 못했습니다\.$/);
    expect(storage.value).toBe(raw);
  });

  it("retains the latest 100 captures without changing their V1 format", () => {
    const storage = memoryStorage();
    const repository = new OrderCaptureRepository(storage);
    const capture = fixture();
    const orders = Array.from({ length: 101 }, (_, i) => ({
      ...capture,
      id: `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
      updatedAt: new Date(Date.parse(capture.updatedAt) + i * 1000).toISOString(),
    }));

    expect(repository.save(orders.slice(0, 100))).toHaveLength(100);
    repository.upsert(orders[100]);
    expect(repository.load()).toEqual(orders.slice(1).reverse());
    expect(JSON.parse(storage.value!)).toEqual({ schemaVersion: 1, captures: orders.slice(1).reverse() });
  });

  it("removes the storage key when the final local capture is deleted", () => {
    const storage = memoryStorage();
    const repository = new OrderCaptureRepository(storage);
    repository.upsert(fixture());

    repository.remove("11111111-1111-4111-8111-111111111111");

    expect(storage.value).toBeNull();
  });
});
