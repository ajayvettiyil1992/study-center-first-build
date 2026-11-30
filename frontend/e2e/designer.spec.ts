/**
 * WF2 (floor design, 2D) and WF3 (template creation & reuse) through the real UI and API.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { E2E_ADMIN } from "./global-setup";

const API = "http://127.0.0.1:5173/api/v1";
const run = Date.now().toString(36);

async function token(request: APIRequestContext) {
  const r = await request.post(`${API}/auth/login/`, { data: E2E_ADMIN });
  expect(r.ok()).toBeTruthy();
  return (await r.json()).access as string;
}

async function createRoom(request: APIRequestContext, auth: string, number: string) {
  const headers = { Authorization: `Bearer ${auth}` };
  const branches = await (await request.get(`${API}/branches/?search=demo-branch`, { headers })).json();
  const branch = branches.results.find((b: { slug: string }) => b.slug === "demo-branch");
  const floors = await (await request.get(`${API}/floors/?branch=${branch.id}`, { headers })).json();
  const room = await request.post(`${API}/rooms/`, {
    headers,
    data: { floor: floors.results[0].id, name: `E2E room ${number}`, number, length: "10", width: "8", unit: "m", capacity: 40 },
  });
  expect(room.status()).toBe(201);
  return (await room.json()).id as string;
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(E2E_ADMIN.email);
  await page.getByLabel("Password").fill(E2E_ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

async function seatNumbers(request: APIRequestContext, auth: string, roomId: string) {
  const r = await request.get(`${API}/seats/?room=${roomId}&page_size=100`, { headers: { Authorization: `Bearer ${auth}` } });
  return ((await r.json()).results as { seat_number: string }[]).map((s) => s.seat_number).sort();
}

test("design a room, publish it, save as template and reuse it", async ({ page, request }) => {
  const auth = await token(request);
  const roomA = await createRoom(request, auth, `A-${run}`);
  const roomB = await createRoom(request, auth, `B-${run}`);

  await login(page);
  await page.goto(`/admin/designer/${roomA}`);
  const canvas = page.getByTestId("editor-canvas");
  await expect(canvas.locator("canvas").first()).toBeVisible();
  await expect(page.getByText("Not published")).toBeVisible();

  // Drag a seat from the library onto the canvas (HTML5 drag & drop)
  const box = (await canvas.boundingBox())!;
  // The room is fitted and centred in the canvas, so the canvas centre is inside the room.
  await page.getByRole("button", { name: "Study seat" }).dragTo(canvas, { targetPosition: { x: box.width * 0.5, y: box.height * 0.3 } });
  await expect(page.getByRole("heading", { name: "Seat" })).toBeVisible(); // dropped object is selected
  await expect(page.getByLabel("Seat number")).toHaveValue("S01");

  // Edit its number in the properties panel
  await page.getByLabel("Seat number").fill("W01");
  await page.getByLabel("Seat number").press("Enter");

  // Rows & columns generator
  await page.getByRole("button", { name: "Rows & columns" }).click();
  await page.getByLabel("Rows", { exact: true }).fill("2");
  await page.getByLabel("Columns", { exact: true }).fill("3");
  await page.getByLabel("Start Y").fill("300");
  await page.getByRole("button", { name: "Add 6 seats" }).click();
  await expect(page.getByRole("heading", { name: "6 objects" })).toBeVisible();

  // Align & group the generated block, then deselect
  await page.getByRole("button", { name: "Group" }).click();
  await page.keyboard.press("Escape");

  // Draw a wall along the top of the canvas, undo it, redo it
  await page.getByRole("button", { name: "Draw wall" }).click();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.15);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.15, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  const stats = page.locator("dl");
  await expect(stats).toContainText("Objects8");
  await page.keyboard.press("Control+z");
  await expect(stats).toContainText("Objects7");
  await page.keyboard.press("Control+y");
  await expect(stats).toContainText("Objects8");
  await expect(stats).toContainText("Seats7");

  // Save draft
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("All saved")).toBeVisible();

  // Preview (server validation) then publish
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText("7 seats · 8 objects")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByLabel("Version notes (optional)").fill("E2E first design");
  await page.getByRole("button", { name: "Publish 7 seats" }).click();
  await expect(page.getByText("v1 live")).toBeVisible();
  expect(await seatNumbers(request, auth, roomA)).toEqual(["A01", "A02", "A03", "B01", "B02", "B03", "W01"]);

  await page.screenshot({ path: "e2e/artifacts/designer.png" });

  // Save as template
  const templateName = `E2E template ${run}`;
  await page.getByRole("button", { name: "Save as template" }).click();
  await page.getByLabel("Name").fill(templateName);
  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByText(`Template “${templateName}” created`)).toBeVisible();

  // History shows v1
  await page.getByRole("button", { name: "History" }).click();
  await expect(page.getByText("E2E first design")).toBeVisible();
  await page.keyboard.press("Escape");

  // Reuse the template in another room
  await page.goto(`/admin/designer/${roomB}`);
  await page.getByRole("button", { name: "Templates" }).click();
  const card = page.locator("div.rounded-md.border.p-2", { hasText: templateName });
  await card.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByText(`from template “${templateName}” v1`)).toBeVisible();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByRole("button", { name: "Publish 7 seats" }).click();
  await expect(page.getByText("v1 live")).toBeVisible();
  expect(await seatNumbers(request, auth, roomB)).toEqual(["A01", "A02", "A03", "B01", "B02", "B03", "W01"]);

  // The templates library lists it with a usage count
  await page.goto("/admin/seating-templates");
  const tile = page.locator("div.flex.flex-col.overflow-hidden", { hasText: templateName });
  await expect(tile.getByText("Used 1×")).toBeVisible();
  await page.screenshot({ path: "e2e/artifacts/templates.png", fullPage: true });
});

test("system templates are listed and the seats page defers to the designer", async ({ page, request }) => {
  const auth = await token(request);
  const room = await createRoom(request, auth, `C-${run}`);
  await login(page);
  await page.goto("/admin/seating-templates");
  for (const name of ["Standard rows", "Examination hall", "Group study", "U-shaped", "Classroom", "Premium individual cubicles", "Conference", "Blank room"]) {
    await expect(page.locator("div.truncate.font-medium", { hasText: new RegExp(`^${name}$`) }).first()).toBeVisible();
  }
  // Apply the exam-hall template, keep the room size → preview shows the out-of-room problem
  await page.goto(`/admin/designer/${room}`);
  await page.getByRole("button", { name: "Templates" }).click();
  const exam = page.locator("div.rounded-md.border.p-2", { hasText: "Examination hall" });
  await exam.getByRole("button", { name: "Keep size" }).click();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText(/object\(s\) are outside the room boundary/)).toBeVisible();
  await page.keyboard.press("Escape");
  // The Publish button stays disabled while errors remain
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: /Publish \d+ seats/ })).toBeDisabled();
  await page.keyboard.press("Escape");

  await page.goto(`/admin/seats?room=${room}`);
  await expect(page.getByText("This room's seats are managed by the floor designer")).toBeVisible();
  await expect(page.getByRole("button", { name: "New seat" })).toHaveCount(0);
});
