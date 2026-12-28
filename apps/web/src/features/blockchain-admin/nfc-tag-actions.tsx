"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { replaceTag, revokeTag } from "@/features/blockchain-admin/actions/nfc";

const NFC_ADMIN = "/physical-wall/admin/console/blockchain-admin/nfc";

/**
 * Revoke and Replace on one tag's page. Both ask for a typed reason (it goes
 * in the audit log); the server checks the role again and refuses anyone
 * without Blockchain Admin or Super Admin.
 */
export function NfcTagActions({ tagId, canReplace }: { tagId: string; canReplace: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function onRevoke(form: FormData) {
    const reason = String(form.get("reason") ?? "");
    if (!window.confirm("Revoke this tag for good? Scans will show it as revoked, and live physical shows of the work pause if nothing else binds it.")) return;
    start(async () => {
      const r = await revokeTag({ tagId, reason });
      setError(r.ok ? null : r.error);
      if (r.ok) {
        setDone(r.data.paused.length ? `Revoked. ${r.data.paused.length} live show(s) paused.` : "Revoked.");
        router.refresh();
      }
    });
  }

  function onReplace(form: FormData) {
    const input = {
      tagId,
      newTagUid: String(form.get("newTagUid") ?? ""),
      reasonCode: String(form.get("reasonCode") ?? "other"),
      reason: String(form.get("reason") ?? ""),
    };
    if (!window.confirm("Replace this chip? The old chip is retired for good and can never be bound again.")) return;
    start(async () => {
      const r = await replaceTag(input);
      setError(r.ok ? null : r.error);
      if (r.ok) router.push(`${NFC_ADMIN}/${encodeURIComponent(r.data.newTagId)}`);
    });
  }

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <form action={onRevoke} className="border-hairline flex flex-col gap-3 rounded-md border p-4">
        <p className="text-label text-ink-muted tracking-wider uppercase">Revoke</p>
        <label className="flex flex-col gap-1 text-sm">
          Reason
          <textarea name="reason" required minLength={5} maxLength={500} rows={3} className="border-input border bg-white p-2" />
        </label>
        <button type="submit" disabled={pending} className="studio-button">
          Revoke tag
        </button>
      </form>

      {canReplace && (
        <form action={onReplace} className="border-hairline flex flex-col gap-3 rounded-md border p-4">
          <p className="text-label text-ink-muted tracking-wider uppercase">Replace chip</p>
          <label className="flex flex-col gap-1 text-sm">
            New chip UID
            <input name="newTagUid" required placeholder="04:A1:B2:C3:D4:E5:F6" className="border-input h-10 border bg-white px-3 font-mono" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            What happened to the old chip
            <select name="reasonCode" defaultValue="damaged" className="border-input h-10 border bg-white px-2">
              <option value="damaged">Damaged</option>
              <option value="lost">Lost</option>
              <option value="tampered">Tampered with</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Reason
            <textarea name="reason" required minLength={5} maxLength={500} rows={3} className="border-input border bg-white p-2" />
          </label>
          <button type="submit" disabled={pending} className="studio-button">
            Replace chip
          </button>
        </form>
      )}

      {error && (
        <p role="alert" className="text-destructive text-sm md:col-span-2">
          {error}
        </p>
      )}
      {done && !error && (
        <p role="status" className="text-sm md:col-span-2">
          {done}
        </p>
      )}
    </div>
  );
}
