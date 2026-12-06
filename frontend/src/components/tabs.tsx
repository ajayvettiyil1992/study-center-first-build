import { cn } from "@/utils/cn";

/** Segmented pill tabs (Stitch). */
export function Tabs<T extends string>({ value, onChange, items, className }: { value: T; onChange: (v: T) => void; items: { value: T; label: string }[]; className?: string }) {
  return (
    <div role="tablist" className={cn("mb-5 inline-flex max-w-full flex-wrap gap-1 rounded-full bg-muted p-1", className)}>
      {items.map((i) => (
        <button
          key={i.value}
          type="button"
          role="tab"
          aria-selected={value === i.value}
          onClick={() => onChange(i.value)}
          className={cn(
            "rounded-full px-4 py-1.5 text-sm font-medium transition-colors duration-150",
            value === i.value ? "bg-card text-primary shadow-tier1" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}
