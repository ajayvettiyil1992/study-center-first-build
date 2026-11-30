import { api, ApiError, bindTokenAccessors, buildUrl } from "./api";

function json(status: number, body: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("api client", () => {
  let token: string | null;
  let expired: boolean;
  beforeEach(() => {
    token = "old";
    expired = false;
    bindTokenAccessors({ get: () => token, set: (t) => (token = t), onSessionExpired: () => (expired = true) });
  });
  afterEach(() => vi.restoreAllMocks());

  it("builds query strings and skips empty values", () => {
    expect(buildUrl("/rooms/", { page: 2, search: "", branch: undefined, active: true })).toBe("/api/v1/rooms/?page=2&active=true");
  });

  it("refreshes once on 401 and retries with the new token", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json(401, { error: { code: "not_authenticated", message: "x" } }))
      .mockResolvedValueOnce(json(200, { access: "new" }))
      .mockResolvedValueOnce(json(200, { ok: true }));
    await expect(api.get("/rooms/")).resolves.toEqual({ ok: true });
    expect(token).toBe("new");
    const retryHeaders = fetchMock.mock.calls[2][1]?.headers as Record<string, string>;
    expect(retryHeaders.Authorization).toBe("Bearer new");
  });

  it("signals session expiry when refresh fails", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json(401, { error: { code: "not_authenticated", message: "x" } }))
      .mockResolvedValueOnce(json(401, { error: { code: "not_authenticated", message: "x" } }));
    await expect(api.get("/rooms/")).rejects.toBeInstanceOf(ApiError);
    expect(expired).toBe(true);
  });

  it("retries transient refresh failures instead of logging out", async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json(401, { error: { code: "not_authenticated", message: "x" } }))
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "1" } }))
      .mockResolvedValueOnce(json(503, { error: { code: "server_error", message: "x" } }))
      .mockResolvedValueOnce(json(200, { access: "fresh" }))
      .mockResolvedValueOnce(json(200, { ok: true }));
    const pending = api.get("/rooms/");
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ ok: true });
    expect(token).toBe("fresh");
    expect(expired).toBe(false);
    vi.useRealTimers();
  });

  it("normalises validation errors", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      json(400, { error: { code: "validation_error", message: "Invalid input.", fields: { seat_number: ["Seat number already exists in this room."] } } }),
    );
    const err = (await api.post("/seats/", {}).catch((e) => e)) as ApiError;
    expect(err.status).toBe(400);
    expect(err.fields.seat_number[0]).toMatch(/already exists/);
    expect(err.summary).toBe("seat_number: Seat number already exists in this room.");
  });
});
