import type { NextConfig } from "next";

// NEXT_PUBLIC_ATLAS_MODE=browser builds a static site (GitHub Pages) whose
// engine runs in the browser; see lib/local/. NEXT_PUBLIC_ATLAS_MODE=cloud
// builds the same static site for the Cloudflare Worker in cloud/, which
// serves it and the API from one origin. The default build talks to the
// FastAPI backend and runs as a standalone Node server (Docker).
const mode = process.env.NEXT_PUBLIC_ATLAS_MODE;
const browser = mode === "browser" || mode === "cloud";
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

const nextConfig: NextConfig = {
  ...(browser
    ? { output: "export", basePath, trailingSlash: true, images: { unoptimized: true } }
    : { output: "standalone", cacheComponents: true, partialPrefetching: true }),
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
