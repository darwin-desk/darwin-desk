"use client";

import { useEffect, useRef } from "react";

// Counts to the server-rendered value when it scrolls into view: from 0 the first time, from the value
// it last reached when a refresh changes it. The real value is in the HTML; without JS or with reduced
// motion nothing changes.
export function Count({ value }: { value: number }) {
  const ref = useRef<HTMLElement>(null);
  const reached = useRef(0);
  useEffect(() => {
    const element = ref.current;
    if (!element || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      const start = performance.now();
      const from = reached.current;
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / 900);
        element.textContent = String(Math.round(from + (value - from) * t));
        if (t < 1) frame = requestAnimationFrame(step);
        else reached.current = value;
      };
      frame = requestAnimationFrame(step);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      element.textContent = String(value);
    };
  }, [value]);
  return <b ref={ref}>{value}</b>;
}
