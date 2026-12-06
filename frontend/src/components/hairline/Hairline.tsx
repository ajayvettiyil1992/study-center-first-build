import * as React from "react";
import kernelSource from "./kernel.js?raw";
import { cn } from "@/utils/cn";

/**
 * Hosts a Hairline figure (an isometric line drawing that answers the pointer) the way the package's bench
 * does: the kernel and the figure run unchanged, from their own files, and this component owns the stage,
 * the svg and the read-out. Figures are made with the hairline-create skill; their sources live in
 * design/hairline, and a copy of each sits beside this file.
 */

interface Figure {
  name: string;
  means: string;
  range: [number, number, number];
  mount: (host: { stage: HTMLElement; svg: SVGSVGElement; read: { textContent: string } }, value: number) => { set: (v: number) => void; destroy: () => void };
}
interface Kernel {
  inject: (root: Document) => void;
  mk: (tag: string, attrs: Record<string, string>, parent: Element) => SVGSVGElement;
}

let kernel: Kernel | null = null;
const getKernel = () => (kernel ??= new Function(`${kernelSource}\nreturn HL;`)() as Kernel);

/** Runs a figure's source and returns what it hands to `hairline({...})`. */
function loadFigure(source: string): Figure {
  let figure: Figure | null = null;
  new Function("HL", "hairline", source)(getKernel(), (f: Figure) => { figure = f; });
  if (!figure) throw new Error("hairline: the figure did not call hairline().");
  return figure;
}

export function Hairline({ source, className, showReadout = true, decorative = false, onRead }: {
  source: string;
  className?: string;
  showReadout?: boolean;
  /** A background figure: hidden from assistive tech, still answering the pointer. */
  decorative?: boolean;
  /** Hears the figure's read-out: what is under the pointer, or "rest". */
  onRead?: (text: string) => void;
}) {
  const stageRef = React.useRef<HTMLDivElement>(null);
  const figure = React.useMemo(() => loadFigure(source), [source]);
  const [readout, setReadout] = React.useState("rest");
  const onReadRef = React.useRef(onRead);
  onReadRef.current = onRead;

  React.useEffect(() => {
    const stage = stageRef.current;
    // The kernel's frame loop sleeps offscreen through IntersectionObserver; without it (old browsers, jsdom) draw nothing.
    if (!stage || typeof IntersectionObserver === "undefined") return;
    const HL = getKernel();
    HL.inject(document);
    const svg = HL.mk("svg", { viewBox: "0 0 400 320", "aria-hidden": "true" }, stage);
    let text = "rest";
    const read = {
      get textContent() { return text; },
      set textContent(value: string) { text = value == null ? "" : String(value); setReadout(text); onReadRef.current?.(text); },
    };
    const handle = figure.mount({ stage, svg, read }, figure.range[1]);
    return () => {
      handle.destroy();
      svg.remove();
    };
  }, [figure]);

  return (
    <div className={cn("relative", className)}>
      <div ref={stageRef} data-hairline={figure.name} {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": figure.means })} />
      {showReadout && !decorative ? (
        <span aria-hidden="true" className="pointer-events-none absolute right-3 top-2 font-mono text-xs text-muted-foreground">{readout}</span>
      ) : null}
    </div>
  );
}
