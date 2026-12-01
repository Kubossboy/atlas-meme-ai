import type { Metadata, Viewport } from "next";
// Fonts ship with the app (geist package), so builds need no Google Fonts access.
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";

import { Shell } from "@/components/atlas/shell";
import "./globals.css";

export const metadata: Metadata = {
  title: "ATLAS MEME AI",
  description: "Private paper-only console for ATLAS MEME AI. It never signs or submits a real transaction.",
  robots: { index: false, follow: false },
  applicationName: "ATLAS MEME AI",
  appleWebApp: { capable: true, title: "ATLAS", statusBarStyle: "black" },
};

export const viewport: Viewport = {
  themeColor: "#1b1d22",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`dark ${GeistSans.variable} ${GeistMono.variable} h-full antialiased`}>
      <body className="min-h-full bg-background">
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
