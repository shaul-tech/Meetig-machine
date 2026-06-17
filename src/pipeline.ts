// The pipeline: extract → draft → propose slots → block (PHs) → save Gmail draft → release.
// Auth comes from this service's OWN token store (./google), per user.

import { getAccessToken } from "./google";
import { oneShot } from "./llm";
import { proposeSlots, type Slot } from "./slots";
import { listEvents, createHold, deleteEvent, HOLD_PREFIX } from "./calendar";
import { setSession, type MeetingSession, type ExtractedMeeting } from "./session";

const INTERNAL_DOMAIN = (process.env.INTERNAL_DOMAIN ?? "@moveoboost.com").toLowerCase();

function parseJson<T>(raw: string): T | null {
  const cleaned = raw.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try { return JSON.parse(cleaned) as T; } catch { return null; }
}

// ── Gmail draft (gmail.compose) ──────────────────────────────────────────────────
function encodeMime(to: string, cc: string, subject: string, body: string): string {
  const h = [`To: ${to}`];
  if (cc) h.push(`Cc: ${cc}`);
  h.push(`Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", body);
  return Buffer.from(h.join("\r\n")).toString("base64url");
}
async function createDraft(token: string, to: string, cc: string, subject: string, body: string): Promise<void> {
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message: { raw: encodeMime(to, cc, subject, body) } }),
  });
  if (!res.ok) throw new Error(`Gmail draft ${res.status}: ${await res.text()}`);
}

// ── Extraction & drafting ─────────────────────────────────────────────────────────
const EXTRACT_SYSTEM = `You extract structured meeting details from a meeting summary/transcript.
Respond with ONLY a JSON object, no prose, no code fences:
{
  "clientName": string,
  "clientEmails": string[],   // external attendees to send the follow-up TO (NOT internal company emails)
  "ccEmails": string[],
  "topic": string,
  "proposedDate": string | null,
  "summaryPoints": string[],
  "nextSteps": string[],
  "language": string,         // language for the email, matching the meeting
  "missing": string[]         // critical missing info; [] if all good
}
If no external client email is present, add "no client email" to "missing".`;

export async function extractMeeting(rawText: string): Promise<ExtractedMeeting> {
  const parsed = parseJson<ExtractedMeeting>(await oneShot(EXTRACT_SYSTEM, rawText));
  if (!parsed) {
    return { clientName: "", clientEmails: [], ccEmails: [], topic: "", proposedDate: null,
      summaryPoints: [], nextSteps: [], language: "English", missing: ["could not parse the meeting details"] };
  }
  parsed.clientEmails = (parsed.clientEmails ?? []).filter((e) => !e.toLowerCase().endsWith(INTERNAL_DOMAIN));
  parsed.ccEmails = (parsed.ccEmails ?? []).filter((e) => !e.toLowerCase().endsWith(INTERNAL_DOMAIN));
  parsed.missing = parsed.missing ?? [];
  if (!parsed.clientEmails.length && !parsed.missing.includes("no client email")) parsed.missing.push("no client email");
  return parsed;
}

const slotsBlock = (slots: Slot[]) =>
  slots.map((s, i) => `${i + 1}. ${s.label}${s.caveat ? `  ${s.caveat}` : ""}`).join("\n");

const DRAFT_SYSTEM = `You write a short, warm, professional post-meeting follow-up email.
Write the ENTIRE email body (no subject line) in the requested language.
- Thank them, summarize key points, confirm next steps.
- Invite them to pick a time from the proposed slots, included VERBATIM as given —
  never change/translate/recompute the dates/times; keep any annotation marks.
- Close with the sender's name.
Respond with ONLY the email body.`;

export async function buildDraft(m: ExtractedMeeting, slots: Slot[], senderName: string): Promise<{ subject: string; body: string }> {
  const body = await oneShot(DRAFT_SYSTEM, [
    `Language: ${m.language}`,
    `Sender name: ${senderName}`,
    `Client: ${m.clientName}`,
    `Topic: ${m.topic}`,
    `Summary points:\n- ${m.summaryPoints.join("\n- ")}`,
    `Next steps:\n- ${m.nextSteps.join("\n- ")}`,
    `Proposed time slots (include verbatim):\n${slotsBlock(slots)}`,
  ].join("\n\n"));
  const subject = m.topic ? `${m.topic} — follow-up` : `Follow-up — ${m.clientName}`;
  return { subject, body };
}

function renderDraft(s: MeetingSession): string {
  const m = s.meeting;
  return [
    `*Draft follow-up — ${m.clientName || "client"}*`,
    `*To:* ${m.clientEmails.join(", ") || "—"}${m.ccEmails.length ? `   *Cc:* ${m.ccEmails.join(", ")}` : ""}`,
    `*Subject:* ${s.subject}`,
    "", s.body, "", "—",
    `Reply with edits (e.g. "make it shorter", "drop slot 2"), or *approve* to save it as a Gmail draft + block the slots.`,
  ].join("\n");
}

// ── Trigger ─────────────────────────────────────────────────────────────────────
export interface PrepareResult { message: string; session?: MeetingSession; }

export async function prepareFromText(rawText: string, ownerEmail: string): Promise<PrepareResult> {
  const meeting = await extractMeeting(rawText);
  if (meeting.missing.length) {
    return { message: `I couldn't draft this yet — missing/unclear:\n• ${meeting.missing.join("\n• ")}\n\nReply with the missing detail and I'll continue.` };
  }
  const calToken = await getAccessToken("calendar", ownerEmail);
  if (!calToken) return { message: "Your Google account isn't connected. Use the Connect link, then try again." };

  const slots = await proposeSlots(calToken);
  if (!slots.length) return { message: "No free morning slots in the next two weeks. Want me to widen the search?" };

  const senderName = ownerEmail.split("@")[0].split(/[.\-_]/)[0].replace(/^\w/, (c) => c.toUpperCase());
  const { subject, body } = await buildDraft(meeting, slots, senderName);
  const session: MeetingSession = { threadTs: "", channel: "", ownerEmail, meeting, slots, subject, body, status: "draft", holdEventIds: [] };
  return { message: renderDraft(session), session };
}

export async function revise(session: MeetingSession, instruction: string): Promise<string> {
  session.body = await oneShot(
    `You are revising a follow-up email draft per the user's instruction. Keep the same language.
Preserve the proposed time slots verbatim unless explicitly told to change them. Respond with ONLY the full revised body.`,
    `Current draft:\n"""\n${session.body}\n"""\n\nProposed slots (keep verbatim unless told otherwise):\n${slotsBlock(session.slots)}\n\nInstruction: ${instruction}`,
  );
  setSession(session);
  return renderDraft(session);
}

export async function confirmAndSave(session: MeetingSession): Promise<{ ok: boolean; message: string }> {
  const [gmailToken, calToken] = await Promise.all([
    getAccessToken("gmail", session.ownerEmail),
    getAccessToken("calendar", session.ownerEmail),
  ]);
  if (!gmailToken || !calToken) return { ok: false, message: "Your Google account isn't connected. Use the Connect link and reply *approve* again." };

  const m = session.meeting;
  try {
    await createDraft(gmailToken, m.clientEmails.join(","), m.ccEmails.join(","), session.subject, session.body);
  } catch (err) {
    return { ok: false, message: `Couldn't save the Gmail draft: ${(err as Error).message}\n\nFix that and reply *approve* again.` };
  }

  const description = [
    "Pending client confirmation hold (Meeting Machine).",
    `Client: ${m.clientName}`,
    `ClientEmails: ${[...m.clientEmails, ...m.ccEmails].join(", ")}`,
    `Project: ${m.topic}`,
  ].join("\n");

  const ids: string[] = [];
  for (const slot of session.slots) {
    try {
      ids.push(await createHold(calToken, { title: `${HOLD_PREFIX} – ${m.clientName}`, startLocal: slot.startLocal, endLocal: slot.endLocal, description }));
    } catch { /* skip a slot that fails to block */ }
  }
  session.holdEventIds = ids;
  session.status = "sent";
  setSession(session);

  return { ok: true, message: [
    `📝 Saved as a Gmail draft (To: ${m.clientEmails.join(", ")}${m.ccEmails.length ? `, Cc: ${m.ccEmails.join(", ")}` : ""}) — open Gmail to review and send it.`,
    `Blocked ${ids.length} slot${ids.length === 1 ? "" : "s"} as "${HOLD_PREFIX} – ${m.clientName}". I'll release the rest once the client books.`,
  ].join("\n") };
}

