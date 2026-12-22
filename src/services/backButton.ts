import { useEffect, useRef } from "react";

// Open overlays register here so the Android back button closes the newest one first.
const handlers: Array<() => void> = [];

export const runTopBackHandler = (): boolean => {
  const top = handlers[handlers.length - 1];
  if (!top) return false;
  top();
  return true;
};

export const useBackHandler = (active: boolean, handler: () => void) => {
  const latest = useRef(handler);
  latest.current = handler;

  useEffect(() => {
    if (!active) return;
    const run = () => latest.current();
    handlers.push(run);
    return () => {
      handlers.splice(handlers.indexOf(run), 1);
    };
  }, [active]);
};
