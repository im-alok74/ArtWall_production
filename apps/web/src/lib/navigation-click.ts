/**
 * The parts of a click on a link that decide whether it starts an in-app
 * navigation. Kept as plain values so the rule can be tested without a DOM.
 */
export interface LinkClick {
  /** The link's resolved href (`anchor.href`), or null for an anchor without one. */
  href: string | null;
  /** The anchor's `target` attribute ("" when absent). */
  target: string;
  download: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * True when this click will move the app to another page of this site, so a
 * progress hint is worth showing. New tabs, downloads, other sites, mail links
 * and same-page anchors (`#section`) are not navigations the visitor waits on.
 */
export function startsNavigation(click: LinkClick, currentHref: string): boolean {
  if (!click.href || click.download) return false;
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (click.target && click.target !== "_self") return false;

  let next: URL;
  let current: URL;
  try {
    next = new URL(click.href, currentHref);
    current = new URL(currentHref);
  } catch {
    return false;
  }
  if (next.protocol !== "http:" && next.protocol !== "https:") return false;
  if (next.origin !== current.origin) return false;
  // Only the hash differs: the browser scrolls, nothing loads.
  return next.pathname !== current.pathname || next.search !== current.search;
}
