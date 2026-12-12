import type { NextConfig } from "next";

// GitHub Pages serves a project under its repository name. Keep the dev URL stable.
const pagesProject = process.env.GITHUB_REPOSITORY?.split("/")[1] || "PRIC";
const webBasePath = process.env.NODE_ENV === "production" ? `/${pagesProject}` : "/PriceTrace";

const nextConfig: NextConfig = {
  output: "export",
  distDir: process.env.NEXT_DIST_DIR || ".next",
  basePath: process.env.CAPACITOR_BUILD === "true" ? "" : webBasePath,
  allowedDevOrigins: ["127.0.0.1"],
};
export default nextConfig;
