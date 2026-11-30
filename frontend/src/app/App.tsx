import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Globe, Loader2 } from "lucide-react";
import * as React from "react";
import { RouterProvider } from "react-router-dom";
import { Toaster } from "sonner";
import { RevealObserver } from "@/components/motion";
import { ApiError } from "@/services/api";
import { useAuth } from "@/stores/auth";
import { useSite } from "@/stores/site";
import { router } from "./router";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
    },
  },
});

function SiteMessage({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
      <Globe className="h-10 w-10 text-muted-foreground" />
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="max-w-md text-muted-foreground">{text}</p>
    </div>
  );
}

export function App() {
  const bootstrap = useAuth((s) => s.bootstrap);
  const { status, load } = useSite();
  React.useEffect(() => {
    void load();
    void bootstrap();
  }, [bootstrap, load]);

  if (status === "loading") {
    return <div className="flex min-h-screen items-center justify-center text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" aria-label="Loading" /></div>;
  }
  if (status === "unknown") return <SiteMessage title="Site not found" text="There is no study center at this address. Check the link, or ask the center for its correct address." />;
  if (status === "unavailable") return <SiteMessage title="Site unavailable" text="This study center's site is temporarily unavailable. Please try again later." />;
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <RevealObserver />
      <Toaster richColors position="bottom-right" />
    </QueryClientProvider>
  );
}
