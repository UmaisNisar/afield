"use client";

import { useEffect, useRef, useSyncExternalStore, type ComponentType } from "react";

/*
 * A sheet whose code is its own chunk, kept off Discover's first load (M8 S6,
 * TECHNICAL_ARCHITECTURE §8). Nothing renders until the code is here; it loads when the browser
 * is idle after the page has loaded, or at once if the sheet is opened first. Once loaded, it
 * renders like a static import, so a sheet never opens late, flashes or resizes.
 *
 * Offline: the service worker precaches these chunks at install (public/sw.js), so a sheet opens
 * offline even if it was never opened online (e2e/offline.spec.ts).
 */

type Listener = () => void;

/**
 * After the load event, once the service worker is ready (it precaches these chunks, so the load is
 * served from its cache rather than downloaded a second time, competing with the first feed), when
 * the main thread is idle (setTimeout where there is no requestIdleCallback).
 */
function afterLoadAndIdle(run: () => void): () => void {
  let cancel = () => {};
  let cancelled = false;
  const idle = () => {
    if (cancelled) return;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(run, 200);
      cancel = () => window.clearTimeout(id);
    }
  };
  const schedule = () => {
    const sw = process.env.NODE_ENV === "production" ? navigator.serviceWorker : undefined;
    // `ready` never settles if the worker never installs: preload anyway after 5 s.
    if (sw) void Promise.race([sw.ready, new Promise((resolve) => window.setTimeout(resolve, 5000))]).then(idle);
    else idle();
  };
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });
  return () => {
    cancelled = true;
    window.removeEventListener("load", schedule);
    cancel();
  };
}

export function lazySheet<P extends { onClose(): void }>(
  load: () => Promise<ComponentType<P>>,
  isOpen: (props: P) => boolean,
): ComponentType<P> & { preload(): Promise<void> } {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<void> | null = null;
  const listeners = new Set<Listener>();

  const preload = (): Promise<void> => {
    pending ??= load().then(
      (component) => {
        loaded = component;
        for (const listener of listeners) listener();
      },
      (error: unknown) => {
        pending = null; // offline before it was ever cached: the next open tries again
        throw error;
      },
    );
    return pending;
  };
  const subscribe = (listener: Listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const current = () => loaded;
  const none = () => null;
  const quietly = () => void preload().catch(() => {});

  function LazySheet(props: P) {
    // Server and hydration render nothing, as before a sheet first opens.
    const Component = useSyncExternalStore(subscribe, current, none);
    const open = isOpen(props);
    const onClose = useRef(props.onClose);
    useEffect(() => {
      onClose.current = props.onClose;
    });
    useEffect(() => afterLoadAndIdle(quietly), []);
    useEffect(() => {
      // If the code can't load (offline before it was ever cached), close the sheet: the parent's
      // state goes back to closed, so the next tap is a real change and tries the load again.
      if (open) preload().catch(() => onClose.current());
    }, [open]);
    return Component ? <Component {...props} /> : null;
  }
  return Object.assign(LazySheet, { preload });
}
