import { formatINR } from "@/features/physical-wall/money";

/**
 * The asking price exactly as the artwork page prints it, or null when the
 * work has no price to print.
 *
 * One function so every surface that shows a work's price follows the same
 * rule. The artwork page and the scan landing panels (tag scans and wall QR
 * scans) all read it from here, so a scan can never show a price the work's
 * own page would not.
 */
export function askingPriceLabel(pricePaise: number | null | undefined): string | null {
  return pricePaise == null ? null : formatINR(pricePaise);
}
