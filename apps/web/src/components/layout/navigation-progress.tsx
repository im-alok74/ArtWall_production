"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import { startsNavigation } from "@/lib/navigation-click";

/**
 * A thin bar along the top of the window while the next page is on its way.
 *
 * This replaces the old root loading.tsx. A loading.tsx is a Suspense boundary:
 * it blanked the whole page body to "Loading…" on every click, and because the
 * response had already started streaming behind it, a page's redirect() or
 * notFound() reached the browser as a client-side hop with a 200 status. The
 * bar sits outside the page tree, so the old page stays on screen until the new
 * one is ready and the server's redirects and 404s are real again.
 *
 * Only link clicks start it. The URL changing (pathname or query) ends it, and
 * a timeout clears it if a click never turned into a navigation.
 */
const GIVE_UP_MS = 10_000;

function ProgressBar() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const location = `${pathname}?${search}`;
  // The location the click happened on. Once the URL moves on, `pending` reads
  // false by itself, so nothing has to reset it.
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const pending = startedAt === location;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onClick = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      if (!anchor) return;
      const navigates = startsNavigation(
        {
          href: anchor.getAttribute("href") === null ? null : anchor.href,
          target: anchor.target,
          download: anchor.hasAttribute("download"),
          button: event.button,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        },
        window.location.href
      );
      if (!navigates) return;
      setStartedAt(location);
      clearTimeout(timer);
      timer = setTimeout(() => setStartedAt(null), GIVE_UP_MS);
    };
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      clearTimeout(timer);
    };
  }, [location]);

  return (
    <div
      aria-hidden
      className={`bg-ember pointer-events-none fixed inset-x-0 top-0 z-500 h-0.5 origin-left transition-[opacity,scale] ${
        pending ? "scale-x-75 opacity-100 delay-150 duration-[2s] ease-out" : "scale-x-0 opacity-0 duration-200"
      }`}
    />
  );
}

/** Suspense only because useSearchParams asks for it; the fallback is nothing. */
export function NavigationProgress() {
  return (
    <Suspense fallback={null}>
      <ProgressBar />
    </Suspense>
  );
}
