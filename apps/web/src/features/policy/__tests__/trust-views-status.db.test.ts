import { afterAll, expect, test } from "vitest";

import { loadTrustDimensionLevels } from "@/features/policy/trust";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);

test("trust views count an issued certificate and not a revoked one", async () => {
  const artist = await makeUser();
  await q(`update "user" set identity_verified = true where id = $1`, [artist.id]);
  const art = await makeArtwork(artist.id);
  await q(`update artworks set lifecycle_status = 'published' where id = $1`, [art]);
  const id = tid("coa");
  await q(`insert into coa_certificates (id, artwork_id, user_id, metadata_hash, status) values ($1, $2, $3, $1, 'draft')`, [id, art, artist.id]);

  await q(`update coa_certificates set status = 'issued', issued_at = now() where id = $1`, [id]);
  // Counted as issued (P1). Not transaction eligible: that needs provenance >= P3 (0118).
  expect(await loadTrustDimensionLevels(art)).toMatchObject({ coaLevel: 1, provenanceLevel: 1, transactionEligible: false });

  await q(`update coa_certificates set status = 'revoked', revoked_at = now() where id = $1`, [id]);
  expect(await loadTrustDimensionLevels(art)).toMatchObject({ coaLevel: 0, provenanceLevel: 0, transactionEligible: false });
});
