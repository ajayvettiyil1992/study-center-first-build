import { ChevronLeft, ChevronRight, Inbox, Search } from "lucide-react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { Paginated } from "@/types/api";
import { cn } from "@/utils/cn";

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  className?: string;
  sortKey?: string;
}

export function DataTable<T extends { id: string }>({
  columns,
  data,
  isLoading,
  error,
  page,
  pageSize,
  onPageChange,
  ordering,
  onOrderingChange,
  empty,
  rowActions,
  onRowClick,
  selectedId,
}: {
  columns: Column<T>[];
  data: Paginated<T> | undefined;
  isLoading: boolean;
  error?: unknown;
  page: number;
  pageSize: number;
  onPageChange: (p: number) => void;
  ordering?: string;
  onOrderingChange?: (o: string) => void;
  empty: { title: string; description?: string; action?: React.ReactNode };
  rowActions?: (row: T) => React.ReactNode;
  /** Opens a row (e.g. a side panel); the row is highlighted while selected. */
  onRowClick?: (row: T) => void;
  selectedId?: string | null;
}) {
  const totalPages = data ? Math.max(1, Math.ceil(data.count / pageSize)) : 1;
  return (
    <div className="overflow-hidden rounded-3xl border bg-card shadow-tier1">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b text-left text-[13px] text-muted-foreground">
            <tr>
              {columns.map((c) => {
                const active = ordering?.replace("-", "") === c.sortKey;
                return (
                  <th key={c.key} className={cn("h-12 whitespace-nowrap px-5 font-semibold", c.className)}>
                    {c.sortKey && onOrderingChange ? (
                      <button
                        className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}
                        onClick={() =>
                          onOrderingChange(ordering === c.sortKey ? `-${c.sortKey}` : (c.sortKey as string))
                        }
                      >
                        {c.header}
                        {active ? (ordering?.startsWith("-") ? "↓" : "↑") : null}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
              {rowActions ? <th className="h-12 w-px px-5" /> : null}
            </tr>
          </thead>
          <tbody className="stagger-in">
            {isLoading && !data
              ? Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b last:border-0">
                    {columns.map((c) => (
                      <td key={c.key} className="px-5 py-4">
                        <Skeleton className="h-4 w-full max-w-[160px]" />
                      </td>
                    ))}
                    {rowActions ? <td /> : null}
                  </tr>
                ))
              : data?.results.map((row) => (
                  <tr
                    key={row.id}
                    onClick={onRowClick ? (e) => { if (!(e.target as HTMLElement).closest("button,a,input,select,label")) onRowClick(row); } : undefined}
                    className={cn(
                      "border-b transition-colors last:border-0 hover:bg-muted/40",
                      onRowClick && "cursor-pointer",
                      selectedId === row.id && "bg-primary/5 hover:bg-primary/5",
                    )}
                  >
                    {columns.map((c) => (
                      <td key={c.key} className={cn("px-5 py-3.5 align-middle", c.className)}>
                        {c.cell(row)}
                      </td>
                    ))}
                    {rowActions ? <td className="whitespace-nowrap px-5 py-2 text-right">{rowActions(row)}</td> : null}
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      {error ? (
        <div className="p-8 text-center text-sm text-destructive">Could not load data. Please retry.</div>
      ) : data && data.results.length === 0 ? (
        <EmptyState {...empty} />
      ) : null}
      {data && data.count > pageSize ? (
        <div className="flex items-center justify-between border-t px-5 py-3 text-sm text-muted-foreground">
          <span>
            Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, data.count)} of {data.count}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page">
              <ChevronLeft /> Previous
            </Button>
            <span className="hidden px-1 tabular-nums sm:inline">
              {page} / {totalPages}
            </span>
            <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)} aria-label="Next page">
              Next <ChevronRight />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function EmptyState({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      <div className="animate-float rounded-full bg-primary/10 p-4 text-primary">
        <Inbox className="h-6 w-6" />
      </div>
      <p className="text-base font-semibold">{title}</p>
      {description ? <p className="max-w-sm text-sm text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder = "Search…" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [local, setLocal] = React.useState(value);
  React.useEffect(() => setLocal(value), [value]);
  React.useEffect(() => {
    const t = setTimeout(() => local !== value && onChange(local), 300);
    return () => clearTimeout(t);
  }, [local, value, onChange]);
  return (
    <div className="relative w-full sm:w-72">
      <Search className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-muted-foreground" />
      <Input value={local} onChange={(e) => setLocal(e.target.value)} placeholder={placeholder} className="pl-10" aria-label="Search" />
    </div>
  );
}

/** Table state (page, search, ordering, filters) in one hook. */
export function useTableState(initial: { ordering?: string; filters?: Record<string, string> } = {}) {
  const [page, setPage] = React.useState(1);
  const [search, setSearchRaw] = React.useState("");
  const [ordering, setOrderingRaw] = React.useState(initial.ordering ?? "");
  const [filters, setFiltersRaw] = React.useState<Record<string, string>>(initial.filters ?? {});
  const pageSize = 20;
  const setSearch = React.useCallback((s: string) => {
    setSearchRaw(s);
    setPage(1);
  }, []);
  const setOrdering = (o: string) => {
    setOrderingRaw(o);
    setPage(1);
  };
  const setFilter = (k: string, v: string) => {
    setFiltersRaw((f) => ({ ...f, [k]: v }));
    setPage(1);
  };
  return {
    page, setPage, pageSize, search, setSearch, ordering, setOrdering, filters, setFilter,
    query: { page, page_size: pageSize, search, ordering, ...filters },
  };
}
