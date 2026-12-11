import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A function that keeps its identity across renders and always calls the latest `fn`. Lists of
 * hundreds of cards (600 scenes of a 60-minute video) pass such handlers to memoized cards, so a
 * change of one scene renders one card instead of all of them.
 */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
