"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Refresh the existing server report, which schedules a bounded batch after responding.
// Stop polling a stalled server. A changed count starts a new window of two attempts.
export function PeopleRefresh({ counted }: { counted: number }) {
  const router = useRouter();
  useEffect(() => {
    let attempts = 0;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      router.refresh();
      if (++attempts >= 2) window.clearInterval(timer);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [counted, router]);
  return null;
}
