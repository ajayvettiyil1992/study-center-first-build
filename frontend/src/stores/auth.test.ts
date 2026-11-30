import type { Me } from "@/types/api";
import { can, canOrgWide } from "./auth";

const base: Me = {
  id: "u", email: "x@example.test", full_name: "X", phone: "", is_superuser: false, date_joined: "",
  is_staff_member: true, assignments: [],
};
const manager: Me = {
  ...base,
  assignments: [{ id: "a", role: "branch_manager", role_name: "Branch Manager", organization: { id: "o1", name: "O" },
    branch: { id: "b1", name: "B" }, permissions: ["spaces.manage"] }],
};
const orgAdmin: Me = {
  ...base,
  assignments: [{ id: "a", role: "org_admin", role_name: "Org Admin", organization: { id: "o1", name: "O" },
    branch: null, permissions: ["spaces.manage", "branches.create"] }],
};

describe("permission hints", () => {
  it("scopes branch grants to their branch", () => {
    expect(can(manager, "spaces.manage", { branchId: "b1" })).toBe(true);
    expect(can(manager, "spaces.manage", { branchId: "b2" })).toBe(false);
    expect(canOrgWide(manager, "spaces.manage")).toBe(false);
  });
  it("treats org-wide grants as covering every branch of that org only", () => {
    expect(can(orgAdmin, "spaces.manage", { branchId: "anything" })).toBe(true);
    expect(canOrgWide(orgAdmin, "branches.create", "o1")).toBe(true);
    expect(canOrgWide(orgAdmin, "branches.create", "o2")).toBe(false);
  });
  it("gives superusers everything and anonymous nothing", () => {
    expect(can({ ...base, is_superuser: true }, "audit.view")).toBe(true);
    expect(can(null, "audit.view")).toBe(false);
  });
});
