"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

const EVERY_MS = 20_000;

// Re-runs the server render of this page every 20 s while the tab is visible. `renderedAt` is the
// server's render time: a new value means a refresh landed. Ages are measured on the client clock.
export function AutoRefresh({ renderedAt }: { renderedAt: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [clock, setClock] = useState(() => {
    const now = Date.now();
    return { landed: now, now };
  });
  const lastTry = useRef(0);

  useEffect(() => {
    const now = Date.now();
    setClock({ landed: now, now });
  }, [renderedAt]);

  useEffect(() => {
    // A hidden tab asks for nothing; becoming visible ticks at once, so a stale page refreshes right away.
    const tick = () => {
      if (!document.hidden) setClock((c) => ({ ...c, now: Date.now() }));
    };
    const id = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  useEffect(() => {
    if (pending || clock.now - clock.landed < EVERY_MS || clock.now - lastTry.current < EVERY_MS) return;
    lastTry.current = clock.now;
    startTransition(() => router.refresh());
  }, [clock, pending, router]);

  return <span className="dd-live">Live · updated {Math.max(0, Math.round((clock.now - clock.landed) / 1000))}s ago</span>;
}
