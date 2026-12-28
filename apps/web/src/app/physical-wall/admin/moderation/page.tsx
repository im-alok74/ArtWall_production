import type { Metadata } from "next";

import { AdminModeration } from "@/features/physical-wall/components/admin-moderation";
import { ContentReports } from "@/features/physical-wall/components/content-reports";
import { ArtworkBlocks } from "@/features/physical-wall/components/artwork-blocks";
import { HomepageFeatures } from "@/features/physical-wall/components/homepage-features";
import { hasAdminRole, requireRolePage } from "@/features/physical-wall/authorize";

export const metadata: Metadata = {
  title: "Moderation",
  robots: { index: false, follow: false },
};

export default async function AdminModerationPage() {
  const actor = await requireRolePage("admin", "/physical-wall/admin/moderation");
  return (
    <div className="flex flex-col gap-12">
      {/* Every other admin screen opens with its page title; this one only had
          section headings, so it had no h1 and its top looked unfinished. */}
      <div>
        <h1 className="font-heading text-display">Moderation</h1>
        <p className="text-ink-muted mt-3 max-w-2xl text-sm leading-6">
          Visitor photos waiting for review, reports about works, works
          blocked from the marketplace, and the works picked for the homepage.
        </p>
      </div>
      <AdminModeration />
      {(await hasAdminRole(actor, "content_admin")) && (
        <>
          <ContentReports />
          <ArtworkBlocks />
          <HomepageFeatures />
        </>
      )}
    </div>
  );
}
