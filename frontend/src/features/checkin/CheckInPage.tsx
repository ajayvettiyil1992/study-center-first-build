import { useQuery, useQueryClient } from "@tanstack/react-query";
import jsQR from "jsqr";
import { AlertTriangle, Camera, CameraOff, CheckCircle2, Keyboard, LogIn, LogOut, ScanLine, TicketPercent } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/data-table";
import { PageHeader } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/input";
import { api, ApiError } from "@/services/api";
import type { Paginated } from "@/types/api";
import type { CheckInRecord, ScanResult } from "@/types/domain";
import { formatDateTime, formatMoney, formatTime, titleCase } from "@/utils/format";

/** Camera QR scanner: decodes frames locally with jsQR (nothing leaves the device except the token). */
function Scanner({ onToken, paused }: { onToken: (token: string) => void; paused: boolean }) {
  const video = React.useRef<HTMLVideoElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [state, setState] = React.useState<"off" | "starting" | "on" | "denied" | "unsupported">("off");
  const stream = React.useRef<MediaStream | null>(null);
  const last = React.useRef<{ token: string; at: number } | null>(null);
  const pausedRef = React.useRef(paused);
  pausedRef.current = paused;

  const stop = React.useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setState("off");
  }, []);

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setState("unsupported");
      return;
    }
    setState("starting");
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      if (video.current) {
        video.current.srcObject = stream.current;
        await video.current.play();
      }
      setState("on");
    } catch {
      setState("denied");
    }
  };

  React.useEffect(() => {
    if (state !== "on") return;
    const timer = setInterval(() => {
      const v = video.current;
      const c = canvas.current;
      if (!v || !c || pausedRef.current || v.readyState < 2) return;
      const w = Math.min(640, v.videoWidth);
      const h = Math.round((v.videoHeight / v.videoWidth) * w) || 480;
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(v, 0, 0, w, h);
      const code = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" });
      if (code?.data) {
        const now = Date.now();
        // Debounce: the same code stays in view for a while.
        if (last.current?.token === code.data && now - last.current.at < 4000) return;
        last.current = { token: code.data, at: now };
        onToken(code.data);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [state, onToken]);

  React.useEffect(() => stop, [stop]);

  return (
    <div className="space-y-2">
      <div className="relative aspect-video overflow-hidden rounded-md bg-slate-900">
        <video ref={video} className="h-full w-full object-cover" muted playsInline />
        <canvas ref={canvas} className="hidden" />
        {state !== "on" ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-sm text-slate-300">
            <ScanLine className="h-8 w-8" />
            {state === "denied" ? "Camera access was refused. Allow it in the browser, or type the code below." : state === "unsupported" ? "This browser has no camera access. Type the code below." : "Start the camera to scan passes."}
          </div>
        ) : <div className="pointer-events-none absolute inset-8 rounded-2xl border-2 border-white/70" />}
      </div>
      {state === "on" ? <Button variant="outline" onClick={stop}><CameraOff /> Stop camera</Button> : <Button onClick={start} disabled={state === "starting"}><Camera /> Start camera</Button>}
    </div>
  );
}

export function CheckInPage() {
  const qc = useQueryClient();
  const [result, setResult] = React.useState<(ScanResult & { token: string }) | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [manual, setManual] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const open = useQuery({ queryKey: ["attendance", "open"], queryFn: () => api.get<Paginated<CheckInRecord>>("/attendance/records/", { open: 1, page_size: 100 }), refetchInterval: 30_000 });
  const recent = useQuery({ queryKey: ["attendance", "recent"], queryFn: () => api.get<Paginated<CheckInRecord>>("/attendance/records/", { today: 1, page_size: 20 }) });

  const scan = React.useCallback(async (token: string) => {
    setError(null);
    setBusy(true);
    try {
      const r = await api.post<ScanResult>("/attendance/scan/", { token: token.trim() });
      setResult({ ...r, token: token.trim() });
    } catch (e) {
      setResult(null);
      setError(e instanceof ApiError ? e.message : "Could not read this pass.");
    } finally {
      setBusy(false);
    }
  }, []);

  const act = async (kind: "check-in" | "check-out", method: "qr" | "manual" = "qr") => {
    if (!result) return;
    setBusy(true);
    try {
      await api.post(`/attendance/${kind}/`, kind === "check-in" ? { token: result.token, method } : { token: result.token });
      toast.success(kind === "check-in" ? `${result.customer.full_name} checked in` : `${result.customer.full_name} checked out`);
      qc.invalidateQueries({ queryKey: ["attendance"] });
      setResult(null);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed");
      await scan(result.token);
    } finally {
      setBusy(false);
    }
  };
  const checkoutRecord = async (r: CheckInRecord) => {
    try {
      await api.post("/attendance/check-out/", { record: r.id });
      toast.success(`${r.customer.full_name} checked out`);
      qc.invalidateQueries({ queryKey: ["attendance"] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed");
    }
  };

  return (
    <>
      <PageHeader title="Check-in" description="Scan a customer's booking, membership or event pass." crumbs={[{ label: "Admin", to: "/admin" }, { label: "Check-in" }]} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card><CardContent className="p-4"><Scanner onToken={scan} paused={busy || !!result} /></CardContent></Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><Keyboard className="h-4 w-4" /> Enter code</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <Textarea value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Paste the pass code (starts with SC1.)" aria-label="Pass code" className="font-mono text-xs" />
              <Button variant="outline" disabled={!manual.trim() || busy} onClick={() => scan(manual)}>Verify</Button>
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          <Card className={result ? (result.can_check_in || result.open_record ? "border-emerald-300" : "border-amber-300") : error ? "border-destructive/40" : ""}>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Result</CardTitle></CardHeader>
            <CardContent>
              {error ? (
                <div role="alert" className="flex items-start gap-2 text-sm text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4" />{error}</div>
              ) : !result ? (
                <p className="text-sm text-muted-foreground">Waiting for a pass…</p>
              ) : (
                <div className="space-y-3 text-sm" data-testid="scan-result">
                  <div className="flex items-start justify-between gap-2">
                    <div><div className="text-lg font-semibold">{result.customer.full_name}</div><div className="text-muted-foreground">{result.customer.email}{result.customer.phone ? ` · ${result.customer.phone}` : ""}</div></div>
                    <Badge variant="secondary">{titleCase(result.kind)}</Badge>
                  </div>
                  <div><div className="font-medium">{result.title}</div><div>{result.seat}</div><div className="text-muted-foreground">{result.branch.name}{result.window_start ? ` · ${formatDateTime(result.window_start)} – ${formatTime(result.window_end)}` : ""}</div></div>
                  {result.vouchers?.length ? (
                    <div className="space-y-1 rounded-md border border-dashed border-emerald-300 bg-emerald-50 p-2 text-emerald-900" data-testid="scan-vouchers">
                      {result.vouchers.map((v) => (
                        <div key={v.booking + v.code} className="flex items-start gap-2">
                          <TicketPercent className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <div><span className="font-mono font-semibold">{v.code}</span> applied · {formatMoney(v.discount, v.currency)} off{v.extension ? ` (extension ${v.booking})` : ""}</div>
                            {v.description ? <div className="text-xs text-emerald-800">{v.description}</div> : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {result.problem ? <div className="flex items-center gap-2 rounded-md bg-amber-50 p-2 text-amber-800"><AlertTriangle className="h-4 w-4" />{result.problem}</div> : null}
                  {result.open_record ? <div className="flex items-center gap-2 rounded-md bg-emerald-50 p-2 text-emerald-800"><CheckCircle2 className="h-4 w-4" />Checked in at {formatTime(result.open_record.checked_in_at)}</div> : null}
                  <div className="flex gap-2">
                    {result.can_check_in ? <Button disabled={busy} onClick={() => act("check-in", manual ? "manual" : "qr")} data-testid="check-in"><LogIn /> Check in</Button> : null}
                    {result.open_record ? <Button variant="outline" disabled={busy} onClick={() => act("check-out")}><LogOut /> Check out</Button> : null}
                    <Button variant="ghost" onClick={() => { setResult(null); setManual(""); }}>Next</Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">In the building now ({open.data?.count ?? 0})</CardTitle></CardHeader>
            <CardContent>
              {!open.data?.results.length ? <EmptyState title="Nobody checked in" /> : (
                <div className="max-h-80 divide-y overflow-y-auto">
                  {open.data.results.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <div><div className="font-medium">{r.customer.full_name}</div><div className="text-xs text-muted-foreground">{r.seat_label} · since {formatTime(r.checked_in_at)} · {r.branch_name}</div></div>
                      <Button size="sm" variant="ghost" onClick={() => checkoutRecord(r)}><LogOut /> Out</Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Last 24 hours</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              {recent.data?.results.map((r) => <div key={r.id} className="flex justify-between"><span>{r.customer.full_name} · {r.seat_label}</span><span className="text-muted-foreground">{formatTime(r.checked_in_at)}{r.checked_out_at ? ` – ${formatTime(r.checked_out_at)}` : ""} · {r.method}</span></div>)}
              {!recent.data?.results.length ? <p className="text-muted-foreground">No check-ins yet.</p> : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
