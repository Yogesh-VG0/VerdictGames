"use client";

import { useTransition } from "react";
import PixelButton from "@/components/ui/PixelButton";

export type RouteRecoveryProps = { retry?: () => void; reset: () => void };

export default function RouteRecovery({ title, retry, reset }: RouteRecoveryProps & { title: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <section aria-labelledby="recovery-title" className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-5 text-center">
      <h1 id="recovery-title" className="max-w-lg text-balance text-xl font-bold text-foreground sm:text-2xl">
        {title}
      </h1>
      <p role="status" className="max-w-sm text-sm text-secondary">
        {pending ? "Loading this page again…" : "Check your connection or try again in a moment."}
      </p>
      <PixelButton type="button" disabled={pending} onClick={() => startTransition(retry ?? reset)} variant="secondary">
        Try again
      </PixelButton>
    </section>
  );
}
