import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { E2E_ADMIN } from "./e2e/global-setup";

/**
 * End-to-end tests against the real stack: Django (dev settings, dev PostgreSQL) + Vite.
 * Requires `docker compose -f ../docker-compose.dev.yml up -d` and the backend virtualenv.
 */
const python = process.platform === "win32" ? path.join(".venv", "Scripts", "python.exe") : ".venv/bin/python";

/** E2E runs against its own database so the development data stays clean. */
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? "postgres://study_center:study_center_dev@localhost:55432/study_center_e2e";

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1600, height: 900 },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 900 } } }],
  webServer: [
    {
      // Prepare the dedicated E2E database first (create, migrate, seed), then serve.
      command: `${python} ../frontend/e2e/prepare_backend.py && ${python} manage.py runserver 127.0.0.1:8000 --noreload`,
      cwd: "../backend",
      // The suite signs in and registers far more often than a person would; keep the login
      // throttle (10/min in normal settings) out of the way, but only for this E2E server.
      env: { DATABASE_URL: E2E_DATABASE_URL, E2E_ADMIN_EMAIL: E2E_ADMIN.email, E2E_ADMIN_PASSWORD: E2E_ADMIN.password, THROTTLE_AUTH: "300/min" },
      url: "http://127.0.0.1:8000/api/v1/health/",
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command: "npx vite --port 5173 --strictPort --host 127.0.0.1",
      url: "http://127.0.0.1:5173",
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
