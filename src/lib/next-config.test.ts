import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  ["production", "Yeon-sik/PRIC", false, "/PRIC"],
  ["production", "example/RenamedProject", false, "/RenamedProject"],
  ["production", undefined, false, "/PRIC"],
  ["development", "Yeon-sik/PRIC", false, "/PriceTrace"],
  ["production", "Yeon-sik/PRIC", true, ""],
] as const)("uses the correct base path for %s, repository %s, Capacitor %s", async (mode, repo, native, expected) => {
  vi.stubEnv("NODE_ENV", mode);
  vi.stubEnv("GITHUB_REPOSITORY", repo);
  vi.stubEnv("CAPACITOR_BUILD", String(native));
  const { default: config } = await import("../../next.config");
  expect(config.basePath).toBe(expected);
});
