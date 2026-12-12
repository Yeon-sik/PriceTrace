import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { buildOrderProductLinkRequestInput } from "../domain/order-product-link-request";
import { OrderProductLinkRequestRepository } from "./order-product-link-request.repository";

const owner = "00000000-0000-4000-8000-000000000011";
const other = "00000000-0000-4000-8000-000000000022";
const auth = { getUser: async () => ({ data: { user: { id: owner } }, error: null }) };

it("does not start a write for a different account after request preparation", async () => {
  const from = vi.fn();
  const repo = new OrderProductLinkRequestRepository({ auth, from } as unknown as SupabaseClient);
  const request = await buildOrderProductLinkRequestInput({
    requestKind: "register_new", platform: "coupang", sourceLabel: "쿠팡",
    productName: "테스트", optionText: null, sourceProductCode: null, sellerLabel: null,
    suggestedStandardProductId: null, suggestedCatalogProductId: null,
  });
  await expect(repo.submit(request, other)).rejects.toThrow("계정이 변경되었습니다");
  expect(from).not.toHaveBeenCalled();
});

it("scopes request history by user even when the signed-in account can read all requests", async () => {
  const row = {
    id: other, user_id: other, client_request_id: other, request_fingerprint: "sha256:" + "a".repeat(64),
    request_kind: "register_new", platform: "coupang", source_label: "쿠팡", seller_label: null,
    source_product_code: null, product_name: "다른 사용자의 요청", option_text: null, status: "pending",
    suggested_standard_product_id: null, suggested_catalog_product_id: null, resolved_catalog_product_id: null,
    review_note: null, reviewed_by: null, reviewed_at: null,
    created_at: "2026-08-20T00:00:00Z", updated_at: "2026-08-20T00:00:00Z",
  };
  const eq = vi.fn().mockReturnThis();
  const query = { select: vi.fn().mockReturnThis(), eq, order: async () => ({ data: [row], error: null }) };
  const repo = new OrderProductLinkRequestRepository({ auth, from: () => query } as unknown as SupabaseClient);
  await expect(repo.loadMine()).rejects.toThrow("소유 계정");
  expect(eq).toHaveBeenCalledWith("user_id", owner);
});
