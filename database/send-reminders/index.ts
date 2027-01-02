// Sends the 6 a.m. and 8 p.m. reminders, and news about replies, comments and pinned posts on the Wall. A Supabase Edge Function, woken by the database
// (see "Reminders" in database/setup.sql). It holds no keys: they live in the database.
import { encrypt, makeKeys, signature } from "./push.js";

const SITE = "https://rafaldyrda.github.io";   // tells Apple and Google who is sending
const env = (k: string) => Deno.env.get(k) ?? "";

type Item = { endpoint: string; p256dh: string; auth: string; lang: string; kind: string; day: number; length: number; left: number;
  name: string; reply: boolean; count: number; item: string; comment: string; text: string };      // the second line is only for the Wall

function text(i: Item) {
  const pl = i.lang === "pl";
  if (i.kind === "wall") return i.count > 1
    ? [pl ? `Nowe komentarze dla Ciebie: ${i.count}` : `${i.count} new comments for you`, `${i.name}: ${i.text}`]
    : [i.reply ? (pl ? `${i.name} odpowiada na Twój komentarz` : `${i.name} replied to you`)
      : (pl ? `${i.name} komentuje Twój wpis` : `${i.name} commented on your post`), i.text];
  if (i.kind === "pin") return [pl ? `${i.name} przypina wiadomość` : `${i.name} pinned a message`, i.text];
  if (i.kind === "welcome") return pl
    ? ["Powiadomienia są włączone", "Tak będą wyglądać."]
    : ["Notifications are on", "This is what they'll look like."];
  if (i.kind === "morning") return pl
    ? [`Dzień ${i.day} z ${i.length}: czas na 100 pompek`, "Zacznij od 10 jeszcze przed prysznicem."]
    : [`Day ${i.day} of ${i.length}: time for your 100`, "Start with 10 before your shower."];
  return pl
    ? [`Do setki brakuje Ci: ${i.left}`, "Masz czas do północy."]
    : [`${i.left} push-up${i.left === 1 ? "" : "s"} to go today`, "You have until midnight."];
}

async function db(fn: string, args: unknown) {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/${fn}`, {
    method: "POST", headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}` }, body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${fn}: ${r.status}`);
  return await r.json();
}

Deno.serve(async (req: Request) => {
  const p_secret = req.headers.get("x-reminder-secret") ?? "";
  if (!p_secret) return new Response("Not allowed", { status: 401 });
  try {
    let job = await db("reminders_take", { p_secret });
    if (job.error) return new Response("Not allowed", { status: 401 });
    if (job.needs_keys) {
      const k = await makeKeys();
      await db("reminders_keys", { p_secret, p_public: k.publicKey, p_private: k.privateKey });
      job = await db("reminders_take", { p_secret });
    }
    const gone: string[] = [], retry: { endpoint: string; kind: string }[] = [], failed: number[] = [];
    let sent = 0;
    await Promise.all(job.items.map(async (i: Item) => {
      try {
        const [title, body] = text(i);
        const r = await fetch(i.endpoint, {
          method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
          headers: {
            Authorization: await signature(i.endpoint, SITE, job.public_key, job.private_key),
            "Content-Type": "application/octet-stream", "Content-Encoding": "aes128gcm", Urgency: "high",
            TTL: String((i.kind === "morning" ? 12 : i.item ? 4 : 2) * 3600),
          },
          body: await encrypt(JSON.stringify(i.item ? { title, body, tag: i.kind === "pin" ? "pin" : i.comment, item: i.item, comment: i.comment }
            : { title, body, tag: i.kind === "welcome" ? "welcome" : "today" }), i.p256dh, i.auth),
        });
        await r.body?.cancel();
        if (r.ok) sent++;
        else if (r.status === 404 || r.status === 410) gone.push(i.endpoint);
        else { failed.push(r.status); if (r.status === 429 || r.status >= 500) retry.push({ endpoint: i.endpoint, kind: i.kind }); }
      } catch { failed.push(0); retry.push({ endpoint: i.endpoint, kind: i.kind }); }
    }));
    if (gone.length || retry.length) await db("reminders_report", { p_secret, p_gone: gone, p_retry: retry });
    return Response.json({ sent, gone: gone.length, failed });
  } catch (e) {
    console.error(String(e));
    return new Response("Failed", { status: 500 });
  }
});
