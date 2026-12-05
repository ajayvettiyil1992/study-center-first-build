import { cn } from "@/utils/cn";

/**
 * The Seats and Spots mark: three cells of a honeycomb, and a fourth lifted above them in amber, the spot
 * that is yours. The three cells take the text colour (navy by default, white on the dark sidebar).
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="270 280 718 798" aria-hidden="true" className={cn("text-[#11105b]", className)}>
      <g strokeWidth="22" strokeLinejoin="round">
        <polygon points="450,550 608,637 608,787 450,874 292,787 292,637" fill="currentColor" stroke="currentColor" />
        <polygon points="807,550 966,637 966,787 807,874 648,787 648,637" fill="currentColor" stroke="currentColor" />
        <polygon points="628,793 772,872 772,977 628,1056 484,977 484,872" fill="currentColor" stroke="currentColor" />
        <polygon points="628,302 785,388 785,466 628,553 471,466 471,388" fill="#fea704" stroke="#fea704" />
        <polygon points="471,496 628,582 785,496 785,522 628,614 471,522" fill="#fea704" stroke="#fea704" />
      </g>
    </svg>
  );
}
