// Per-user token store — the Meeting Machine's OWN auth state.
// No oauth-service, no agent. Each teammate's Google refresh token lives here,
// keyed by their email. Backed by Firestore (uses Cloud Run's default service account).

import { Firestore } from "@google-cloud/firestore";

const db = new Firestore();
const COLLECTION = process.env.FIRESTORE_COLLECTION ?? "meeting_machine_users";

export interface UserRecord {
  email: string;
  googleRefreshToken: string;
  connectedAt: string;
}

export async function saveUser(email: string, googleRefreshToken: string): Promise<void> {
  const key = email.toLowerCase();
  await db.collection(COLLECTION).doc(key).set(
    { email: key, googleRefreshToken, connectedAt: new Date().toISOString() },
    { merge: true },
  );
}

export async function getRefreshToken(email: string): Promise<string | null> {
  const snap = await db.collection(COLLECTION).doc(email.toLowerCase()).get();
  return snap.exists ? (snap.data() as UserRecord).googleRefreshToken ?? null : null;
}

export async function listConnectedEmails(): Promise<string[]> {
  const snap = await db.collection(COLLECTION).get();
  return snap.docs.map((d) => (d.data() as UserRecord).email).filter(Boolean);
}
