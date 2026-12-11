import { ArrowLeft, CalendarDays, CheckCircle2, CornerDownLeft, FileText, Image as ImageIcon, Loader2, Lock, Paperclip, RotateCcw, Undo2, X } from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Field } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, downloadFile, fetchBlob } from "@/services/api";
import { cn } from "@/utils/cn";
import { formatDateTime, formatMoney, formatRange } from "@/utils/format";
import {
  fileSize, STATUS_TONE, supportApi, type TicketAttachment, type TicketDetail, type TicketMessage, type TicketStatus,
  useInvalidateTickets, useTicket,
} from "./api";

export function StatusPill({ status, label }: { status: TicketStatus; label: string }) {
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium", STATUS_TONE[status])}>{label}</span>;
}

/** Files chosen for a message, before sending. */
export function FilePicker({ files, onChange, max = 5 }: { files: File[]; onChange: (f: File[]) => void; max?: number }) {
  const ref = React.useRef<HTMLInputElement>(null);
  const add = (list: FileList | null) => {
    if (!list) return;
    const next = [...files, ...Array.from(list)];
    const tooBig = next.find((f) => f.size > 5 * 1024 * 1024);
    if (tooBig) toast.error(`${tooBig.name} is larger than 5 MB`);
    onChange(next.filter((f) => f.size <= 5 * 1024 * 1024).slice(0, max));
    if (ref.current) ref.current.value = "";
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input ref={ref} type="file" multiple hidden accept="image/*,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx" onChange={(e) => add(e.target.files)} aria-label="Attach files" />
      <Button type="button" variant="ghost" size="sm" onClick={() => ref.current?.click()} disabled={files.length >= max}>
        <Paperclip /> Attach
      </Button>
      {files.map((f, i) => (
        <span key={`${f.name}-${i}`} className="inline-flex max-w-[14rem] items-center gap-1.5 rounded-full bg-muted py-1 pl-3 pr-1 text-xs">
          <span className="truncate">{f.name}</span>
          <span className="shrink-0 text-muted-foreground">{fileSize(f.size)}</span>
          <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))} className="rounded-full p-1 hover:bg-background" aria-label={`Remove ${f.name}`}><X className="h-3 w-3" /></button>
        </span>
      ))}
    </div>
  );
}

