import type { Metadata } from "next";
import { MapShell } from "@/components/map/MapShell";

export const metadata: Metadata = { title: "Map" };

/**
 * The live Map screen lives in the root layout's MapHost (components/map), which mounts it on the
 * first visit to /map and keeps it mounted on other routes, so tab switches never rebuild the map
 * (M4 plan D4). This page renders only the static shell (no client JS): it is what the server
 * prerenders and the service worker precaches, and it shows until the live screen covers it with
 * identical geometry.
 */
export default function MapPage() {
  return <MapShell />;
}
