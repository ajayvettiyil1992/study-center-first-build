/**
 * Operations workflows through the real UI (Chromium + Django + PostgreSQL, simulated payment gateway):
 *   WF4  customer books a seat and pays           WF9  another visitor sees the seat change live
 *   WF5  reception books for a walk-in, desk pay  WF6  customer buys a membership
 *   WF7  customer registers for an event + seat   WF10 reception checks the member in with the pass
 *   WF12 reports render                           M3   3D preview renders
 */
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { E2E_ADMIN } from "./global-setup";

const API = "http://127.0.0.1:5173/api/v1";
const run = Date.now().toString(36);
const PASSWORD = "Cust-pass-2026!x";

function tomorrowIST(): string {
  const d = new Date(Date.now() + 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

async function registerCustomer(request: APIRequestContext, tag: string) {
  const email = `cust-${tag}-${run}@example.test`;
  const r = await request.post(`${API}/auth/register/`, { data: { email, full_name: `Customer ${tag}`, password: PASSWORD } });
  expect(r.status()).toBe(201);
  return email;
}

async function login(page: Page, email: string, password: string, landing: RegExp) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(landing);
}

async function demoRoom(request: APIRequestContext, number: string) {
  const branches = await (await request.get(`${API}/public/branches/?search=Sample`)).json();
  const branch = branches.results.find((b: { name: string }) => b.name.includes("[DEMO]"));
  const detail = await (await request.get(`${API}/public/branches/${branch.id}/`)).json();
  const room = detail.floors.flatMap((f: { rooms: { id: string; number: string }[] }) => f.rooms).find((r: { number: string }) => r.number === number);
  return { branchId: branch.id as string, roomId: room.id as string };
}

async function openRoomAt(page: Page, branchId: string, roomId: string, date: string, time: string) {
  await page.goto(`/centers/${branchId}/rooms/${roomId}`);
  await expect(page.getByTestId("seat-map")).toBeVisible();
  await page.locator("#b-date").fill(date);
  await page.locator("#b-time").fill(time);
  await page.locator("#b-qty").fill("2");
  // Wait until the map shows availability for exactly this window (not the previous one).
  await expect(page.getByTestId("seat-map-frame")).toHaveAttribute("data-stale", "false", { timeout: 10_000 });
}

async function simulatedPay(page: Page) {
  await expect(page.getByRole("dialog").getByText("Test payment")).toBeVisible();
  await page.getByTestId("sim-pay").click();
}

test("WF4 + WF9: book and pay online while another visitor watches the seat go", async ({ page, request, browser }) => {
  const { branchId, roomId } = await demoRoom(request, "G01");
  const email = await registerCustomer(request, "wf4");
  const date = tomorrowIST();
  // An anonymous visitor has the same room and time open.
  const watcher = await (browser as Browser).newPage();
  await openRoomAt(watcher, branchId, roomId, date, "10:00");
  await expect(watcher.locator('[data-state="available"]').first()).toBeVisible();
  const seat = (await watcher.locator('[data-state="available"]').first().getAttribute("data-seat"))!; // the E2E DB persists between runs
  await expect(watcher.getByText("Live availability")).toBeVisible();

  await login(page, email, PASSWORD, /\/account$/);
  await openRoomAt(page, branchId, roomId, date, "10:00");
  await page.locator(`[data-seat="${seat}"]`).click();
  await expect(page.getByTestId("quote")).toContainText("Total");
  await expect(page.getByTestId("quote")).toContainText("94.40"); // 2 h × 40 + 18 % tax, priced by the server
  await page.getByTestId("book-button").click();

  // The watcher's map updates by itself (websocket → refetch) while the seat is held for payment.
  await expect(watcher.locator(`[data-seat="${seat}"]`)).toHaveAttribute("data-state", "held", { timeout: 10_000 });

  await simulatedPay(page);
  await expect(page).toHaveURL(/\/account\/bookings\/[0-9a-f-]+$/);
  await expect(page.getByText("Confirmed").first()).toBeVisible();
  await expect(page.getByText("Paid").first()).toBeVisible();
  await expect(page.getByTestId("pass-qr")).toBeVisible();
  await expect(page.getByRole("button", { name: /Invoice INV-/ })).toBeVisible();
  await expect(watcher.locator(`[data-seat="${seat}"]`)).toHaveAttribute("data-state", "occupied", { timeout: 10_000 });
  await watcher.screenshot({ path: "e2e/artifacts/live-seat-map.png" });
  await watcher.close();
});

test("WF5: reception books a seat for a walk-in and records a cash payment", async ({ page, request }) => {
  const email = await registerCustomer(request, "wf5");
  await login(page, E2E_ADMIN.email, E2E_ADMIN.password, /\/admin$/);
  await page.goto("/admin/bookings");
  await page.getByRole("button", { name: "New booking" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Find customer").fill(email);
  await dialog.getByRole("button", { name: new RegExp(email) }).click();
  await dialog.locator("select").nth(0).selectOption({ label: "[DEMO] Sample Branch" });
  await dialog.locator("select").nth(1).selectOption({ label: "G01 · [DEMO] Silent Reading Hall" });
  // A different day per run: the E2E database keeps earlier runs' bookings.
  const day = new Date(Date.now() + (2 + (Date.now() % 60)) * 86_400_000).toISOString().slice(0, 10);
  await dialog.locator('input[type="date"]').fill(day);
  await dialog.locator('input[type="time"]').fill("15:00");
  await expect(dialog.getByTestId("seat-map")).toBeVisible();
  await expect(dialog.getByTestId("seat-map-frame")).toHaveAttribute("data-stale", "false", { timeout: 10_000 });
  await dialog.locator('[data-state="available"]').first().click();
  await expect(dialog.getByTestId("quote")).toContainText("Total");
  await dialog.getByRole("button", { name: "Create booking" }).click();
  await expect(page.getByRole("dialog", { name: "Record payment at the desk" })).toBeVisible();
  await page.getByRole("button", { name: /^Record / }).click();
  await expect(page.getByText("Payment recorded")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByLabel("Search").fill(email);
  const row = page.getByRole("row", { name: new RegExp(email) });
  await expect(row).toContainText("Confirmed");
  await expect(row).toContainText("Paid");
});

test("WF6 + WF10: buy a membership, then reception checks the member in with the QR pass", async ({ page, request, browser }) => {
  const email = await registerCustomer(request, "wf6");
  const { branchId } = await demoRoom(request, "G01");
  await login(page, email, PASSWORD, /\/account$/);
  await page.goto(`/centers/${branchId}`);
  await expect(page.getByText("[DEMO] Flexi month")).toBeVisible();
  await page.getByRole("button", { name: "Choose" }).first().click();
  await expect(page.getByRole("dialog")).toContainText("[DEMO] Flexi month");
  await page.getByRole("button", { name: /Continue/ }).click();
  await simulatedPay(page);
  await expect(page).toHaveURL(/\/account\/memberships$/);
  await expect(page.getByText("Active").first()).toBeVisible();

  await page.goto("/account");
  await page.getByRole("button", { name: "Show QR" }).first().click();
  const token = await page.getByTestId("pass-qr").last().getAttribute("data-token");
  expect(token).toMatch(/^SC1\./);

  const desk = await (browser as Browser).newPage();
  await login(desk, E2E_ADMIN.email, E2E_ADMIN.password, /\/admin$/);
  await desk.goto("/admin/check-in");
  await desk.getByLabel("Pass code").fill(token!);
  await desk.getByRole("button", { name: "Verify" }).click();
  await expect(desk.getByTestId("scan-result")).toContainText("Customer wf6");
  await desk.getByTestId("check-in").click();
  await expect(desk.getByText("Customer wf6 checked in")).toBeVisible();
  // Scanning again shows the open check-in instead of allowing a duplicate.
  await desk.getByLabel("Pass code").fill(token!);
  await desk.getByRole("button", { name: "Verify" }).click();
  await expect(desk.getByTestId("scan-result")).toContainText("Checked in at");
  await expect(desk.getByTestId("check-in")).toHaveCount(0);
  await desk.close();
});

async function adminToken(request: APIRequestContext) {
  const r = await request.post(`${API}/auth/login/`, { data: E2E_ADMIN });
  return (await r.json()).access as string;
}

test("WF7: register for an event, choose a seat and pay", async ({ page, request }) => {
  // A fresh published event per run (the E2E database persists between runs).
  const headers = { Authorization: `Bearer ${await adminToken(request)}` };
  const { roomId } = await demoRoom(request, "G02");
  const title = `E2E workshop ${run}`;
  let event: { id: string } | null = null;
  // Earlier runs may already hold the room on a given day; publishing then (correctly) returns 409.
  for (let attempt = 0; attempt < 10 && !event; attempt++) {
    const start = new Date(Date.now() + (20 + (Date.now() % 300) + attempt) * 86_400_000);
    start.setUTCHours(4, 30, 0, 0);
    const created = await request.post(`${API}/events/`, { headers, data: { room: roomId, title, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 7_200_000).toISOString(), capacity: 5, price: "150", seat_selection: "choose" } });
    expect(created.status()).toBe(201);
    const draft = await created.json();
    const published = await request.post(`${API}/events/${draft.id}/publish/`, { headers });
    if (published.status() === 200) event = draft;
    else {
      expect(published.status()).toBe(409);
      await request.delete(`${API}/events/${draft.id}/`, { headers });
    }
  }
  expect(event).not.toBeNull();

  const email = await registerCustomer(request, "wf7");
  await login(page, email, PASSWORD, /\/account$/);
  await page.goto("/events");
  await page.getByText(title).first().click();
  await expect(page.getByTestId("seat-map")).toBeVisible();
  await page.locator('[data-state="available"]').first().click();
  await expect(page.getByText(/Selected: /)).toBeVisible();
  await page.getByTestId("register-button").click();
  await simulatedPay(page);
  await expect(page).toHaveURL(/\/account\/events$/);
  await expect(page.getByText("Confirmed").first()).toBeVisible();
});

test("WF12 + M3: reports and the 3D preview render for staff", async ({ page }) => {
  await login(page, E2E_ADMIN.email, E2E_ADMIN.password, /\/admin$/);
  await expect(page.getByText("Revenue this month")).toBeVisible();
  await page.goto("/admin/reports");
  await expect(page.getByText("Net revenue", { exact: true })).toBeVisible();
  await expect(page.getByText("Bookings per day")).toBeVisible();
  await expect(page.locator(".recharts-surface").first()).toBeVisible();
  await page.screenshot({ path: "e2e/artifacts/reports.png", fullPage: true });

  await page.goto("/admin/preview-3d");
  await page.getByLabel("Branch").selectOption({ label: "[DEMO] Sample Branch" });
  await page.getByLabel("Room").selectOption({ index: 1 });
  const view = page.getByTestId("room-3d");
  await expect(view.locator("canvas")).toBeVisible();
  await page.getByRole("button", { name: "Isometric" }).click();
  await page.waitForTimeout(800);
  await view.screenshot({ path: "e2e/artifacts/room-3d.png" });
});