function AttachmentChip({ a }: { a: TicketAttachment }) {
  const image = a.content_type.startsWith("image/");
  const [src, setSrc] = React.useState<string>();
  React.useEffect(() => {
    if (!image) return;
    let url: string | undefined;
    let live = true;
    fetchBlob(supportApi.attachmentPath(a.id)).then((b) => { url = URL.createObjectURL(b); if (live) setSrc(url); }).catch(() => undefined);
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [a.id, image]);
  const open = async () => {
    if (src) { window.open(src, "_blank", "noopener"); return; }
    try { await downloadFile(supportApi.attachmentPath(a.id), a.name); } catch { toast.error("Could not open the file"); }
  };
  if (image) {
    return (
      <button type="button" onClick={open} className="group block overflow-hidden rounded-xl border bg-muted text-left" title={a.name}>
        {src ? <img src={src} alt={a.name} className="h-28 w-40 object-cover transition-transform duration-200 group-hover:scale-[1.02]" /> : <div className="flex h-28 w-40 items-center justify-center text-muted-foreground"><ImageIcon className="h-5 w-5" /></div>}
      </button>
    );
  }
  return (
    <button type="button" onClick={open} className="inline-flex max-w-[16rem] items-center gap-2 rounded-xl border bg-card px-3 py-2 text-left text-sm hover:bg-muted">
      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0"><span className="block truncate font-medium">{a.name}</span><span className="text-xs text-muted-foreground">{fileSize(a.size)}</span></span>
    </button>
  );
}

function Message({ m, handlerLabel }: { m: TicketMessage; handlerLabel: string }) {
  if (m.kind === "event") {
    const [first, ...rest] = m.body.split("\n");
    return (
      <li className="flex gap-3 py-1 pl-1 text-sm text-muted-foreground">
        <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/40" aria-hidden="true" />
        <div>
          <p><span className="text-foreground">{first}</span> <time className="text-xs">{formatDateTime(m.created_at)}</time></p>
          {rest.length ? <p className="whitespace-pre-line text-xs">{rest.join("\n")}</p> : null}
        </div>
      </li>
    );
  }
  return (
    <li className={cn("rounded-2xl border p-4 sm:p-5", m.from_handler ? "border-primary/15 bg-primary/[0.04]" : "bg-card")}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-medium">
          {m.mine ? "You" : m.author_name || "Someone"}
          {m.from_handler ? <span className="ml-2 text-xs font-normal text-muted-foreground">{handlerLabel}</span> : null}
        </p>
        <time className="text-xs text-muted-foreground">{formatDateTime(m.created_at)}</time>
      </div>
      {m.body ? <p className="whitespace-pre-line text-[15px] leading-relaxed">{m.body}</p> : null}
      {m.attachments.length ? <div className="mt-3 flex flex-wrap gap-2">{m.attachments.map((a) => <AttachmentChip key={a.id} a={a} />)}</div> : null}
    </li>
  );
}

function Composer({ t, onSent }: { t: TicketDetail; onSent: () => void }) {
  const [body, setBody] = React.useState("");
  const [files, setFiles] = React.useState<File[]>([]);
  const [busy, setBusy] = React.useState(false);
  if (t.role === "viewer") return <p className="rounded-2xl border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">You can read this ticket. Answering needs the "Answer customers' support tickets" permission.</p>;
  if (t.status === "closed") {
    return <p className="flex items-center gap-2 rounded-2xl border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"><Lock className="h-4 w-4" /> This ticket is closed.{t.role === "requester" ? " Open a new ticket if you need more help." : ""}</p>;
  }
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!body.trim() && !files.length) return;
    setBusy(true);
    try {
      await supportApi.reply(t.id, body.trim(), files);
      setBody("");
      setFiles([]);
      onSent();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.summary : "Your message wasn't sent");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={send} className="rounded-2xl border bg-card p-3 shadow-tier1 focus-within:ring-2 focus-within:ring-primary/30">
      <label htmlFor="reply" className="sr-only">Your reply</label>
      <Textarea id="reply" rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t.role === "handler" ? "Reply to the customer" : "Add a message"}
        className="min-h-[6rem] resize-y border-0 bg-transparent shadow-none focus-visible:ring-0"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send(e); }} />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <FilePicker files={files} onChange={setFiles} />
        <Button type="submit" disabled={busy || (!body.trim() && !files.length)}>
          {busy ? <Loader2 className="animate-spin" /> : <CornerDownLeft />} Send
        </Button>
      </div>
      {t.role === "requester" && t.status === "resolved" ? <p className="mt-2 text-xs text-muted-foreground">Replying reopens the ticket.</p> : null}
    </form>
  );
}

