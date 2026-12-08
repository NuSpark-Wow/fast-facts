// Fast Facts — Learn...Wow!
// Vercel serverless function: POST /api/fast-facts  { category, subject, surprise, avoid }
// Needs ANTHROPIC_API_KEY in Vercel. Optional: KV_REST_API_URL + KV_REST_API_TOKEN (Upstash) for a daily per-visitor limit.

const MODEL = process.env.FF_MODEL || "claude-sonnet-5-5";
const DAILY_LIMIT = parseInt(process.env.FF_DAILY_LIMIT || "60", 10);

const ALLOWED = ["nusparklearnwow.com", "nusparkpublishing.com", "nusparkmarketing.com", "vercel.app", "localhost"];

function originOk(req) {
  const o = req.headers.origin || req.headers.referer || "";
  if (!o) return true;
  try {
    const host = new URL(o).hostname;
    return ALLOWED.some(d => host === d || host.endsWith("." + d));
  } catch (e) { return false; }
}

async function underLimit(req) {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return true;
  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const key = `ff:${ip}:${day}`;
  try {
    const r = await fetch(`${url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify([["INCR", key], ["EXPIRE", key, 86400]])
    });
    const data = await r.json();
    const count = data && data[0] && data[0].result;
    return !count || count <= DAILY_LIMIT;
  } catch (e) { return true; }
}


function parseJSON(text) {
  text = (text || "").replace(/```json|```/gi, "").trim();
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e < 0) throw new Error("no json");
  let body = text.slice(s, e + 1).replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(body);
}

// Asks Claude, and tries a second time if the first answer can't be read
async function askClaude(system, content, maxTokens, temperature) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const body = {
        model: MODEL,
        max_tokens: maxTokens,
        system: system + (attempt ? "\n\nIMPORTANT: Reply with valid JSON only. No text before or after it." : ""),
        messages: [{ role: "user", content }]
      };
      if (temperature !== undefined) body.temperature = temperature;
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": process.env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: JSON.stringify(body)
      });
      const data = await r.json();
      if (!r.ok) { lastErr = new Error("api " + r.status + " " + JSON.stringify(data).slice(0, 300)); continue; }
      const text = (data.content || []).map(b => b.text || "").join("");
      return parseJSON(text);
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

const SYSTEM = `You are the Learn...Wow! Fast Facts finder for an adult learning site that also welcomes families.
Give exactly 3 short, surprising, TRUE facts. Reply with ONLY a JSON object, no other text:

{
  "valid": true,
  "message": "",
  "title": "a short fun heading, e.g. 'Ben Franklin, Unplugged'",
  "topic": "Category · Subject (whatever was used, or the surprise topic you picked)",
  "facts": ["fact 1", "fact 2", "fact 3"]
}

Rules:
- Each fact is 1-2 sentences, plain English, with 1-2 keywords wrapped in **double asterisks**.
- Facts must be real and well established. Never invent numbers, dates or quotes. Skip anything commonly believed but false.
- If both category and subject are given, the facts are about the subject, seen through that category.
- If only one is given, use it. If neither (surprise), pick a random interesting topic — vary widely (science, history, nature, the human body, space, food, inventions, geography, language, sports history) — and set topic to what you chose.
- Keep facts national or worldwide, not local-only trivia.
- Do not repeat any fact listed under "Already shown".
- No dosing, medical advice, or how-to for anything dangerous. Keep it family-friendly.
- If the input is offensive, unsafe, or makes no sense, set valid to false with a friendly message suggesting something else to try.`;

const TOPICS = ["space","the ocean","ancient Egypt","the human body","inventions","animals","food history","weather","the Olympics","language","dinosaurs","US presidents","insects","volcanoes","music history","the Moon","trains","birds","money","castles","plants","ancient Rome","the brain","sharks"];

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!originOk(req)) return res.status(403).json({ error: "Not allowed" });

  const clean = (v, n) => ((v || "") + "").replace(/[^\p{L}\p{N}\s'\-&.,]/gu, "").replace(/\s+/g, " ").slice(0, n).trim();
  const b = req.body || {};
  const category = clean(b.category, 40);
  const subject = clean(b.subject, 60);
  const avoid = Array.isArray(b.avoid) ? b.avoid.slice(-12).map(a => clean(a, 100)) : [];

  if (!(await underLimit(req))) {
    return res.status(429).json({ error: "That's a lot of facts for one day! Come back tomorrow for more." });
  }

  let ask;
  if (!category && !subject) ask = `Surprise me. A starting idea you may use or ignore: ${TOPICS[Math.floor(Math.random() * TOPICS.length)]}.`;
  else ask = `Category: ${category || "(none)"}\nSubject: ${subject || "(none)"}`;
  if (avoid.length) ask += `\n\nAlready shown (do not repeat):\n- ${avoid.join("\n- ")}`;

  try {
    const result = await askClaude(SYSTEM, ask, 900, 1);
    return res.status(200).json(result);
  } catch (err) {
    console.error("Fast Facts error", err);
    return res.status(500).json({ error: "Our fact finder hit a snag. Please try again." });
  }
}
