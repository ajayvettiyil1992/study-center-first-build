import QRCode from "qrcode";
import * as React from "react";
import { Skeleton } from "@/components/ui/skeleton";

/** Renders a signed check-in pass as a QR code (generated locally; the token never leaves the page). */
export function PassQR({ token, size = 220, label }: { token: string; size?: number; label?: string }) {
  const [src, setSrc] = React.useState<string>();
  React.useEffect(() => {
    let alive = true;
    QRCode.toDataURL(token, { errorCorrectionLevel: "M", margin: 1, width: size * 2 })
      .then((url) => alive && setSrc(url))
      .catch(() => alive && setSrc(undefined));
    return () => {
      alive = false;
    };
  }, [token, size]);
  if (!src) return <Skeleton style={{ width: size, height: size }} />;
  return <img src={src} width={size} height={size} alt={label ?? "Check-in QR code"} className="rounded-2xl border bg-white p-1" data-testid="pass-qr" data-token={token} />;
}
