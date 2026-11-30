/** Shared E2E constants. Database preparation runs in the backend webServer command (see playwright.config.ts). */
export const E2E_ADMIN = { email: "e2e-admin@demo.local", password: process.env.E2E_ADMIN_PASSWORD ?? "E2e-admin-pass-2026!" };
