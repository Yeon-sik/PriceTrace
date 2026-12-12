import { afterEach, expect, test, vi } from "vitest";

// Exercise the real SSR singleton in a Node runner with the browser default enabled.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/ssr")>();
  return {
    ...actual,
    createBrowserClient: (url: string, key: string, options?: { isSingleton?: boolean }) =>
      actual.createBrowserClient(url, key, {
        isSingleton: options?.isSingleton ?? true,
        cookies: { getAll: () => [], setAll: () => undefined },
      }),
  };
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

const orders = [
  ["pt", "fitness", "cashos"], ["pt", "cashos", "fitness"],
  ["cashos", "pt", "fitness"], ["cashos", "fitness", "pt"],
  ["fitness", "cashos", "pt"], ["fitness", "pt", "cashos"],
] as const;

function configureProjects() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://pt-project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pt-publishable-test-key");
  vi.stubEnv("NEXT_PUBLIC_NUTRITION_SUPABASE_URL", "https://fitness-project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_NUTRITION_SUPABASE_PUBLISHABLE_KEY", "fitness-publishable-test-key");
  vi.stubEnv("NEXT_PUBLIC_CASHOS_SUPABASE_URL", "https://cashos-project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_CASHOS_SUPABASE_PUBLISHABLE_KEY", "cashos-publishable-test-key");
}

test.each(orders)("isolates projects initialized in order %s, %s, %s", async (first, second, third) => {
  configureProjects();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("[]", { headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  const { getSupabaseBrowserClient } = await import("./client");
  const { getNutritionSupabaseBrowserClient, getNutritionSupabasePublicBrowserClient } = await import("./nutrition-client");
  const { getCashOsSupabaseBrowserClient } = await import("./cashos-client");
  const get = { pt: getSupabaseBrowserClient, fitness: getNutritionSupabaseBrowserClient, cashos: getCashOsSupabaseBrowserClient };
  const order = [first, second, third];
  const clients = order.map(name => get[name]()!);
  expect(new Set(clients).size).toBe(3);
  for (const [index, name] of order.entries()) {
    expect(get[name]()).toBe(clients[index]);
    await clients[index].rpc("read_" + name);
  }
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(
    order.map(name => `https://${name}-project.supabase.co/rest/v1/rpc/read_${name}`),
  );
  const publicClient = getNutritionSupabasePublicBrowserClient()!;
  expect(clients).not.toContain(publicClient);
  await publicClient.rpc("public_nutrition");
  const [, options] = fetch.mock.calls.at(-1)!;
  expect(new Headers(options?.headers).get("authorization")).toBe("Bearer fitness-publishable-test-key");
});

test.each(["CASHOS_", "NUTRITION_", ""])("missing %sSupabase URL disables only that project", async (prefix) => {
  configureProjects();
  vi.stubEnv(`NEXT_PUBLIC_${prefix}SUPABASE_URL`, "");
  const { getCashOsSupabaseBrowserClient } = await import("./cashos-client");
  const { getSupabaseBrowserClient } = await import("./client");
  const { getNutritionSupabaseBrowserClient, getNutritionSupabasePublicBrowserClient } = await import("./nutrition-client");
  expect(getCashOsSupabaseBrowserClient() === null).toBe(prefix === "CASHOS_");
  expect(getSupabaseBrowserClient() === null).toBe(prefix === "");
  expect(getNutritionSupabaseBrowserClient() === null).toBe(prefix === "NUTRITION_");
  expect(getNutritionSupabasePublicBrowserClient() === null).toBe(prefix === "NUTRITION_");
});
