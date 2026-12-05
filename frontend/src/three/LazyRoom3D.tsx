import { Loader2 } from "lucide-react";
import * as React from "react";
import type { Room3DProps } from "./Room3D";

/** three.js is ~600 kB; load it only on screens that actually show a 3D view. */
const Room3DImpl = React.lazy(() => import("./Room3D"));

export function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return !!(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export function LazyRoom3D(props: Room3DProps) {
  const [webgl] = React.useState(supportsWebGL);
  if (!webgl) {
    return (
      <div className="flex h-full min-h-[320px] items-center justify-center rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
        3D view needs WebGL, which this browser or device does not provide. The 2D floor plan shows the same layout.
      </div>
    );
  }
  return (
    <React.Suspense
      fallback={
        <div className="flex h-full min-h-[320px] items-center justify-center text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading 3D view" />
        </div>
      }
    >
      <Room3DImpl {...props} />
    </React.Suspense>
  );
}
