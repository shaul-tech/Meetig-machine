// Minimal Slack client (single workspace, token from env).

const API = "https://slack.com/api";
const token = () => process.env.SLACK_BOT_TOKEN ?? "";

async function call(endpoint: string, body?: Record<string, unknown>): Promise<any> {
  const res = body
    ? await fetch(`${API}/${endpoint}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    : await fetch(`${API}/${endpoint}`, { headers: { Authorization: `Bearer ${token()}` } });
  return res.json();
}

export async function sendMessage(channel: string, text: string, threadTs?: string): Promise<void> {
  await call("chat.postMessage", { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) });
}

export async function postAndGetTs(channel: string, text: string, threadTs?: string): Promise<string | undefined> {
  const data = await call("chat.postMessage", { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) });
  return data.ok ? data.ts : undefined;
}

export async function getUserEmail(slackUserId: string): Promise<string | undefined> {
  const data = await call(`users.info?user=${slackUserId}`);
  return data.ok ? data.user?.profile?.email : undefined;
}

export async function getUserIdByEmail(email: string): Promise<string | undefined> {
  const data = await call(`users.lookupByEmail?email=${encodeURIComponent(email)}`);
  return data.ok ? data.user?.id : undefined;
}
