import { expect, it, vi } from "vitest";
import { recognizeOrderCaptureFiles } from "./order-capture-ocr";

const worker = vi.hoisted(() => ({
  setParameters: vi.fn(),
  recognize: vi.fn(),
  terminate: vi.fn(),
}));
vi.mock("tesseract.js", () => ({
  createWorker: async () => worker,
  OEM: { LSTM_ONLY: 1 },
  PSM: { AUTO: 3 },
}));

it("recognizes identical file bytes once even when the filename differs", async () => {
  const files = ["first.png", "copy.png"].map((name) => new File(["synthetic"], name, { type: "image/png" }));
  const row = "로켓 테스트 케이블\n7,900 원 · 1개";
  worker.recognize.mockResolvedValue({ data: { text: `쿠팡\n배송완료\n${row}\n${row}` } });

  const capture = await recognizeOrderCaptureFiles({ files });

  expect(worker.recognize).toHaveBeenCalledTimes(1);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(capture.source.captureCount).toBe(1);
  expect(capture.source.captureHashes).toHaveLength(1);
  expect(capture.items).toHaveLength(2);
});
