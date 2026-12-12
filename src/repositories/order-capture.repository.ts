import { z } from "zod";
import {
  SanitizedOrderCaptureSchema,
  type SanitizedOrderCapture,
} from "../domain/order-capture";

export const ORDER_CAPTURE_STORAGE_KEY = "price-trace-sanitized-order-captures-v1";

const MAX_CAPTURES = 100;
const CORRUPT_SNAPSHOT = "이 기기의 주문 기록이 손상되어 저장과 삭제를 중단했습니다.";
const CaptureListSchema = z.array(SanitizedOrderCaptureSchema);
const OrderCaptureSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  captures: CaptureListSchema.max(MAX_CAPTURES),
}).strict();

export type OrderCaptureStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function newestFirst(left: SanitizedOrderCapture, right: SanitizedOrderCapture) {
  return right.updatedAt.localeCompare(left.updatedAt);
}

export class OrderCaptureRepository {
  constructor(private readonly storage?: OrderCaptureStorage) {}

  private readSnapshot() {
    let storage: OrderCaptureStorage;
    let raw: string | null;
    try {
      storage = this.storage ?? window.localStorage;
      raw = storage.getItem(ORDER_CAPTURE_STORAGE_KEY);
    } catch {
      throw new Error("이 기기의 주문 저장소에 접근할 수 없습니다.");
    }
    if (raw === null) return { storage, captures: [] };

    let document: unknown;
    try {
      document = JSON.parse(raw);
    } catch {
      throw new Error(CORRUPT_SNAPSHOT);
    }
    if (document && typeof document === "object" && "schemaVersion" in document
        && typeof document.schemaVersion === "number" && document.schemaVersion !== 1) {
      throw new Error("지원하지 않는 버전의 주문 기록입니다. 저장과 삭제를 중단했습니다.");
    }
    const snapshot = OrderCaptureSnapshotSchema.safeParse(document);
    if (!snapshot.success) throw new Error(CORRUPT_SNAPSHOT);
    return { storage, captures: snapshot.data.captures };
  }

  load() {
    return this.readSnapshot().captures.sort(newestFirst);
  }

  private update(change: (current: SanitizedOrderCapture[]) => SanitizedOrderCapture[]) {
    // Recheck even a full replacement: an unreadable snapshot must never be treated as empty.
    const { storage, captures } = this.readSnapshot();
    const result = CaptureListSchema.safeParse(change(captures));
    if (!result.success) throw new Error("주문 기록 형식을 확인할 수 없어 저장하지 못했습니다.");
    const next = result.data.sort(newestFirst).slice(0, MAX_CAPTURES);
    try {
      if (next.length === 0) {
        storage.removeItem(ORDER_CAPTURE_STORAGE_KEY);
      } else {
        storage.setItem(ORDER_CAPTURE_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, captures: next }));
      }
    } catch (error) {
      if (error instanceof Error && error.name === "QuotaExceededError") {
        throw new Error("이 기기의 저장 공간이 부족해 주문 기록을 저장하지 못했습니다.");
      }
      throw new Error(next.length === 0 ? "주문 기록을 삭제하지 못했습니다." : "주문 기록을 저장하지 못했습니다.");
    }
    return next;
  }

  save(captures: SanitizedOrderCapture[]) {
    return this.update(() => captures);
  }

  upsert(capture: SanitizedOrderCapture) {
    return this.update((current) => [capture, ...current.filter((stored) => stored.id !== capture.id)]);
  }

  remove(id: string) {
    return this.update((current) => current.filter((capture) => capture.id !== id));
  }
}
