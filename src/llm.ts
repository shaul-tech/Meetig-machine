// One-shot LLM helper (Gemini). No tool loop — extraction and prose only.

import { GoogleGenerativeAI } from "@google/generative-ai";

let client: GoogleGenerativeAI | undefined;
function gemini(): GoogleGenerativeAI {
  if (!client) client = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!);
  return client;
}

const MODEL = process.env.GEMINI_MODEL ?? "gemini-2.5-flash";

export async function oneShot(system: string, message: string): Promise<string> {
  const model = gemini().getGenerativeModel({ model: MODEL, systemInstruction: system });
  const res = await model.generateContent(message);
  return res.response.text().trim();
}
