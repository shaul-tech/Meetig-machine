import express from "express";
import crypto from "crypto";
import { consentUrl, exchangeCode } from "./google";
import { saveUser } from "./store";
import { handleSlackMessage, runNotetaker, runReleasePoll } from "./handlers";

const app = express();
app.use(express.json({ limit: "10mb", verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
// Tolerate non-JSON bodies on the notetaker webhook (raw transcripts break strict JSON).
app.use((err: any, req: any, _res: any, next: any) => {
  if (err?.type === "entity.parse.failed" && typeof req.path === "string" && req.path.startsWith("/api/notetaker")) {
    req.body = {}; req.rawText = req.rawBody?.toString() ?? ""; return next();
  }
  next(err);
});

app.get("/health", (_req, res) => { res.json({ ok: true }); });

// ── Onboarding (per user) ──────────────────────────────────────────────────────
app.get("/connect", (_req, res) => { res.redirect(consentUrl()); });

app.get("/oauth/callback", async (req, res) => {
  const code = req.query.code as string | undefined;
  if (!code) { res.status(400).send("Missing code"); return; }
  try {
    const { email, refreshToken } = await exchangeCode(code);
    await saveUser(email, refreshToken);
    res.send(`<h2>✅ Connected: ${email}</h2><p>You're all set. The Meeting Machine will DM you on Slack after meetings.</p>`);
  } catch (err) {
    res.status(500).send(`Connection failed: ${(err as Error).message}`);
  }
});

// ── Notetaker webhook ───────────────────────────────────────────────────────────
app.post("/api/notetaker", async (req, res) => {
  let body = (req.body && typeof req.body === "object") ? req.body as Record<string, unknown> : {};
  const rawText = (req as any).rawText as string | undefined;
  if (rawText && !Object.keys(body).length) { try { body = JSON.parse(rawText); } catch { body = { text: rawText }; } }
  if (body.challenge) { res.json({ challenge: body.challenge }); return; }
  res.json({ ok: true });
  runNotetaker(body).catch((e) => console.error("[notetaker]", (e as Error).message));
});

// ── Slack events ────────────────────────────────────────────────────────────────
app.post("/slack/events", async (req, res) => {
  const payload = req.body as { type: string; challenge?: string; event?: any };
  if (payload.type === "url_verification") { res.json({ challenge: payload.challenge }); return; }

  const secret = process.env.SLACK_SIGNING_SECRET ?? "";
  if (secret) {
    const sig = req.headers["x-slack-signature"] as string ?? "";
    const ts = req.headers["x-slack-request-timestamp"] as string ?? "0";
    const raw = (req as any).rawBody?.toString() ?? "";
    if (Math.abs(Date.now() / 1000 - parseInt(ts)) > 300) { res.status(401).end(); return; }
    const hmac = "v0=" + crypto.createHmac("sha256", secret).update(`v0:${ts}:${raw}`).digest("hex");
    try { if (!crypto.timingSafeEqual(Buffer.from(hmac), Buffer.from(sig))) { res.status(401).end(); return; } }
    catch { res.status(401).end(); return; }
  }

  res.json({ ok: true });
  const ev = payload.event;
  if (!ev || ev.bot_id) return;
  const isDM = ev.type === "message" && ev.channel_type === "im";
  const isMention = ev.type === "app_mention";
  if (!isDM && !isMention) return;

  const text = isMention ? String(ev.text).replace(/<@[A-Z0-9]+>/g, "").trim() : String(ev.text).trim();
  const threadTs = ev.thread_ts ?? ev.ts;
  const { getUserEmail } = await import("./slack");
  const ownerEmail = ev.user ? await getUserEmail(ev.user).catch(() => undefined) : undefined;
  handleSlackMessage({ text, channel: ev.channel, threadTs, ownerEmail })
    .catch((e) => console.error("[slack]", (e as Error).message));
});

// ── Release poll (external trigger; also runs in-process) ─────────────────────────
app.post("/api/release", async (req, res) => {
  if (req.headers["x-secret"] !== process.env.RELEASE_SECRET) { res.status(401).end(); return; }
  res.json({ ok: true });
  runReleasePoll().catch((e) => console.error("[release]", (e as Error).message));
});

const PORT = Number(process.env.PORT ?? 8080);
app.listen(PORT, () => {
  console.log(`Meeting Machine on :${PORT}`);
  setInterval(() => { runReleasePoll().catch(() => {}); }, 2 * 60 * 60 * 1000); // every 2h
});
