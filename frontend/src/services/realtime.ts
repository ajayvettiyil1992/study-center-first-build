/**
 * Live seat status (M8). The server only says "something changed in this room"; the caller then
 * refetches availability over HTTP, so a websocket message never decides availability (D13).
 */
import * as React from "react";
import { useAuth } from "@/stores/auth";

export type LiveState = "connecting" | "live" | "offline";

export function roomSocketUrl(roomId: string, token?: string | null): string {
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  const q = token ? `?token=${encodeURIComponent(token)}` : "";
  return `${proto}://${window.location.host}/ws/rooms/${roomId}/availability/${q}`;
}

export function useRoomLive(roomId: string | undefined, onChange: () => void): LiveState {
  const [state, setState] = React.useState<LiveState>("connecting");
  const callback = React.useRef(onChange);
  callback.current = onChange;
  const token = useAuth((s) => s.accessToken);
  const tokenRef = React.useRef(token);
  tokenRef.current = token;

  React.useEffect(() => {
    if (!roomId || typeof WebSocket === "undefined") return;
    let ws: WebSocket | null = null;
    let closed = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    let debounce: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      setState("connecting");
      ws = new WebSocket(roomSocketUrl(roomId, tokenRef.current));
      ws.onopen = () => {
        attempt = 0;
        setState("live");
        ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: "ping" })), 25_000);
      };
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data as string) as { type: string };
          if (msg.type === "seat.status") {
            clearTimeout(debounce);
            debounce = setTimeout(() => callback.current(), 250); // coalesce bursts (multi-seat bookings)
          }
        } catch {
          /* ignore malformed frames */
        }
      };
      ws.onclose = (e) => {
        clearInterval(ping);
        if (closed) return;
        setState("offline");
        if (e.code === 4404) return; // room not visible: do not retry
        attempt += 1;
        retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempt));
        // Catch up on anything missed while disconnected.
        if (attempt === 1) callback.current();
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(ping);
      clearTimeout(debounce);
      ws?.close();
    };
  }, [roomId]);

  return state;
}
