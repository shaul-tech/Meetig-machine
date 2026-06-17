// Short-lived in-memory state for the Slack draft/edit loop, keyed by thread.

import type { Slot } from "./slots";

export interface ExtractedMeeting {
  clientName: string;
  clientEmails: string[];
  ccEmails: string[];
  topic: string;
  proposedDate: string | null;
  summaryPoints: string[];
  nextSteps: string[];
  language: string;
  missing: string[];
}

export interface MeetingSession {
  threadTs: string;
  channel: string;
  ownerEmail: string;
  meeting: ExtractedMeeting;
  slots: Slot[];
  subject: string;
  body: string;
  status: "draft" | "sent";
  holdEventIds: string[];
}

const sessions = new Map<string, MeetingSession>();
export const getSession = (threadTs: string) => sessions.get(threadTs);
export const setSession = (s: MeetingSession) => { sessions.set(s.threadTs, s); };
export const deleteSession = (threadTs: string) => { sessions.delete(threadTs); };
