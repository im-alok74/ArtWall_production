import type { Metadata } from "next";

import { TestListings } from "@/features/artworks/components/test-listings";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";

export const metadata: Metadata = { title: "Test listings", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** 0139: works a finance or super admin flagged to test a purchase for ₹1. The actions re-check the role. */
export default async function TestListingsPage() {
  await requireAnyAdminRolePage(["finance_admin"], "/physical-wall/admin/console/finance-admin/test-listings");
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-heading text-display">Test listings</h1>
        <p className="text-ink-muted mt-2 max-w-2xl text-sm leading-6">
          Flag one work at a time to buy it for real at a test price. Every change is recorded in the audit log with your reason.
        </p>
      </div>
      <TestListings />
    </div>
  );
}
