import { Fraunces, Instrument_Sans } from "next/font/google";

// Self-hosted at build time by next/font: no runtime request to Google.
export const fraunces = Fraunces({
  subsets: ["latin"],
  axes: ["opsz", "SOFT"],
  display: "swap",
  variable: "--font-fraunces",
  fallback: ["ui-serif", "Georgia", "serif"],
});

export const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-instrument",
  fallback: ["-apple-system", "SF Pro Text", "Segoe UI Variable Text", "system-ui", "sans-serif"],
});
