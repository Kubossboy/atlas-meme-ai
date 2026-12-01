import type { MetadataRoute } from "next";

// Lets phones install the dashboard ("Add to Home screen"): own icon, full
// screen, no browser bar. There is no offline cache on purpose: a trading
// dashboard must never show stale numbers as if they were live.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ATLAS MEME AI",
    short_name: "ATLAS",
    description: "Private paper-trading console. It never signs or submits a real transaction.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#1b1d22",
    theme_color: "#1b1d22",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
