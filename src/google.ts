// The Meeting Machine's OWN Google OAuth — independent of any agent/oauth-service.
// One Google grant per user covers both Calendar and Gmail (combined scopes), so
// getAccessToken(service, email) returns the same token regardless of `service`.

import { getRefreshToken } from "./store";

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? "";
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET ?? "";
// Public base URL of this service, e.g. https://meeting-machine-xxxx.run.app
const BASE_URL = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
const REDIRECT_URI = `${BASE_URL}/oauth/callback`;

const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/gmail.compose",
];

export function consentUrl(state = ""): string {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent", // force a refresh token every time
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

interface TokenResponse { access_token: string; refresh_token?: string; id_token?: string }

// Exchange the OAuth code for tokens and resolve the connecting user's email.
export async function exchangeCode(code: string): Promise<{ email: string; refreshToken: string }> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
      redirect_uri: REDIRECT_URI, grant_type: "authorization_code",
    }),
  });
  if (!res.ok) throw new Error(`Token exchange ${res.status}: ${await res.text()}`);
  const tok = await res.json() as TokenResponse;
  if (!tok.refresh_token) throw new Error("No refresh token returned (already granted without prompt=consent?)");

  const info = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  });
  if (!info.ok) throw new Error(`userinfo ${info.status}: ${await info.text()}`);
  const { email } = await info.json() as { email: string };
  return { email, refreshToken: tok.refresh_token };
}

// access-token cache (refresh tokens are long-lived; access tokens last ~1h)
const cache = new Map<string, { token: string; exp: number }>();

export async function getAccessToken(_service: "calendar" | "gmail", email: string): Promise<string | null> {
  const key = email.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() < hit.exp) return hit.token;

  const refresh = await getRefreshToken(key);
  if (!refresh) return null;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
      refresh_token: refresh, grant_type: "refresh_token",
    }),
  });
  if (!res.ok) return null;
  const tok = await res.json() as TokenResponse;
  cache.set(key, { token: tok.access_token, exp: Date.now() + 50 * 60 * 1000 });
  return tok.access_token;
}
