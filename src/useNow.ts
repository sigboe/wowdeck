import { useEffect, useRef, useState } from "react";

/**
 * The time now, moved on every 30 s so "5 minutes ago" stays true, and at
 * once whenever `moveOn` changes (new data arrived, say).
 */
export function useNow(moveOn?: unknown): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const seen = useRef(moveOn);
  useEffect(() => {
    if (seen.current !== moveOn) {
      seen.current = moveOn;
      setNow(Date.now());
    }
  }, [moveOn]);
  return now;
}
