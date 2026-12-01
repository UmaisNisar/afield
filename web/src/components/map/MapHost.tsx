"use client";

import { usePathname } from "next/navigation";
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import styles from "./MapHost.module.css";

// Its own chunk: Discover never loads the Map screen's code, and MapLibre is a further chunk that
// MapScreen imports only once it mounts (plan D3). React.lazy, not next/dynamic: nothing extra in
// the layout's bundle. While it loads, the /map page's server-rendered MapShell shows through.
const loadScreen = () => lazy(() => import("./MapScreen").then((m) => ({ default: m.MapScreen })));
// A lazy component remembers a failed import, so a retry needs a new one.
let MapScreen = loadScreen();

/**
 * The Map screen's code didn't arrive (offline before it was ever cached, or a deploy replaced
 * it). Without this, the error would reach Next's root boundary and take the whole app down,
 * capsule included. The /map shell stays visible underneath.
 */
class ScreenBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * Offline: say so, and try again by itself once back online. Online: the code is gone (a page
 * older than the latest deploy asks for chunks that no longer exist) or the download dropped;
 * retrying the same file can't help, so offer a reload, which fetches the current version.
 */
function LoadFailed({ onRetry }: { onRetry(): void }) {
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => {
    const on = () => {
      setOnline(true);
      onRetry();
    };
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, [onRetry]);
  return (
    <div className={styles.offline} role="status" data-testid="map-offline">
      <span>{online ? "Map couldn’t load" : "Map needs a connection"}</span>
      {online ? (
        <button type="button" className={styles.retry} onClick={() => window.location.reload()}>
          Reload
        </button>
      ) : (
        <button type="button" className={styles.retry} onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
/**
 * The persistent Map mount (plan D4, UX_DESIGN §4 "Feed ↔ Map"). Mounted from the root layout:
 * nothing until the first visit to /map, then it stays mounted for the page's life, hidden and
 * inert on other routes, so a tab switch never rebuilds the map or loses its camera.
 */
export function MapHost() {
  const active = usePathname() === "/map";
  const [visited, setVisited] = useState(active);
  const [attempt, setAttempt] = useState(0);
  if (active && !visited) setVisited(true);
  if (!visited) return null;

  const retry = () => {
    MapScreen = loadScreen();
    setAttempt((n) => n + 1);
  };

  return (
    <div
      className={styles.host}
      data-active={active || undefined}
      data-testid="map-host"
      role={active ? "main" : undefined}
      aria-hidden={active ? undefined : true}
      inert={!active}
    >
      <ScreenBoundary key={attempt} fallback={<LoadFailed onRetry={retry} />}>
        {/* Also the boundary useSearchParams needs in a static page. */}
        <Suspense fallback={null}>
          <MapScreen active={active} />
        </Suspense>
      </ScreenBoundary>
    </div>
  );
}
