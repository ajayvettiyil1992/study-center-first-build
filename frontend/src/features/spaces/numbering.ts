/**
 * Client-side preview of seat numbering. Mirrors backend `apps/spaces/numbering.py`;
 * the server generates the authoritative numbers.
 */
export type Scheme = "row_letter" | "row_number" | "sequential";

export function rowLetters(index: number): string {
  let out = "";
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export interface Pattern {
  scheme: Scheme;
  prefix: string;
  padding: number;
  start: number;
  startRow: number;
  separator?: string;
}

export function seatLabel(p: Pattern, row: number, col: number, cols: number): string {
  const pad = (n: number) => String(n).padStart(p.padding, "0");
  let body: string;
  if (p.scheme === "row_letter") body = `${rowLetters(row + p.startRow)}${pad(col + p.start)}`;
  else if (p.scheme === "row_number") body = `${row + p.startRow + 1}${p.separator ?? "-"}${pad(col + p.start)}`;
  else body = pad(row * cols + col + p.start);
  return `${p.prefix}${body}`;
}

export function previewGrid(p: Pattern, rows: number, cols: number): string[][] {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => seatLabel(p, r, c, cols)));
}
