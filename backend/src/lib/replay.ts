import { createHash } from "node:crypto";

// Only store digests of authenticated events. One cache per process.
export function replayCache(limit = 10000, ttl = 600000) {
  const events = new Map<string, number>();
  return (channel: string, id: unknown, now = Date.now()) => {
    if ((typeof id !== "string" && typeof id !== "number") || id === "") return false;
    const digest = createHash("sha256").update(channel + ":" + id).digest("hex");
    if ((events.get(digest) ?? 0) > now) return true;
    events.delete(digest);
    if (events.size >= limit) events.delete(events.keys().next().value!);
    events.set(digest, now + ttl);
    return false;
  };
}
