"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

const EVERY_MS = 20_000;

// Re-runs the server render of this page every 20 s while the tab is visible. `renderedAt` is the
// server's render time: a new value means a refresh landed. The page is cached for up to 30 s, so
// the label shows the age of the data (since that render), not the time since this tab fetched it.
export function AutoRefresh({ renderedAt }: { renderedAt: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [clock, setClock] = useState(() => {
    const now = Date.now();
    return { landed: now, now };
  });
  const lastTry = useRef(0);
  // The server and the first client render must print the same text, so the age starts at 0.
  const [ticked, setTicked] = useState(false);

  useEffect(() => {
    const now = Date.now();
    setClock({ landed: now, now });
  }, [renderedAt]);

  useEffect(() => {
    // A hidden tab asks for nothing; becoming visible ticks at once, so a stale page refreshes right away.
    const tick = () => {
      if (document.hidden) return;
      setTicked(true);
      setClock((c) => ({ ...c, now: Date.now() }));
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

  // Before the first tick `now` is the load time, which can sit before a later render; never show a negative age.
  const age = ticked ? Math.max(0, Math.round((clock.now - renderedAt) / 1000)) : 0;
  return <span className="dd-live">Live · data from {age}s ago</span>;
}
