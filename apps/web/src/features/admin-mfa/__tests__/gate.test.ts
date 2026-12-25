import { describe, expect, it } from "vitest";

import { ADMIN_MFA_PATH, adminMfaGate, adminMfaRequired, parseAal, safeAdminNext } from "@/features/admin-mfa/gate";

describe("admin MFA gate (Bible §106)", () => {
  it("is off unless ADMIN_MFA_REQUIRED is exactly 'true'", () => {
    expect(adminMfaRequired({})).toBe(false);
    expect(adminMfaRequired({ ADMIN_MFA_REQUIRED: "false" })).toBe(false);
    expect(adminMfaRequired({ ADMIN_MFA_REQUIRED: "1" })).toBe(false);
    expect(adminMfaRequired({ ADMIN_MFA_REQUIRED: "true" })).toBe(true);
  });

  it("lets everyone through while it is off", () => {
    for (const aal of ["aal1", "aal2", null, undefined] as const) {
      expect(adminMfaGate({ required: false, aal })).toBe("ok");
    }
  });

  it("asks for a code unless the session is aal2 once it is on", () => {
    expect(adminMfaGate({ required: true, aal: "aal2" })).toBe("ok");
    expect(adminMfaGate({ required: true, aal: "aal1" })).toBe("step_up");
    expect(adminMfaGate({ required: true, aal: null })).toBe("step_up");
    expect(adminMfaGate({ required: true, aal: undefined })).toBe("step_up");
  });

  it("reads only the two real assurance levels from the claim", () => {
    expect(parseAal("aal1")).toBe("aal1");
    expect(parseAal("aal2")).toBe("aal2");
    for (const junk of ["AAL2", "aal3", "", 2, null, undefined, {}]) expect(parseAal(junk)).toBeNull();
  });
});

describe("safeAdminNext", () => {
  it("keeps a path inside the admin area", () => {
    expect(safeAdminNext("/physical-wall/admin/ledger?month=2026-12")).toBe("/physical-wall/admin/ledger?month=2026-12");
    expect(safeAdminNext("/physical-wall/admin")).toBe("/physical-wall/admin");
  });

  it("refuses anything else, including the MFA page itself", () => {
    for (const bad of [
      null,
      undefined,
      "",
      "https://evil.example/physical-wall/admin",
      "//evil.example/physical-wall/admin",
      "/physical-wall",
      "/studio",
      "/physical-wall/admin\\@evil.example",
      "/physical-wall/admin\r\nSet-Cookie: x",
      ADMIN_MFA_PATH,
      `${ADMIN_MFA_PATH}?next=/physical-wall/admin`,
    ]) {
      expect(safeAdminNext(bad)).toBe("/physical-wall/admin");
    }
  });
});
