"use client";

import { useLinkStatus } from "next/link";

export default function NavigationProgress() {
  const { pending } = useLinkStatus();
  if (!pending) return null;

  return (
    <span
      role="status"
      className="pointer-events-none absolute inset-x-2 bottom-0 h-1 rounded-full bg-current motion-safe:animate-pulse"
    >
      <span className="sr-only">Caricamento in corso</span>
    </span>
  );
}
