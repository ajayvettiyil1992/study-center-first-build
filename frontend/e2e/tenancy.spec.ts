/**
 * Organization sites: <slug>.localhost serves one organization with its own branding and its own
 * customer accounts (decision 3b). Browsers resolve *.localhost to this machine without any setup.
 */
import { expect, test } from "@playwright/test";
import { E2E_ADMIN } from "./global-setup";

const ORG_SITE = "http://demo-study-org.localhost:5173";
const MAIN_SITE = "http://127.0.0.1:5173";
const run = Date.now().toString(36);

test("an organization brands its own site and its customer accounts stay on it", async ({ page, browser }) => {
  const brand = `E2E Library ${run}`;

  // 1. The org admin (here: platform admin) manages the organization from its own address.
  await page.goto(`${ORG_SITE}/login`);
  await page.getByLabel("Email").fill(E2E_ADMIN.email);
  await page.getByLabel("Password").fill(E2E_ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto(`${ORG_SITE}/admin/site`);
  await page.getByLabel("Name shown to customers").fill(brand);
  await page.getByLabel("Home page headline").fill("Your seat is waiting");
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(page.getByText("Branding saved")).toBeVisible();
  await page.getByRole("tab", { name: "Domains" }).click();
  await expect(page.getByTestId("domain-row").first()).toContainText("demo-study-org.localhost");
  await expect(page.getByTestId("domain-row").first()).toContainText("Verified");
  await page.getByRole("tab", { name: "Payments" }).click();
  await expect(page.getByText("/api/v1/payments/webhooks/razorpay/demo-study-org/")).toBeVisible();

  // 2. Customers see the organization's brand and only its centers.
  const visitor = await browser.newPage();
  await visitor.goto(ORG_SITE);
  await expect(visitor.getByRole("banner")).toContainText(brand);
  await expect(visitor.getByRole("heading", { name: "Your seat is waiting" })).toBeVisible();
  await visitor.goto(`${ORG_SITE}/centers`);
  await expect(visitor.getByText("[DEMO] Sample Branch")).toBeVisible();
  await visitor.screenshot({ path: "e2e/artifacts/org-site.png" });

  // 3. A customer registers on the organization's site…
  const email = `org-cust-${run}@example.test`;
  await visitor.goto(`${ORG_SITE}/register`);
  await expect(visitor.getByText(brand).first()).toBeVisible();
  await visitor.getByLabel("Full name").fill("Org Customer");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel(/^Password/).first().fill("Org-cust-pass-2026!");
  const confirm = visitor.getByLabel(/Confirm/);
  if (await confirm.count()) await confirm.fill("Org-cust-pass-2026!");
  await visitor.getByRole("button", { name: "Create account" }).click();
  await expect(visitor).toHaveURL(/\/account$/);

  // 4. …and that account does not exist on the platform's main site.
  const main = await browser.newPage();
  await main.goto(`${MAIN_SITE}/login`);
  await main.getByLabel("Email").fill(email);
  await main.getByLabel("Password").fill("Org-cust-pass-2026!");
  await main.getByRole("button", { name: "Sign in" }).click();
  await expect(main.getByRole("alert")).toContainText(/Invalid email or password/);
  await main.close();
  await visitor.close();

  // 5. Unknown subdomains get a clear "site not found" page.
  await page.goto("http://no-such-center.localhost:5173/");
  await expect(page.getByRole("heading", { name: "Site not found" })).toBeVisible();
});