// ── Release (polled, per user) ────────────────────────────────────────────────────
const clientFromHold = (s: string) => { const i = s.indexOf("–"); return i >= 0 ? s.slice(i + 1).trim() : ""; };
function emailsFromDescription(desc?: string): string[] {
  const line = (desc ?? "").split("\n").find((l) => l.startsWith("ClientEmails:"));
  return line ? line.replace("ClientEmails:", "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean) : [];
}

export async function pollAndRelease(ownerEmail: string): Promise<string | null> {
  const calToken = await getAccessToken("calendar", ownerEmail);
  if (!calToken) return null;
  const now = Date.now();
  const events = await listEvents(calToken, new Date(now).toISOString(), new Date(now + 21 * 86400_000).toISOString());
  const holds = events.filter((e) => e.summary.startsWith(HOLD_PREFIX));
  if (!holds.length) return null;

  const byClient = new Map<string, typeof holds>();
  for (const h of holds) {
    const c = clientFromHold(h.summary);
    if (!byClient.has(c)) byClient.set(c, []);
    byClient.get(c)!.push(h);
  }

  const released: string[] = [];
  for (const [client, clientHolds] of byClient) {
    const emails = new Set(emailsFromDescription(clientHolds[0].description));
    const domains = new Set(Array.from(emails).map((e) => e.split("@")[1]).filter(Boolean));
    const booking = events.find((e) =>
      !e.summary.startsWith(HOLD_PREFIX) &&
      e.attendees.some((a) => emails.has(a.email.toLowerCase()) || domains.has(a.email.split("@")[1])) &&
      clientHolds.some((h) => e.startMs < h.endMs && h.startMs < e.endMs));
    if (!booking) continue;
    for (const h of clientHolds) { try { await deleteEvent(calToken, h.id); } catch { /* gone */ } }
    released.push(`*${client}* booked "${booking.summary}" — released ${clientHolds.length} hold${clientHolds.length === 1 ? "" : "s"}.`);
  }
  return released.length ? released.join("\n") : null;
}
