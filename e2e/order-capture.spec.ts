import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { buildSanitizedOrderCapture, parseOrderCaptureText } from "../src/domain/order-capture";
import { ORDER_CAPTURE_STORAGE_KEY } from "../src/repositories/order-capture.repository";

const owners = ["00000000-0000-4000-8000-000000000011", "00000000-0000-4000-8000-000000000022"];
const now = "2026-08-20T03:00:00+09:00";
const order = buildSanitizedOrderCapture({
  id: "11111111-1111-4111-8111-111111111111",
  extraction: parseOrderCaptureText([
    "주문상세", "주문번호 123456", "상품 가격 15,800 원", "배송비 0 원", "총 결제금액 15,800 원",
    "배송완료", "로켓 테스트 케이블", "7,900 원 · 1개", "로켓 테스트 케이블", "7,900 원 · 1개", "바로구매",
  ].join("\n")),
  captureHashes: ["sha256:" + "a".repeat(64)],
  now,
});
order.order.orderedOn = "2026-08-01";

async function seed(page: Page, raw: string) {
  await page.addInitScript(({ key, value }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }, { key: ORDER_CAPTURE_STORAGE_KEY, value: raw });
}

async function signIn(page: Page, email: string) {
  await page.getByRole("button", { name: /^로그인/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "로그인", exact: true });
  await dialog.getByLabel("이메일").fill(email);
  await dialog.getByLabel("비밀번호").fill("fixture-password");
  await dialog.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("a damaged device history is not shown as empty or overwritten", async ({ page }) => {
  await seed(page, "{broken");
  await page.route("https://pricetrace.example.test/**", route => route.fulfill({ json: [] }));
  await page.goto("/PriceTrace?view=order-capture");
  const history = page.getByRole("region", { name: "이 기기에 저장된 주문" });
  await expect(history.getByRole("alert")).toContainText("손상");
  await expect(page.getByText("아직 로컬 저장된 주문이 없습니다.")).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), ORDER_CAPTURE_STORAGE_KEY)).toBe("{broken");
});

