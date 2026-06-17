// Structured Google Calendar client (typed objects).

export const TZ = process.env.TIMEZONE ?? "Asia/Jerusalem";
export const HOLD_PREFIX = "🔒 Pending client confirmation";
export const HOLD_COLOR_ID = "6"; // Tangerine

export interface CalAttendee { email: string; self?: boolean; responseStatus?: string }
export interface CalEvent {
  id: string;
  summary: string;
  startMs: number;
  endMs: number;
  status?: string;
  attendees: CalAttendee[];
  description?: string;
}

async function calFetch(token: string, path: string, options?: RequestInit): Promise<any> {
  const res = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(options?.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`Calendar API ${res.status}: ${await res.text()}`);
  if (res.status === 204) return {};
  return res.json();
}

function toMs(t?: { dateTime?: string; date?: string }): number {
  if (!t) return NaN;
  if (t.dateTime) return new Date(t.dateTime).getTime();
  if (t.date) return new Date(t.date + "T00:00:00").getTime();
  return NaN;
}

export async function listEvents(token: string, timeMinISO: string, timeMaxISO: string): Promise<CalEvent[]> {
  const data = await calFetch(
    token,
    `/calendars/primary/events?timeMin=${encodeURIComponent(timeMinISO)}&timeMax=${encodeURIComponent(timeMaxISO)}&maxResults=250&singleEvents=true&orderBy=startTime`,
  ) as { items?: any[] };
  return (data.items ?? [])
    .filter((e) => e.status !== "cancelled")
    .map((e) => ({
      id: e.id,
      summary: e.summary ?? "",
      startMs: toMs(e.start),
      endMs: toMs(e.end),
      status: e.status,
      description: e.description,
      attendees: (e.attendees ?? []).map((a: any) => ({ email: a.email ?? "", self: a.self, responseStatus: a.responseStatus })),
    }))
    .filter((e) => !Number.isNaN(e.startMs) && !Number.isNaN(e.endMs));
}

export async function createHold(
  token: string,
  opts: { title: string; startLocal: string; endLocal: string; description: string },
): Promise<string> {
  const created = await calFetch(token, "/calendars/primary/events", {
    method: "POST",
    body: JSON.stringify({
      summary: opts.title,
      description: opts.description,
      colorId: HOLD_COLOR_ID,
      transparency: "opaque",
      start: { dateTime: opts.startLocal, timeZone: TZ },
      end: { dateTime: opts.endLocal, timeZone: TZ },
    }),
  }) as { id: string };
  return created.id;
}

export async function deleteEvent(token: string, eventId: string): Promise<void> {
  await calFetch(token, `/calendars/primary/events/${eventId}`, { method: "DELETE" });
}
