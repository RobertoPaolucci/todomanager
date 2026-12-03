import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

export function matchesWebhookSecret(provided: unknown, expected: string) {
  if (typeof provided !== "string") return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(provided), digest(expected));
}

export function webhookDiagnostic(
  webhook: "prenotazioni" | "google-calendar" | "viator-email",
  stage: string,
  status: number,
  details: Record<string, string | number | boolean | null | string[]> = {},
) {
  const write = status >= 500 ? console.error : status >= 400 ? console.warn : console.info;
  write(JSON.stringify({ event: "webhook", webhook, stage, status, ...details }));
}