test("repeated rows survive local review, reload and mismatched totals stay partial", async ({ page }) => {
  await seed(page, JSON.stringify({ schemaVersion: 1, captures: [order] }));
  await page.route("https://pricetrace.example.test/**", route => route.fulfill({ json: [] }));
  await page.goto("/PriceTrace?view=order-capture");
  const restore = page.getByRole("button", { name: /쿠팡 · 2개 상품/ });
  await restore.click();
  await expect(page.getByLabel("상품명", { exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: "확인하고 로컬 저장" }).click();
  await expect(restore).toContainText("확인 완료");
  await page.reload();
  await restore.click();
  await page.getByLabel("총 결제금액").fill("7900");
  await page.getByRole("button", { name: "확인하고 로컬 저장" }).click();
  await expect(restore).toContainText("부분 확인");
  await page.getByLabel("이미지 선택").setInputFiles({ name: "new.png", mimeType: "image/png", buffer: Buffer.from("new") });
  await expect(page.getByRole("heading", { name: "2. 추출 결과 확인" })).toHaveCount(0);
});

function requestRow(index: number) {
  return {
    id: owners[index], user_id: owners[index], client_request_id: owners[index], request_fingerprint: "sha256:" + "a".repeat(64),
    request_kind: "register_new", platform: "coupang", source_label: "쿠팡", seller_label: null,
    source_product_code: null, product_name: index ? "B 검토 상품" : "A 검토 상품", option_text: null,
    suggested_standard_product_id: null, suggested_catalog_product_id: null, status: "pending",
    resolved_catalog_product_id: null, review_note: null, reviewed_by: null, reviewed_at: null, created_at: now, updated_at: now,
  };
}

async function mockOrderSession(page: Page, handleRequests: (route: Route, index: number) => Promise<void>) {
  let active: number | null = null;
  await page.route("https://pricetrace.example.test/**", async route => {
    const url = new URL(route.request().url());
    const resource = url.pathname.split("/").at(-1);
    if (resource === "token") active = route.request().postDataJSON().email === "a@example.invalid" ? 0 : 1;
    const index = active;
    const user = index === null ? null : {
      id: owners[index], email: index ? "b@example.invalid" : "a@example.invalid",
      role: "authenticated", aud: "authenticated", app_metadata: index ? {} : { role: "admin" }, user_metadata: {}, created_at: now,
    };
    if (resource === "token" && user) {
      const expires = Math.floor(Date.now() / 1000) + 3600;
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      await route.fulfill({ json: {
        access_token: [encode({ alg: "HS256" }), encode({ sub: user.id, exp: expires }), "fixture"].join("."),
        refresh_token: "fixture", expires_at: expires, expires_in: 3600, token_type: "bearer", user,
      } });
      return;
    }
    if (resource === "logout") {
      active = null;
      await route.fulfill({ json: {} });
      return;
    }
    if (resource === "user") {
      await route.fulfill({ status: user ? 200 : 401, json: user ?? { message: "No session" } });
      return;
    }
    if (resource === "order_product_link_requests" && index !== null) {
      return handleRequests(route, index);
    }
    await route.fulfill({ json: [] });
  });
}

test("switching account hides the previous requests and rejects late owner responses", async ({ page }) => {
  await seed(page, JSON.stringify({ schemaVersion: 1, captures: [order] }));
  let postpone = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ownerQueries: string[] = [];
  const staleResponses: Promise<void>[] = [];
  await mockOrderSession(page, async (route, index) => {
    ownerQueries.push(new URL(route.request().url()).searchParams.get("user_id") ?? "");
    const respond = () => route.fulfill({ json: [requestRow(index)] });
    if (!postpone || index !== 0) return respond();
    const response = gate.then(respond);
    staleResponses.push(response);
    await response;
  });
  await page.route("https://pricetrace.example.test/rest/v1/rpc/get_product_read_v1", async route => {
    const revision = "sha256:" + "a".repeat(64);
    const respond = () => route.fulfill({ json: {
      schemaVersion: "product-read.v1", namespace: "pricetrace", revision, products: [{
        revision,
        standardProduct: { id: order.id, name: "A 검색 후보", brand: null, updatedAt: now },
        catalogProduct: { id: order.id, name: "테스트 케이블", specificationText: null, contentAmount: 1,
          contentUnit: "each", packageCount: 1, referenceUnit: 100, listingReferenceUrl: null, updatedAt: now },
        sellerProducts: [], observations: [],
      }],
    } });
    if (!postpone) return respond();
    const response = gate.then(respond);
    staleResponses.push(response);
    await response;
  });
  await page.goto("/PriceTrace?view=order-capture");
  const logout = page.getByRole("button", { name: "로그아웃", exact: true });
  const previous = page.getByText("A 검토 상품", { exact: true });
  const candidate = page.getByText("A 검색 후보", { exact: true });
  const search = page.getByRole("button", { name: "표준 상품 후보 찾기" }).first();
  await signIn(page, "a@example.invalid");
  await expect(previous).toBeVisible();
  await page.getByRole("button", { name: /쿠팡 · 2개 상품/ }).click();
  await search.click();
  await expect(candidate).toBeVisible();
  await logout.click();
  await expect(previous).toHaveCount(0);
  await expect(candidate).toHaveCount(0);
  try {
    postpone = true;
    await signIn(page, "a@example.invalid");
    await expect.poll(() => staleResponses.length).toBeGreaterThan(0);
    const searching = page.waitForRequest("**/rpc/get_product_read_v1");
    await search.click();
    await searching;
    await logout.click();
    await signIn(page, "b@example.invalid");
    await expect(page.getByText("B 검토 상품", { exact: true })).toBeVisible();
  } finally {
    release();
  }
  await Promise.all(staleResponses);
  await page.waitForLoadState("networkidle");
  await expect(previous).toHaveCount(0);
  await expect(candidate).toHaveCount(0);
  await expect(page.getByText("B 검토 상품", { exact: true })).toBeVisible();
  expect(new Set(ownerQueries)).toEqual(new Set(owners.map(id => "eq." + id)));
});

for (const switchAccount of [false, true]) {
  test(switchAccount ? "a late POST cannot change the next account's local order"
    : "a delayed POST locks the order and unlocks it after success", async ({ page }) => {
    const raw = JSON.stringify({ schemaVersion: 1, captures: [order] });
    await seed(page, raw);
    const requestId = "22222222-2222-4222-8222-222222222222";
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let posted!: Request;
    await mockOrderSession(page, async (route, index) => {
      if (route.request().method() !== "POST") return route.fulfill({ json: [requestRow(index)] });
      posted = route.request();
      const body = posted.postDataJSON();
      await gate;
      await route.fulfill({ status: 201, json: { ...requestRow(index), ...body, id: requestId } });
    });
    await page.goto("/PriceTrace?view=order-capture");
    await signIn(page, "a@example.invalid");
    await expect(page.getByText("A 검토 상품", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /쿠팡 · 2개 상품/ }).click();
    const locked = page.locator('section[aria-labelledby="order-editor-title"][inert], section[aria-labelledby="order-items-title"][inert]');
    try {
      await page.getByRole("button", { name: "신규 상품 검토 요청" }).first().click();
      await expect.poll(() => posted?.postDataJSON().user_id).toBe(owners[0]);
      await expect(locked).toHaveCount(2);
      if (switchAccount) {
        await page.getByRole("button", { name: "로그아웃", exact: true }).click();
        await signIn(page, "b@example.invalid");
        await expect(page.getByText("B 검토 상품", { exact: true })).toBeVisible();
        await expect(locked).toHaveCount(0);
      }
    } finally {
      release();
    }
    const response = await posted.response();
    expect(response?.status()).toBe(201);
    await response?.finished();
    const requestLabel = page.getByText(`관리자 검토 요청 ID ${requestId}`, { exact: true });
    if (switchAccount) {
      await page.waitForLoadState("networkidle");
      await expect(requestLabel).toHaveCount(0);
      expect(await page.evaluate(key => localStorage.getItem(key), ORDER_CAPTURE_STORAGE_KEY)).toBe(raw);
    } else {
      await expect(requestLabel).toBeVisible();
      await expect(locked).toHaveCount(0);
      await page.getByLabel("총 결제금액").fill("7900");
      await expect(page.getByLabel("총 결제금액")).toHaveValue("7900");
    }
  });
}
