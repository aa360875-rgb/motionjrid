/** Baghdad is UTC+3 all year. */
const OFFSET = 3 * 3600_000;
export type Slot = { weekday: number; local_time: string };

export const localDay = (d = new Date()) => new Date(d.getTime() + OFFSET).toISOString().slice(0, 10);

/** Earliest slot after `from` that is not taken, looking eight weeks ahead. */
export function nextSlot(slots: Slot[], taken: Set<string>, from = new Date()): string | null {
  const start = new Date(from.getTime() + OFFSET);
  const options: string[] = [];
  for (let d = 0; d < 56; d++) {
    const day = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + d));
    for (const s of slots) if (s.weekday === day.getUTCDay()) {
      const [h, m] = s.local_time.split(':').map(Number);
      options.push(new Date(day.getTime() + (h! * 60 + m!) * 60_000 - OFFSET).toISOString());
    }
  }
  return options.sort().find((t) => t > from.toISOString() && !taken.has(t)) ?? null;
}