function RefundCard({ t, onDone }: { t: TicketDetail; onDone: () => void }) {
  const payments = t.refund?.payments ?? [];
  const open = payments.filter((p) => Number(p.refundable) > 0);
  const [paymentId, setPaymentId] = React.useState(open[0]?.id ?? "");
  const payment = payments.find((p) => p.id === paymentId) ?? open[0];
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [confirm, setConfirm] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => { if (!paymentId && open[0]) setPaymentId(open[0].id); }, [open, paymentId]);

  if (!t.refund) return null;
  if (!payments.length) {
    return (
      <section className="rounded-2xl border bg-card p-5">
        <h2 className="font-medium">Refund</h2>
        <p className="mt-1 text-sm text-muted-foreground">This booking wasn't paid through the app, so there's nothing to refund here. Refund desk payments from Payments.</p>
      </section>
    );
  }
  const max = Number(payment?.refundable ?? 0);
  const value = Number(amount);
  const valid = payment && value > 0 && value <= max;
  const set = (n: number) => { setAmount(n.toFixed(2)); setError(""); };
  const run = async () => {
    if (!payment) return;
    setBusy(true);
    try {
      await supportApi.refund(t.id, payment.id, amount, reason);
      toast.success(`Refund of ${formatMoney(amount, payment.currency)} issued`);
      setAmount("");
      setReason("");
      setConfirm(false);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.summary : "The refund didn't go through");
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="rounded-2xl border bg-card p-5">
      <h2 className="flex items-center gap-2 font-medium"><Undo2 className="h-4 w-4 text-muted-foreground" /> Refund</h2>
      <p className="mt-1 text-sm text-muted-foreground">Goes back to the card or UPI the customer paid with. Banks take 5–7 working days.</p>
      <ul className="mt-4 space-y-2">
        {payments.map((p) => {
          const left = Number(p.refundable);
          return (
            <li key={p.id}>
              <label className={cn("flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-sm", payment?.id === p.id && left > 0 ? "border-primary bg-primary/5" : "", left <= 0 && "cursor-default opacity-60")}>
                <span className="flex items-center gap-2.5">
                  {payments.length > 1 ? <input type="radio" name="refund-payment" checked={payment?.id === p.id} disabled={left <= 0} onChange={() => { setPaymentId(p.id); setAmount(""); }} /> : null}
                  <span>
                    <span className="block font-medium">{formatMoney(p.amount, p.currency)} <span className="font-normal text-muted-foreground">· {p.reference}</span></span>
                    <span className="text-xs text-muted-foreground">{Number(p.refunded_amount) > 0 ? `${formatMoney(p.refunded_amount, p.currency)} already refunded` : `Paid ${formatDateTime(p.captured_at)}`}</span>
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{left > 0 ? `${formatMoney(p.refundable, p.currency)} left` : "Fully refunded"}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {payment && max > 0 ? (
        <div className="mt-4 space-y-3">
          <Field label="Amount" htmlFor="refund-amount" error={error || (amount && !valid ? `Enter up to ${formatMoney(max, payment.currency)}` : undefined)}>
            <Input id="refund-amount" type="number" inputMode="decimal" min="0.01" step="0.01" max={max} value={amount} onChange={(e) => { setAmount(e.target.value); setError(""); }} placeholder={max.toFixed(2)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            {[[1, "Full"], [0.5, "Half"], [0.25, "25%"]].map(([f, label]) => (
              <button key={label} type="button" onClick={() => set(Math.round(max * (f as number) * 100) / 100)} className="rounded-full border px-3 py-1 text-xs font-medium hover:bg-muted">{label as string}</button>
            ))}
          </div>
          <Field label="Reason" htmlFor="refund-reason" hint="The customer sees this">
            <Input id="refund-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={`Support ticket ${t.reference}`} maxLength={200} />
          </Field>
          <Button className="w-full" variant="outline" disabled={!valid || busy} onClick={() => setConfirm(true)}>
            Refund {valid ? formatMoney(value, payment.currency) : ""}
          </Button>
        </div>
      ) : null}
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={`Refund ${formatMoney(amount || 0, payment?.currency)}?`}
        description={`This sends ${formatMoney(amount || 0, payment?.currency)} back to the customer from payment ${payment?.reference}. It can't be undone.`}
        confirmLabel="Refund" onConfirm={run} pending={busy} />
    </section>
  );
}

function StatusCard({ t, onChanged }: { t: TicketDetail; onChanged: () => void }) {
  const [busy, setBusy] = React.useState<TicketStatus | null>(null);
  const change = async (s: TicketStatus) => {
    setBusy(s);
    try {
      await supportApi.setStatus(t.id, s);
      onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.summary : "The status wasn't changed");
    } finally {
      setBusy(null);
    }
  };
  const btn = (s: TicketStatus, label: string, icon?: React.ReactNode, variant: "default" | "outline" | "ghost" = "outline") => (
    <Button key={s} size="sm" variant={variant} disabled={!!busy} onClick={() => change(s)}>
      {busy === s ? <Loader2 className="animate-spin" /> : icon} {label}
    </Button>
  );
  let actions: React.ReactNode = null;
  if (t.role === "handler") {
    actions = t.status === "closed"
      ? btn("open", "Reopen", <RotateCcw />)
      : <>
          {t.status !== "in_progress" && t.status !== "resolved" ? btn("in_progress", "Mark in progress") : null}
          {t.status !== "resolved" ? btn("resolved", "Mark resolved", <CheckCircle2 />, "default") : btn("open", "Reopen", <RotateCcw />)}
          {btn("closed", "Close", <Lock />, "ghost")}
        </>;
  } else if (t.role === "requester") {
    actions = t.status === "resolved"
      ? <>{btn("closed", "Yes, it's solved", <CheckCircle2 />, "default")}{btn("open", "Not solved yet", <RotateCcw />)}</>
      : t.status !== "closed" ? btn("closed", "Close ticket", <Lock />, "ghost") : null;
  }
  return (
    <section className="rounded-2xl border bg-card p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">Status</h2>
        <StatusPill status={t.status} label={t.status_label} />
      </div>
      {t.role === "requester" && t.status === "resolved" ? <p className="mt-2 text-sm text-muted-foreground">{t.kind === "customer" ? "The venue" : "The platform team"} marked this resolved. Is it?</p> : null}
      {actions ? <div className="mt-4 flex flex-wrap gap-2">{actions}</div> : null}
    </section>
  );
}

/** The whole ticket: thread and reply box, plus status, booking and (for staff) refund in a side column. */
export function TicketView({ id, back }: { id: string; back: { to: string; label: string } }) {
  const q = useTicket(id);
  const invalidate = useInvalidateTickets();
  const refresh = () => { void q.refetch(); invalidate(); };
  const bottom = React.useRef<HTMLDivElement>(null);
  const count = q.data?.messages.length ?? 0;
  React.useEffect(() => { if (count) bottom.current?.scrollIntoView({ block: "nearest" }); }, [count]);

  if (q.isLoading) return <div className="space-y-4"><Skeleton className="h-16 w-2/3 rounded-2xl" /><Skeleton className="h-64 rounded-2xl" /></div>;
  if (q.error || !q.data) {
    return <div className="rounded-2xl border bg-card p-10 text-center"><p className="font-medium">Ticket not found</p><Link to={back.to} className="mt-2 inline-block text-sm text-primary hover:underline">{back.label}</Link></div>;
  }
  const t = q.data;
  const handlerLabel = t.kind === "customer" ? (t.role === "requester" ? t.branch_name ?? "Venue" : "Staff") : "Platform team";
  const b = t.booking_summary;
  return (
    <div>
      <Link to={back.to} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> {back.label}</Link>
      <header className="mb-6 mt-3">
        <p className="text-sm text-muted-foreground">{t.reference} · {t.category_label}{t.kind === "platform" ? ` · ${t.organization_name}` : ""}</p>
        <h1 className="mt-1 text-balance text-2xl font-medium tracking-[-0.02em] sm:text-3xl">{t.subject}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Opened {formatDateTime(t.created_at)}{t.role !== "requester" ? ` by ${t.raised_by_name} (${t.raised_by_email})` : ""}
        </p>
      </header>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <ol className="space-y-3" aria-label="Conversation">{t.messages.map((m) => <Message key={m.id} m={m} handlerLabel={handlerLabel} />)}</ol>
          <div ref={bottom} />
          <Composer t={t} onSent={refresh} />
        </div>
        <aside className="space-y-4 xl:sticky xl:top-24 xl:self-start">
          <StatusCard t={t} onChanged={refresh} />
          {b ? (
            <section className="rounded-2xl border bg-card p-5">
              <h2 className="flex items-center gap-2 font-medium"><CalendarDays className="h-4 w-4 text-muted-foreground" /> Booking {b.reference}</h2>
              <dl className="mt-3 space-y-1.5 text-sm">
                <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Where</dt><dd className="text-right">{b.branch}</dd></div>
                {b.seats ? <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Seat</dt><dd className="text-right">{b.seats}</dd></div> : null}
                {b.vehicle_number ? <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Vehicle</dt><dd className="text-right">{b.vehicle_number}</dd></div> : null}
                <div className="flex justify-between gap-3"><dt className="text-muted-foreground">When</dt><dd className="text-right">{formatRange(b.starts_at, b.ends_at)}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Total</dt><dd className="text-right">{formatMoney(b.total, b.currency)}</dd></div>
              </dl>
              {t.role === "requester" ? <Link to={`/account/bookings/${b.id}`} className="mt-3 inline-block text-sm text-primary hover:underline">Open booking</Link> : null}
            </section>
          ) : null}
          <RefundCard key={t.refund?.payments.map((p) => p.refundable).join() ?? "none"} t={t} onDone={refresh} />
        </aside>
      </div>
    </div>
  );
}
