import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AppChrome } from "@/components/chrome/AppChrome";
import { ServiceWorkerRegistration } from "@/components/chrome/ServiceWorkerRegistration";
import { MapHost } from "@/components/map/MapHost";
import { fraunces, instrumentSans } from "./fonts";
import "@/styles/globals.css";

export const metadata: Metadata = {
  title: { default: "Afield", template: "%s · Afield" },
  description: "What to do today, this week or this month in Toronto.",
  applicationName: "Afield",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Afield" },
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: "/icons/icon.svg", type: "image/svg+xml" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
};

// No maximumScale / userScalable: pinch-zoom stays available.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#F5EFE6",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-CA" className={`${fraunces.variable} ${instrumentSans.variable}`}>
      <body>
        {children}
        {/* Map stays mounted after its first visit, hidden on other routes (M4 plan D4). */}
        <MapHost />
        <AppChrome />
        <ServiceWorkerRegistration />
      </body>
    </html>
  );
}
