import { useRef, type RefObject } from 'react';

/** The value of the newest render, for listeners that must not run their effect again when the host passes a new function. */
export function useLatest<T>(value: T): RefObject<T> {
  const latest = useRef(value);
  latest.current = value;
  return latest;
}
