import { GraduationCap } from "lucide-react";
import { useBranding } from "@/stores/site";
import { cn } from "@/utils/cn";

/** The current site's logo (or the default mark) and name. */
export function BrandMark({ className, iconClassName, showName = true }: { className?: string; iconClassName?: string; showName?: boolean }) {
  const b = useBranding();
  return (
    <span className={cn("flex items-center gap-2 font-semibold", className)}>
      {b.logo_url ? <img src={b.logo_url} alt="" className={cn("h-7 w-7 rounded object-contain", iconClassName)} /> : <GraduationCap className={cn("h-6 w-6 text-primary", iconClassName)} />}
      {showName ? <span className="truncate">{b.name}</span> : null}
    </span>
  );
}
