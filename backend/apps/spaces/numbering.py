"""Seat number generation. Pure functions, shared by bulk generation and (M2) layout publishing.

Schemes:
  row_letter   → A01, A02 … B01   (row letter + zero-padded column)
  row_number   → 1-01, 1-02 …     (row number + separator + column)
  sequential   → 001, 002, 003 …  (running number, row-major)
"""

from __future__ import annotations

from dataclasses import dataclass

SCHEMES = ("row_letter", "row_number", "sequential")


def row_letters(index: int) -> str:
    """0 → A, 25 → Z, 26 → AA, 27 → AB (spreadsheet-style)."""
    if index < 0:
        raise ValueError("index must be >= 0")
    out = ""
    n = index + 1
    while n:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


@dataclass(frozen=True)
class NumberingPattern:
    scheme: str = "row_letter"
    prefix: str = ""
    padding: int = 2
    start: int = 1
    separator: str = "-"
    start_row: int = 0  # offset for row labels, e.g. 1 starts at "B"

    def __post_init__(self):
        if self.scheme not in SCHEMES:
            raise ValueError(f"scheme must be one of {SCHEMES}")
        if not 1 <= self.padding <= 6:
            raise ValueError("padding must be between 1 and 6")

    def label(self, row: int, col: int, cols: int) -> str:
        if self.scheme == "row_letter":
            body = f"{row_letters(row + self.start_row)}{str(col + self.start).zfill(self.padding)}"
        elif self.scheme == "row_number":
            body = f"{row + self.start_row + 1}{self.separator}{str(col + self.start).zfill(self.padding)}"
        else:
            body = str(row * cols + col + self.start).zfill(self.padding)
        return f"{self.prefix}{body}"


def generate_grid(rows: int, cols: int, pattern: NumberingPattern) -> list[tuple[int, int, str]]:
    """Returns (row, col, seat_number) for a rows×cols grid in row-major order."""
    labels = [(r, c, pattern.label(r, c, cols)) for r in range(rows) for c in range(cols)]
    seen: set[str] = set()
    for *_, label in labels:
        if label in seen:
            raise ValueError(f"Pattern produces duplicate seat number '{label}'")
        seen.add(label)
    return labels
