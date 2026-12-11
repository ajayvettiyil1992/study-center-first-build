import { Loader2 } from "lucide-react";
import * as React from "react";
import { Field, FormError } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { ApiError } from "@/services/api";
import { formatDateTime } from "@/utils/format";
import { supportApi, type TicketDetail, type TicketKind, useInvalidateTickets, useTicketOptions } from "./api";
import { FilePicker } from "./TicketView";

/**
 * Opens a ticket. A customer picks one of their bookings (the ticket goes to that venue);
 * venue staff raising a platform ticket pick their organization when they belong to several.
 */
export function NewTicketDialog({ kind, open, onOpenChange, booking: presetBooking, onCreated }: {
  kind: TicketKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  booking?: string;
  onCreated: (t: TicketDetail) => void;
}) {
  const options = useTicketOptions(open);
  const invalidate = useInvalidateTickets();
  const [booking, setBooking] = React.useState(presetBooking ?? "");
  const [organization, setOrganization] = React.useState("");
  const [category, setCategory] = React.useState("");
  const [subject, setSubject] = React.useState("");
  const [body, setBody] = React.useState("");
  const [files, setFiles] = React.useState<File[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string>();
  const [fields, setFields] = React.useState<Record<string, string>>({});

  React.useEffect(() => {
    if (!open) return;
    setBooking(presetBooking ?? "");
    setError(undefined);
    setFields({});
  }, [open, presetBooking]);
  const orgs = options.data?.organizations ?? [];
  React.useEffect(() => { if (orgs.length === 1) setOrganization(orgs[0].id); }, [orgs]);
  const categories = options.data?.categories[kind] ?? [];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    setFields({});
    try {
      const t = await supportApi.open({ kind, subject: subject.trim(), body: body.trim(), category: category || "other",
        ...(kind === "customer" ? { booking } : { organization }) }, files);
      invalidate();
      setSubject(""); setBody(""); setFiles([]); setCategory("");
      onCreated(t);
    } catch (err) {
      if (err instanceof ApiError) {
        const f = Object.fromEntries(Object.entries(err.fields).map(([k, v]) => [k, v[0]]));
        setFields(f);
        if (!Object.keys(f).some((k) => ["booking", "subject", "body", "files", "organization"].includes(k))) setError(err.summary);
      } else setError("The ticket wasn't sent. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const bookings = options.data?.bookings ?? [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{kind === "customer" ? "Report a problem" : "Contact platform support"}</DialogTitle>
          <DialogDescription>
            {kind === "customer" ? "Choose the booking it's about. The venue's team replies here and by email." : "The platform team replies here and by email."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <FormError message={error} />
          {kind === "customer" ? (
            <Field label="Booking" htmlFor="t-booking" error={fields.booking}>
              <Select id="t-booking" value={booking} onChange={(e) => setBooking(e.target.value)} required>
                <option value="">{options.isLoading ? "Loading your bookings…" : bookings.length ? "Choose a booking" : "You have no bookings yet"}</option>
                {bookings.map((b) => <option key={b.id} value={b.id}>{b.reference} · {b.branch} · {formatDateTime(b.starts_at)}</option>)}
              </Select>
            </Field>
          ) : orgs.length > 1 ? (
            <Field label="Organization" htmlFor="t-org" error={fields.organization}>
              <Select id="t-org" value={organization} onChange={(e) => setOrganization(e.target.value)} required>
                <option value="">Choose…</option>
                {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </Select>
            </Field>
          ) : fields.organization ? <FormError message={fields.organization} /> : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <Field label="Topic" htmlFor="t-cat">
              <Select id="t-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">Choose…</option>
                {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </Select>
            </Field>
            <Field label="Subject" htmlFor="t-subject" error={fields.subject}>
              <Input id="t-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={160} required
                placeholder={kind === "customer" ? "e.g. The AC in my room wasn't working" : "e.g. Our statement for November looks wrong"} />
            </Field>
          </div>
          <Field label="What happened?" htmlFor="t-body" error={fields.body}>
            <Textarea id="t-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} required
              placeholder="Add the details that help someone sort it out: what, when, and what you expected" />
          </Field>
          <div>
            <FilePicker files={files} onChange={setFiles} max={options.data?.limits.files ?? 5} />
            <p className="mt-1 text-xs text-muted-foreground">{fields.files ?? "Photos, PDFs, Word or Excel files, up to 5 MB each"}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !subject.trim() || !body.trim() || (kind === "customer" && !booking)}>
              {busy ? <Loader2 className="animate-spin" /> : null} Send ticket
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
