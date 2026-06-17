// Wires Slack + triggers to the pipeline. Multi-tenant: each meeting is routed to
// its owner (the internal attendee) and runs against THAT person's Google tokens.

import * as slack from "./slack";
import { fetchItem } from "./monday";
import { prepareFromText, revise, confirmAndSave, pollAndRelease } from "./pipeline";
import { getSession, setSession, deleteSession } from "./session";
import { listConnectedEmails } from "./store";

const INTERNAL_DOMAIN = (process.env.INTERNAL_DOMAIN ?? "@moveoboost.com").toLowerCase();
const APPROVE = /^(send|approve|go|ship it|שלח|אישור|אשר)\b/i;
const CANCEL = /^(cancel|stop|nevermind|never mind|ביטול|בטל)\b/i;

// ── Slack inbound ─────────────────────────────────────────────────────────────────
export async function handleSlackMessage(opts: { text: string; channel: string; threadTs: string; ownerEmail?: string }): Promise<void> {
  const { text, channel, threadTs, ownerEmail } = opts;
  const reply = (m: string) => slack.sendMessage(channel, m, threadTs).catch(() => {});

  const session = getSession(threadTs);
  if (session) {
    if (APPROVE.test(text.trim())) {
      const r = await confirmAndSave(session);
      await reply(r.message);
      if (r.ok) deleteSession(threadTs);
    } else if (CANCEL.test(text.trim())) {
      deleteSession(threadTs);
      await reply("Cancelled — nothing saved, no slots blocked.");
    } else {
      await reply(await revise(session, text));
    }
    return;
  }

  if (!ownerEmail) { await reply("I couldn't find your email on Slack, so I can't reach your calendar/Gmail."); return; }
  const connected = await listConnectedEmails();
  if (!connected.includes(ownerEmail.toLowerCase())) {
    await reply(`You haven't connected your Google account yet. Connect it here: ${process.env.PUBLIC_URL}/connect`);
    return;
  }

  let rawText = text;
  const itemId = text.match(/\b(\d{8,})\b/)?.[1];
  if (itemId) {
    const item = await fetchItem(itemId).catch(() => null);
    if (item) rawText = `${item.text}\n\n${text}`;
  }
  if (!itemId && text.trim().length < 30) {
    await reply("Send me a Monday item ID, or paste a meeting summary, and I'll draft the client follow-up + propose times.");
    return;
  }

  const result = await prepareFromText(rawText, ownerEmail);
  await reply(result.message);
  if (result.session) { result.session.threadTs = threadTs; result.session.channel = channel; setSession(result.session); }
}

// ── Notetaker webhook ───────────────────────────────────────────────────────────
export async function runNotetaker(payload: Record<string, unknown>): Promise<void> {
  const ev = (payload.event ?? payload) as Record<string, unknown>;
  const itemId = String(ev.itemId ?? ev.item_id ?? ev.pulseId ?? "");
  if (!itemId) { console.error("[notetaker] no itemId in payload"); return; }

  const item = await fetchItem(itemId).catch((e) => { console.error("[notetaker] fetch:", e.message); return null; });
  if (!item) return;

  // Owner = the internal attendee on the item, preferring one who has connected.
  const connected = (await listConnectedEmails()).map((e) => e.toLowerCase());
  const internal = item.attendeeEmails.filter((e) => e.endsWith(INTERNAL_DOMAIN));
  const ownerEmail = internal.find((e) => connected.includes(e)) ?? internal[0];
  if (!ownerEmail) { console.error("[notetaker] no internal attendee to route to"); return; }

  const slackUserId = await slack.getUserIdByEmail(ownerEmail);
  if (!slackUserId) { console.error(`[notetaker] no Slack user for ${ownerEmail}`); return; }

  if (!connected.includes(ownerEmail)) {
    await slack.sendMessage(slackUserId, `A meeting follow-up is ready to draft, but you haven't connected your Google account yet: ${process.env.PUBLIC_URL}/connect`);
    return;
  }

  const result = await prepareFromText(item.text, ownerEmail);
  const ts = await slack.postAndGetTs(slackUserId, result.message);
  if (result.session && ts) { result.session.threadTs = ts; result.session.channel = slackUserId; setSession(result.session); }
}

// ── Release poller (all connected users) ──────────────────────────────────────────
export async function runReleasePoll(): Promise<void> {
  for (const email of await listConnectedEmails()) {
    const summary = await pollAndRelease(email).catch(() => null);
    if (!summary) continue;
    const slackUserId = await slack.getUserIdByEmail(email);
    if (slackUserId) await slack.sendMessage(slackUserId, summary).catch(() => {});
  }
}
