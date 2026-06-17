// Deterministic slot proposal. Day/time math in code (never the LLM).
// No Fridays/weekends, mornings 09–12 (widen to 13), soonest first,
// annotate pending/internal, skip existing holds (no double-offer).

import { listEvents, TZ, HOLD_PREFIX, type CalEvent } from "./calendar";

const INTERNAL_DOMAIN = (process.env.INTERNAL_DOMAIN ?? "@moveoboost.com").toLowerCase();

export interface Slot {
  startLocal: string;
  endLocal: string;
  startMs: number;
  endMs: number;
  label: string;
  caveat?: string;
}

function tzOffsetMs(tz: string, at: Date): number {
  const utc = new Date(at.toLocaleString("en-US", { timeZone: "UTC" }));
  const local = new Date(at.toLocaleString("en-US", { timeZone: tz }));
  return local.getTime() - utc.getTime();
}
function localToMs(localStr: string, tz: string): number {
  const guess = new Date(localStr + "Z").getTime();
  return guess - tzOffsetMs(tz, new Date(guess));
}
function todayParts(tz: string): { y: number; m: number; d: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const [y, m, d] = f.format(new Date()).split("-").map(Number);
  return { y, m, d };
}

const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");

function classify(ev: CalEvent): "block" | "pending" | "internal" | null {
  if (ev.summary.startsWith(HOLD_PREFIX)) return "block";
  const self = ev.attendees.find((a) => a.self);
  const status = self?.responseStatus;
  if (status === "needsAction" || status === "tentative" || ev.status === "tentative") return "pending";
  if (ev.attendees.length > 0 && ev.attendees.every((a) => a.email.toLowerCase().endsWith(INTERNAL_DOMAIN))) return "internal";
  return "block";
}

export async function proposeSlots(token: string, opts: { windowDays?: number; target?: number } = {}): Promise<Slot[]> {
  const windowDays = opts.windowDays ?? 14;
  const target = opts.target ?? 4;
  const { y, m, d } = todayParts(TZ);
  const base = Date.UTC(y, m - 1, d, 12, 0, 0);

  const winStartMs = localToMs(`${y}-${pad(m)}-${pad(d)}T00:00:00`, TZ);
  const events = await listEvents(
    token,
    new Date(winStartMs).toISOString(),
    new Date(winStartMs + (windowDays + 2) * 86400_000).toISOString(),
  );

  const nowMs = Date.now();
  const buildPass = (endHour: number): Slot[] => {
    const out: Slot[] = [];
    for (let offset = 1; offset <= windowDays; offset++) {
      const day = new Date(base + offset * 86400_000);
      const dow = day.getUTCDay();
      if (dow === 5 || dow === 6 || dow === 0) continue; // no Fri/Sat/Sun
      const yy = day.getUTCFullYear(), mm = day.getUTCMonth() + 1, dd = day.getUTCDate();
      for (let hour = 9; hour < endHour; hour++) {
        const startLocal = `${yy}-${pad(mm)}-${pad(dd)}T${pad(hour)}:00:00`;
        const endLocal = `${yy}-${pad(mm)}-${pad(dd)}T${pad(hour + 1)}:00:00`;
        const startMs = localToMs(startLocal, TZ);
        const endMs = localToMs(endLocal, TZ);
        if (startMs < nowMs) continue;
        const verdicts = events.filter((e) => startMs < e.endMs && e.startMs < endMs).map(classify);
        if (verdicts.includes("block")) continue;
        let caveat: string | undefined;
        if (verdicts.includes("pending")) caveat = "⚠️ pending invite – check before confirming";
        else if (verdicts.includes("internal")) caveat = "(internal – flexible)";
        out.push({ startLocal, endLocal, startMs, endMs, label: `${WEEKDAY[dow]}, ${MONTH[mm - 1]} ${dd}, ${pad(hour)}:00–${pad(hour + 1)}:00`, caveat });
      }
    }
    return out;
  };

  let slots = buildPass(12);
  if (slots.length < 3) slots = buildPass(13);
  return slots.slice(0, target);
}
