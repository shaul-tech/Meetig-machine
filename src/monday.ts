// Monday read-only client. Uses ONE org service token (MONDAY_API_TOKEN) to fetch
// the notetaker item — Monday data isn't per-user-private, so no per-user auth here.

const API = "https://api.monday.com/v2";
const VERSION = "2026-04";

async function gql(query: string, variables?: Record<string, unknown>): Promise<any> {
  const res = await fetch(API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: process.env.MONDAY_API_TOKEN ?? "",
      "API-Version": VERSION,
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json() as { data?: any; errors?: any[] };
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join("; "));
  return body.data;
}

export interface NotetakerItem {
  name: string;
  text: string;          // flattened columns + updates for the LLM
  attendeeEmails: string[];
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

export async function fetchItem(itemId: string): Promise<NotetakerItem | null> {
  const data = await gql(`
    query($itemId: ID!) {
      items(ids: [$itemId]) {
        name
        board { columns { id title } }
        column_values { id text }
        updates(limit: 10) { text_body created_at creator { name } }
      }
    }`, { itemId });
  const item = data.items?.[0];
  if (!item) return null;

  const titles: Record<string, string> = {};
  for (const c of (item.board?.columns ?? [])) titles[c.id] = c.title;

  const cols = (item.column_values as { id: string; text: string }[])
    .filter((c) => c.text?.trim())
    .map((c) => `${titles[c.id] ?? c.id}: ${c.text.trim()}`);
  const ups = (item.updates as { text_body: string; creator?: { name?: string } }[])
    .filter((u) => u.text_body?.trim())
    .map((u) => `[${u.creator?.name ?? "Unknown"}] ${u.text_body.trim()}`);

  const text = [`Item: ${item.name}`, ...cols, ups.length ? `Updates:\n${ups.join("\n")}` : ""].filter(Boolean).join("\n");
  const attendeeEmails = Array.from(new Set((text.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase())));
  return { name: item.name, text, attendeeEmails };
}
