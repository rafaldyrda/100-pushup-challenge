"use strict";
const cfg = window.APP_CONFIG || {};
const KEY = "pushups.token";
const $ = (s, r = document) => r.querySelector(s);
const app = $("#app"), sheet = $("#sheet");
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const num = n => Number(n).toLocaleString(lang);
const CURRENCIES = ["PLN", "EUR", "USD", "GBP", "CHF", "CZK", "SEK", "NOK", "DKK", "CAD", "AUD"];     // the database has the same list
const money = (n, currency = board.challenge.currency) => currency === "PLN" ? num(n) + " zł" : Number(n).toLocaleString(lang, { style: "currency", currency, maximumFractionDigits: 0 });
const sum = sets => sets.reduce((n, s) => n + s.reps, 0);
const cls = reps => ({ 10: "s10", 20: "s20", 25: "s25" })[reps] || "sx";
const check = () => `<svg viewBox="0 0 20 20" aria-label="${t("100 done")}" role="img"><path d="M3 11l5 5L17 5" fill="none" stroke="currentColor" stroke-width="3.6"/></svg>`;

// The phone remembers a sign-in token, never the password.
let memory = null;
const store = {
  get() { try { return localStorage.getItem(KEY); } catch { return memory; } },
  set(v) { memory = v; try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch {} }
};

let board = null, midnight = 0, busy = false, shown = 0, lastSync = 0, version = 0, toastTimer;

function toast(text) {
  $("#toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").textContent = "", 4000);
}

// ---------- Talking to the database ----------
async function call(fn, args) {
  const headers = { "Content-Type": "application/json", apikey: cfg.supabaseKey };
  if (cfg.supabaseKey.startsWith("eyJ")) headers.Authorization = "Bearer " + cfg.supabaseKey;
  let res, data;
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);   // AbortSignal.timeout needs iOS 16
  try {
    res = await fetch(cfg.supabaseUrl.trim().replace(/\/+$/, "") + "/rest/v1/rpc/" + fn, {
      method: "POST", headers, body: JSON.stringify(args), cache: "no-store", signal: stop.signal
    });
    data = await res.json();
  } catch { throw { code: args.p_token && args.p_token !== store.get() ? "stale" : "network", message: t("Can't reach the scoreboard. Check your connection and try again.") }; }
  finally { clearTimeout(timer); }
  if (args.p_token && args.p_token !== store.get()) throw { code: "stale" };    // someone signed out or in meanwhile, so this answer isn't for them
  if (!res.ok) throw { code: "server", message: t("The scoreboard isn't responding properly. Tell your organizer.") };
  if (data.error) throw { code: data.error, message: t(data.message), suggestions: data.suggestions, strikes: data.strikes, seconds: data.seconds };
  return data;
}

function accept(b) {
  if ("wall_new" in b) { if (tab !== "wall" || document.hidden) wall.unread = b.wall_new; delete b.wall_new; drawUnread(); }
  if (!("pin" in b)) { b.pin = board?.pin ?? null; if (!board) setTimeout(() => refresh(true), 1500); }      // only get_board knows what's pinned
  board = b; version++; lastSync = Date.now();
  if (pending && b.players.find(p => p.id === b.me).sets.some(s => s.id === pending.id)) pending = null;   // it did arrive
  midnight = Date.now() + b.seconds_left * 1000;
  loadFaces();
}

function handle(err) {
  if (err.code === "stale") return;
  if (err.code === "session") { store.set(null); board = null; dropFaces(); version++; locked = false; tab = "today"; closeMenu(); wall = newWall(); if (sheet.open) sheet.close(); history.replaceState(null, "", "#signin"); gate("in", err.message); }
  else toast(err.message || t("Something went wrong. Try again."));
}

const plain = b => JSON.stringify({ ...b, seconds_left: 0 });
async function refresh(quiet) {
  if (!store.get() || busy) return;
  const v = version;
  try {
    const b = await call("get_board", { p_token: store.get() });
    if (v !== version) return;               // something newer arrived meanwhile
    const same = board && $("#rules", app) && plain({ ...b, wall_new: undefined }) === plain(board);     // redrawing would close menus and lose the place
    accept(b); if (!same) home();
    if (wall.opening && board) openPost(wall.opening.item, wall.opening.comment);
    if (!reminders || photosFor !== b.me) welcome();
  } catch (e) {
    if (v !== version) return;
    if (e.code === "session") handle(e);
    else if (!board) retry(e.message);
    else if (!quiet) toast(e.message);
  }
}

function retry(message) {
  app.innerHTML = `<div class="gate"><h2>${t("Can't load the scoreboard")}</h2><p style="margin:12px 0 20px">${esc(message)}</p><button class="solid">${t("Try again")}</button></div>`;
  $("button", app).onclick = () => refresh();
}

// ---------- Profile photos ----------
// Everyone in the challenge sees these. Until a photo has loaded, or if there is none, the initial shows.
// They are kept on this phone, so opening the app doesn't download them again. Signing out erases them.
const FACES = "faces", faceKey = (id, version) => new URL(`face/${id}/${encodeURIComponent(version)}`, location.href.split(/[?#]/)[0]).href;
const savedFaces = async () => { try { return await caches.open(FACES); } catch { return null; } };     // null where the browser has no storage
let faces = {}, facesTidy = false, facesBusy = false, facesAgain = false, faceDraft = null;    // faceDraft: picked on the sign-up form, sent after joining
const face = (p, size) => { const f = p.face && faces[p.id]; return `<span class="face" ${size ? `style="--d:${size}px"` : ""} data-initial="${esc([...p.name][0].toUpperCase())}" aria-hidden="true">${f ? `<img src="${f.url}" alt="">` : ""}</span>`; };
const who = (p, size, extra = "") => `<span class="who">${face(p, size)}<span class="name">${esc(p.name)}${extra}</span></span>`;
// Left the challenge or blocked for cheating: shown last, out of the ranking and unable to win the pot.
const out = p => p.left || p.cheater;
const tag = p => p.cheater ? ` <small class="left cheater">${t("Cheater")}</small>` : p.left ? ` <small class="left">${t("Left")}</small>` : "";
const dropFaces = () => { Object.values(faces).forEach(f => URL.revokeObjectURL(f.url)); faces = {}; facesTidy = false; faceDraft = null; try { caches.delete(FACES).catch(() => {}); } catch {} };

async function loadFaces() {
  const token = store.get(), wanted = board.players.filter(p => p.face);
  let need = wanted.filter(p => faces[p.id]?.version !== p.face);
  if (!need.length && facesTidy || !token) return;
  if (facesBusy) { facesAgain = true; return; }     // a photo arrived while the others were loading
  facesBusy = true;
  const show = (id, version, blob) => { if (faces[id]) URL.revokeObjectURL(faces[id].url); faces[id] = { version, url: URL.createObjectURL(blob) }; };
  try {
    const box = await savedFaces(), kept = await Promise.all(need.map(p => box?.match(faceKey(p.id, p.face)).then(r => r?.blob()).catch(() => null)));
    if (token !== store.get()) return;
    kept.forEach((blob, i) => { if (blob) show(need[i].id, need[i].face, blob); });
    const found = kept.some(Boolean);
    need = need.filter((p, i) => !kept[i]);
    if (found && board && !busy) home();
    const r = need.length ? await call("get_faces", { p_token: token, p_players: need.map(p => p.id) }) : { faces: [] };
    if (token !== store.get()) return;
    for (const f of r.faces) {
      const blob = new Blob([Uint8Array.from(atob(f.image), c => c.charCodeAt(0))], { type: "image/jpeg" });
      show(f.id, f.version, blob);
      await box?.put(faceKey(f.id, f.version), new Response(blob)).catch(() => {});
    }
    // Forget photos that were changed or removed.
    const current = new Set(Object.entries(faces).filter(([id]) => wanted.some(p => p.id === id)).map(([id, f]) => faceKey(id, f.version)));
    for (const q of await box?.keys() || []) if (!current.has(q.url)) await box.delete(q);
    facesTidy = true;
    if (r.faces.length && board && !busy) home();
  } catch {} finally {
    facesBusy = false;      // tried again with the next refresh
    if (token !== store.get()) { facesAgain = true; try { await caches.delete(FACES); } catch {} }      // signed out meanwhile
    if (facesAgain) { facesAgain = false; if (board) loadFaces(); }
  }
}

// Lets the player move and zoom, then gives back a small square JPEG (or null if they close the panel).
async function cropFace(file) {
  let src;
  try {
    const img = await readImage(file), k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    src = document.createElement("canvas"); src.width = Math.max(1, Math.round(img.naturalWidth * k)); src.height = Math.max(1, Math.round(img.naturalHeight * k));
    src.getContext("2d").drawImage(img, 0, 0, src.width, src.height);
  } catch { throw { message: t("That photo couldn't be saved. Try another one.") }; }
  return new Promise(done => {
    const S = 320, least = S / Math.min(src.width, src.height);
    let zoom = 1, x = src.width / 2, y = src.height / 2, from = null, result = null;
    open(t("Center your face"), `<canvas class="crop" width="${S}" height="${S}" tabindex="0" role="img" aria-label="${t("Your photo")}"></canvas>
      <label>${t("Zoom")}<input type="range" id="zoom" min="1" max="5" step="0.02" value="1"></label>
      <p class="quiet">${t("Drag the photo to move it.")}</p>
      <div class="ask"><button class="solid" id="use">${t("Use this photo")}</button></div>`);
    const cv = $(".crop", sheet), g = cv.getContext("2d");
    const draw = () => {
      const half = S / (least * zoom) / 2;
      x = Math.min(Math.max(x, half), src.width - half); y = Math.min(Math.max(y, half), src.height - half);
      g.fillStyle = "#fff"; g.fillRect(0, 0, S, S); g.drawImage(src, x - half, y - half, half * 2, half * 2, 0, 0, S, S);
    };
    const move = (dx, dy) => { const k = least * zoom * cv.clientWidth / S; x -= dx / k; y -= dy / k; draw(); };
    cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); from = [e.clientX, e.clientY]; };
    cv.onpointermove = e => { if (from) { move(e.clientX - from[0], e.clientY - from[1]); from = [e.clientX, e.clientY]; } };
    cv.onpointerup = cv.onpointercancel = () => from = null;
    cv.onkeydown = e => { const d = { ArrowLeft: [12, 0], ArrowRight: [-12, 0], ArrowUp: [0, 12], ArrowDown: [0, -12] }[e.key]; if (d) { e.preventDefault(); move(...d); } };
    $("#zoom").oninput = e => { zoom = +e.target.value; draw(); };
    $("#use").onclick = async () => { try { result = await toJpeg(cv); } catch {} sheet.close(); };
    sheet.addEventListener("close", () => done(result), { once: true });
    draw();
  });
}

async function saveFace(blob) {
  const bytes = blob && new Uint8Array(await blob.arrayBuffer());
  accept(await call("set_face", { p_token: store.get(), p_image: bytes && btoa(bytes.reduce((s, b) => s + String.fromCharCode(b), "")) }));
  home();
}

function openMyPhoto(problem = "") {
  const me = board.players.find(p => p.id === board.me);
  open(t("Your photo"), `<button class="link" id="back">${t("Back")}</button>
    <div class="my-face">${face(me, 150)}</div>
    <p class="quiet">${t("Everyone in your challenge can see it, next to your name.")}</p>
    <p class="error" role="alert">${esc(problem)}</p>
    <div class="ask"><label class="solid pick">${t(me.face ? "Change photo" : "Add a photo")}<input type="file" accept="image/*" id="facefile"></label></div>
    ${me.face ? `<button class="link danger" id="noface">${t("Remove photo")}</button>` : ""}`);
  $("#back").onclick = openMenu;
  const save = async (blob, text) => {
    try { await saveFace(blob); if (sheet.open) sheet.close(); toast(t(text)); }
    catch (e) { e.code === "session" ? handle(e) : openMyPhoto(e.message || t("Something went wrong. Try again.")); }
  };
  $("#facefile").onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try { const blob = await cropFace(file); if (blob && board) await save(blob, "Photo saved"); }
    catch (err) { openMyPhoto(err.message); }
  };
  if ($("#noface")) $("#noface").onclick = () => confirm(t("Remove your photo?")) && save(null, "Photo removed");
}

// ---------- Language ----------
// Flags are drawn, because Windows doesn't show flag emoji.
const FLAGS = {
  en: `<svg class="flag" viewBox="0 0 24 16" aria-hidden="true"><path fill="#fff" d="M0 0h24v16H0z"/><path stroke="#c8203a" stroke-width="1.6" d="M0 .8h24M0 4h24M0 7.200h24M0 10.400h24M0 13.600h24"/><path fill="#2a3f7a" d="M0 0h11v8H0z"/><path stroke="#fff" stroke-width="1" stroke-dasharray="1 1.600" d="M1.300 1.700h9M1.300 4h9M1.300 6.300h9"/></svg>`,
  pl: `<svg class="flag" viewBox="0 0 24 16" aria-hidden="true"><path fill="#fff" d="M0 0h24v8H0z"/><path fill="#dc143c" d="M0 8h24v8H0z"/></svg>`
};
const LANGS = [["en", "English"], ["pl", "Polski"]];
const langSwitch = short => `<details class="langs"><summary aria-label="${t("Language")}: ${LANGS.find(x => x[0] === lang)[1]}">${FLAGS[lang]}<span>${short ? lang.toUpperCase() : LANGS.find(x => x[0] === lang)[1]}</span></summary>
  <div>${LANGS.map(([code, name]) => `<button type="button" lang="${code}" data-lang="${code}" aria-pressed="${lang === code}">${FLAGS[code]}<span>${name}</span></button>`).join("")}</div></details>`;
function wireLang(root, redraw) {
  root.querySelectorAll("[data-lang]").forEach(b => b.onclick = () => { setLang(b.dataset.lang); redraw(); if (news.innerHTML) news.innerHTML = newsText(); if (board) loadReminders(); });
}
const closeLangs = keep => document.querySelectorAll(".langs[open]").forEach(d => { if (d !== keep) d.open = false; });
document.addEventListener("click", e => closeLangs(e.target.closest?.(".langs")));
document.addEventListener("keydown", e => { if (e.key === "Escape") closeLangs(); });

// ---------- Landing page, sign in, join, start ----------
let invite = "";      // code from an invite link
const monthName = (d, zone = "UTC") => { const m = new Date(d + "T00:00Z").toLocaleDateString(lang, { month: "long", timeZone: zone }); return m[0].toUpperCase() + m.slice(1); };
const brand = () => {
  const lines = lang === "pl" ? ["Wyzwanie:", "*100 pompek", "dziennie"] : ["*100 Pushups", "a Day", "Challenge"];   // * = lime slab
  return `<h1 class="brand">${lines.map(x => x[0] === "*" ? `<span class="slab">${x.slice(1)}</span>` : `<span>${x}</span>`).join(" ")}</h1>`;
};

function route() {
  const m = location.hash.match(/^#invite=([a-z0-9]{8})$/i);
  if (m) { invite = m[1].toUpperCase(); history.replaceState(null, "", location.pathname + location.search); }
  const seen = location.hash.match(/^#wall=([pd]:[0-9a-f-]{36}(?::[0-9-]{10})?)&([0-9a-f-]{36})$/);      // from a notification
  if (seen) { history.replaceState(null, "", location.pathname + location.search); if (store.get()) { openPost(seen[1], seen[2]); if (board) return; } }
  if (store.get()) {
    if (invite) { toast(t("You're already in a challenge on this phone. Sign out to join another.")); invite = ""; }
    return board ? home() : refresh();
  }
  const page = { "#join": "join", "#start": "start", "#signin": "in" }[location.hash];
  page ? gate(page) : landing();
  scrollTo(0, 0);
}
addEventListener("hashchange", route);

const TEAM_MAX = 50;     // the database has the same limit, in private.add_player
const RULES = [
  ["100 a day", "Do them in one go or in small sets. Log each set with one tap."],
  ["Midnight is the deadline", "Your day runs midnight to midnight, in your own time zone."],
  ["3 rest days a month", "In real muscle pain? Tap Rest day. It counts as a completed day, just like doing 100, and shows in its own color."],
  ["Missed a day? Keep going", "The day shows as missed and your streak restarts, but you stay in."],
  ["Extras stay private", "100 is all you need. Nobody sees how many more you did. They only break a tie at the end."],
  ["Most days wins", "Whoever has the most completed days that month wins the challenge. Rest days count."],
  ["Up to {max} people per team", "Got more friends than that? Start a second team."]
];
const TIMES_RULE = ["Set times are visible", "Your team can see when you logged each set. One set can be up to 100, and once your 100 is done you can add up to 100 extras every 10 minutes."];
const CHEAT_RULE = ["No cheating", "Log a set faster than anyone could do it and you get a warning. Three times in a month and you're blocked, with “Cheater” next to your name. Did a few sets earlier? Add them up and log them as one."];
const LEAVE_RULE = ["Leaving is final", "You can leave at any time, but you can't come back to the same team. Your name stays in the standings, marked as left."];
const POT_RULE = ["The {money} pot is a one-time offer", "It's optional, and you're asked once, right after you sign up. Join then or not at all, and joining is final. The best player in the pot takes it all. If it's still a tie after extras, they split it."];
// What the database does: private.board ranks the pot by completed days, then by extras once the challenge is final.
const POT_RULES = [
  ["Only players in the pot can win it", "If someone outside the pot has the best month, the money still goes to the best player in it."],
  ["Most completed days wins it", "A day counts if you do 100 push-ups before your midnight, or take one of your {n} rest days."],
  ["Tied on days? Extras decide", "The most push-ups above 100 a day, added up over the whole month, wins. Your extras stay private."],
  ["Still tied? You split it", "The tied players share the pot equally. If nobody completes a single day, everyone in the pot gets their own money back."],
  ["If you leave, your money stays", "Leave the challenge and your {money} stays in the pot, but you can't win it."],
  ["Cheaters can't win", "If you're blocked for cheating, your {money} stays in the pot, but you can't win it."],
  ["The winner takes it all", "The pot is {money} from every player in it."],
  ["Pay before it starts", "Pay in your {money} before {day}. If you haven't paid by then, the organizer takes you out of the pot."],
  ["One chance, no backing out", "You're asked once, right after you sign up. After that you can't join, and you can't leave."],
  ["Only log what you really did", "The organizer can fix a wrong day. If you disagree about a result, settle it as a group before anyone gets paid."],
  ["The result comes a day after the end", "The app names the winner 24 hours after the last day has ended for every player. Until then, the organizer can still fix a mistake."],
  ["The app never holds the money", "It only keeps track. You pay in and pay out between yourselves."]
];
const potRules = () => {
  const c = board.challenge, v = { money: money(c.stake), n: c.rest_days, day: niceDay(c.start) };
  return `<dl class="rules dark">${POT_RULES.map(([a, b]) => `<div><dt>${t(a)}</dt><dd>${t(b, v)}</dd></div>`).join("")}</dl>`;
};
const rulesList = (rules = RULES) => `<dl class="rules dark">${rules.map(([a, b]) => `<div><dt>${t(a, { max: TEAM_MAX, ...(a === POT_RULE[0] ? { money: money(board.challenge.stake) } : {}) })}</dt><dd>${t(b)}</dd></div>`).join("")}</dl>`;

// The body from the front or the back. Each label: text, its place, the point on the muscle, and 1 if it sits on the right.
const muscleView = (side, alt, labels) => `<figure class="body"><img src="muscles/${side}.webp" width="1248" height="856" loading="lazy" decoding="async" alt="${alt}">
  <svg viewBox="0 0 780 535" aria-hidden="true">${labels.map(([name, x, y, px, py, right]) => `<path d="M${right ? x - 60 : x + 60} ${y + (y < 267 ? 12 : -34)}L${px} ${py}"/><circle cx="${px}" cy="${py}" r="7"/><text x="${x}" y="${y}" ${right ? 'text-anchor="end"' : ""}>${t(name)}</text>`).join("")}</svg></figure>`;
const MUSCLES = [
  ["Chest", "The engine of every push-up. This is what fills out a T-shirt."],
  ["Front shoulders", "They push together with your chest and make you look broader."],
  ["Triceps", "The biggest muscle in your upper arm. It straightens your elbows, so want bigger arms? Start here."],
  ["Core", "Your abs, sides and lower back work like a plank and keep your body in one line. It's the same strength that steadies you when you lift and carry.", 1],
  ["Rib muscles", "They hold your shoulder blades in place, so your shoulders stay steady while you push.", 1]
];

const muscleSection = () => `<section class="band white muscles" data-lang="${lang}"><h2>${t("The muscles you'll build")}</h2>
  <p class="lead-in">${t("One exercise, half your body. Lime muscles push you up. White ones hold you straight.")}</p>
  ${muscleView("front", t("Front of the body, with the chest, front shoulders, abs, sides and rib muscles highlighted"), [["Shoulders", 20, 40, 118, 92], ["Chest", 760, 40, 560, 130, 1], ["Ribs", 20, 440, 212, 292], ["Core", 760, 440, 505, 400, 1]])}
  ${muscleView("back", t("Back of the body, with the triceps and lower back highlighted"), [["Triceps", 20, 40, 88, 138], ["Lower back", 760, 440, 432, 400, 1]])}
  <dl class="rules">${MUSCLES.map(([a, b, help]) => `<div><dt><i class="dot${help ? " help" : ""}"></i>${t(a)}</dt><dd>${t(b)}</dd></div>`).join("")}</dl></section>`;

const BEGIN = [
  ["You'll feel stronger fast", "Beginners improve the quickest, so every week feels easier than the last."],
  ["You'll have proof", "First day: 10. Last day: 100. That's hard to argue with."],
  ["You'll stop waiting for \"someday\"", "Ten push-ups take less than a minute. You can do them before you finish reading this page."],
  ["You won't do it alone", "Your friends see you show up, even on the days you do 10."]
];

// The day a month's challenge starts: the 1st, except January 2027, which starts on the 2nd. Same as private.first_day in the database.
const firstDay = (year, month) => { const d = new Date(year, month, 1); if (d.getFullYear() === 2027 && d.getMonth() === 0) d.setDate(2); return d; };
// 0 if this month's challenge can still be started today, otherwise 1.
const nextMonth = now => now.getDate() <= firstDay(now.getFullYear(), now.getMonth()).getDate() ? 0 : 1;

function landing() {
  // The next challenge anyone can still start.
  const now = new Date(), start = firstDay(now.getFullYear(), now.getMonth() + nextMonth(now));
  const length = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate() - start.getDate() + 1;
  const days = Math.round((Date.UTC(start.getFullYear(), start.getMonth(), start.getDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  const total = num(Math.min(3000, length * 100));   // a round number; February has fewer
  const link = (url, name) => `<a href="${url}" target="_blank" rel="noopener">${name}</a>`;

  const day = [
    [10, "before your shower"], [10, "while the coffee brews"], [20, "at lunch"],
    [20, "after work"], [20, "before dinner"], [20, "before bed"]
  ];
  const gains = [
    ["You will look better", "Push-ups train your chest, shoulders and triceps: exactly what shows when the shirt comes off. And when people rated photos of men's bodies, how strong a man looked explained over 70% of how attractive they found him."],
    ["You will have better blood flow", "Across 23 clinical trials, strength training helped blood vessels open wider. Good blood flow matters everywhere in a man's body. Yes, there too."],
    ["You will walk in with more confidence", "You did your 100 today. Most people in the room didn't. You know it, and you'll carry yourself like it."],
    ["You will get stronger", "Push-ups hit your chest, shoulders, arms and core at the same time. All you need is a floor, and you have one."],
    ["You will earn respect", "Anyone can say they work out. Your friends will see the days you showed up. Finish the month and nobody can call you all talk."],
    ["You will feel better", "More energy, a clearer head, and the pride of having your 100 done while others are still talking about it. Across 33 clinical trials, strength training even eased symptoms of depression."],
    ["You will stack the odds of a longer life", "Regular strength exercise is linked to a 10 to 17% lower risk of early death, heart disease and diabetes."],
    ["You will take care of your heart", "Researchers followed 1,104 firefighters for 10 years. Men who could do more than 40 push-ups had far fewer heart problems than men who managed fewer than 10. How many can you do?"],
    ["You will prove you can do it", "Keep one promise to yourself for a whole month. Then try telling yourself you can't."],
    ["You will build a habit that sticks", "In a London study, a new habit took 66 days on average to feel automatic. One month gets you nearly halfway, and a single missed day didn't set people back."]
  ];
  const doubts = [
    ["I can't do 10 in a row.", "Then do 3. Rest. Do 3 more. Start on your knees or with your hands on a bench if you have to. Just agree with your group on what counts."],
    ["Isn't 100 a day a lot?", "Yes. That's why it's called a challenge. Spread it out. If your muscles are wrecked, take one of your 3 rest days. Missing a day doesn't knock you out either."],
    ["I don't have time.", "You have time to scroll your phone, so you have time for 10 push-ups. A few short sets a day is all it takes."],
    ["What if I fall behind?", "Then get back up. Someone who comes back after a bad day beats someone who quits."],
    ["What does it cost?", "Nothing. The app is free. So money isn't your excuse either."],
    ["Can't people just lie?", "They can try. But everyone sees when each set was logged, and they'd have to lie to their friends' faces, every day, for a month. Would you?"]
  ];
  const buttons = `<div class="cta"><a class="solid" href="#join">${t("Join my friend's challenge")}</a><a class="outline" href="#start">${t("Start a new challenge")}</a><p class="quiet">${t("Free. No app store. Takes about a minute.")}</p></div>`;

  app.innerHTML = `<div class="gate sales"><div class="scene">${GYM}
      <div class="top"><a class="link" href="#signin">${t("Sign in")}</a>${langSwitch()}</div>${brand()}${Athlete.html}</div>
    <h2 class="headline">${t("Do {total} push-ups in one month.", { total }).replace("push-ups", '<span class="nb">push-ups</span>')} <em>${t("No gym. No gear. No excuses.")}</em></h2>
    <p class="lead-in">${t("100 a day, in small sets, with your friends watching. Not there yet? Start with 10.")}</p>
    ${invite ? `<p class="banner">${t("A friend challenged you. Your code is already filled in, so tap Join my friend's challenge.")}</p>` : ""}
    ${days ? `<p class="countdown"><strong>${days}</strong><span>${t(days === 1 ? "day until the next challenge starts" : "days until the next challenge starts")}<br><b>${esc(start.toLocaleDateString(lang, { day: "numeric", month: "long" }))}</b></span></p>` : ""}
    ${buttons}

    <section class="band white"><h2>${t("You don't need another plan. You need a challenge, and friends who notice when you skip.")}</h2>
      <div class="story"><p>${t("You already know push-ups work. So why aren't you doing them?")}</p>
      <p>${t("Because nobody checks. Day 9 comes. It's cold, you're tired, and nobody will know if you skip. So you skip. Then you quit.")}</p>
      <p>${t("Not this time. Your friends see your bar every single day. Leave it empty at 10 pm and everyone knows who didn't show up.")}</p></div></section>

    <section><h2>${t("100 sounds like a lot? Split it up and stop making excuses.")}</h2>
      <ul class="split">${day.map(([n, when]) => `<li><b>${n}</b><span style="--w:${n * 5}%">${t(when)}</span></li>`).join("")}<li class="sum"><b>100</b><span>${t("Done. No excuses left.")}</span></li></ul></section>

    <section class="band lime begin"><h2>${t("Can't do 100? Start with 10.")}</h2>
      <p class="lead-in">${t("Nobody's asking you to be fit on day one. Do 10 today. Add 3 or 4 each day, split into small sets, and you can be at 100 a day before the month is over.")}</p>
      <h3>${t("What you get for starting now")}</h3>
      <dl class="rules">${BEGIN.map(([a, b]) => `<div><dt>${t(a)}</dt><dd>${t(b)}</dd></div>`).join("")}</dl>
      <p class="lead-in"><b>${t("100 a day is the goal, not the entry fee.")}</b> ${t("A day is complete at 100, but every push-up fills your bar, so everyone sees you getting closer.")}</p>
      <p class="lead-in">${t("A month from now, you'll either be doing 100 a day or still thinking about starting.")}</p>
      <div class="cta"><a class="solid" href="#join">${t("Start with 10")}</a><p class="quiet">${t("On your knees or against a wall counts too. If something hurts, stop.")}</p></div></section>

    ${muscleSection()}

    <section class="between">${buttons}</section>

    <section class="band white"><h2>${t("What you get out of it")}</h2>
      <dl class="rules">${gains.map(([a, b]) => `<div><dt>${t(a)}</dt><dd>${t(b)}</dd></div>`).join("")}</dl>
      <div class="warning"><h3>${t("Warning: one known side effect")}</h3><p><b>${t("You'll need new T-shirts.")}</b> ${t("The old ones may get tight around the chest and arms. We accept no responsibility for burst seams.")}</p></div>
      <p class="proof">${t("Sources:")} ${link("https://pmc.ncbi.nlm.nih.gov/articles/PMC6484614", "JAMA Network Open 2019")}, ${link("https://pubmed.ncbi.nlm.nih.gov/35228201/", "British Journal of Sports Medicine 2022")}, ${link("https://pubmed.ncbi.nlm.nih.gov/29800984/", "JAMA Psychiatry 2018")}, ${link("https://www.ucl.ac.uk/news/2009/aug/how-long-does-it-take-form-habit", "UCL 2009")}, ${link("https://pmc.ncbi.nlm.nih.gov/articles/PMC5745404", "Proceedings of the Royal Society B 2017")}, ${link("https://pubmed.ncbi.nlm.nih.gov/34399984/", "Atherosclerosis 2021")}. ${t("The heart, longevity and attractiveness studies show a link, not a guarantee, and none of them tested this challenge.")}</p></section>

    <section><h2>${t("How it works")}</h2>${rulesList()}${buttons}</section>

    <section class="band white"><h2>${t("Go on, what's your excuse?")}</h2>
      <div class="doubts">${doubts.map(([q, a]) => `<details><summary>${t(q)}</summary><p>${t(a)}</p></details>`).join("")}</div></section>

    <section class="close"><h2>${t("A month from now, you'll have results or excuses. Pick one.")}</h2>
      <p class="lead-in">${t("The month will pass either way. Finish it with {total} push-ups behind you, or with the same broken promise as last year.", { total })}</p>
      ${buttons}
      <p class="ps"><b>${t("P.S.")}</b> ${t("Still reading? Ten push-ups take less than a minute. Drop and do ten right now, then come back and tap the button.")}</p>
      <p class="quiet">${t("New to exercise, pregnant, or living with a heart, shoulder or wrist problem? Check with your doctor first. Stop if you feel chest pain, dizziness or sharp pain.")}</p></section>
    <div class="stick" hidden><a class="solid" href="#join">${t("Join my friend's challenge")}</a></div></div>`;
  Athlete.show(true);
  wireLang(app, landing);

  // Keep one button in reach whenever none of the others are on screen.
  const stick = $(".stick", app), seen = new Set();
  const watch = new IntersectionObserver(list => {
    list.forEach(e => e.isIntersecting ? seen.add(e.target) : seen.delete(e.target));
    stick.hidden = seen.size > 0 || scrollY < 300;
  });
  app.querySelectorAll(".cta, .close").forEach(b => watch.observe(b));
}

// Ideas for a team name. Polish has its own jokes, because these don't translate.
const TEAMS = {
  en: [
    "Floor It", "Chest Quest", "Arms Race", "Sore Losers", "Sofa So Good", "Planks for Nothing",
    "Gravity Haters", "The Carpet Kissers", "Couch Escapees", "Tricep-a-Tops", "Noodle Arms No More", "Up, Down, Regret",
    "The Floor Inspectors", "Pizza After This", "Armed and Sweaty", "The Wobbly Elbows", "Shirt Splitters", "Pecs and the City",
    "Just One More Set", "100 Problems", "Bench Warmers", "Weak in the Knees", "The Struggle Is Real", "Sweaty but Pretty",
    "Push Comes to Shove", "Pecking Order", "Nap Time Champions", "Send Help", "My Arms Quit", "The Grunt Choir",
    "Face Meets Floor", "Will Sweat for Snacks", "Rest Day Lovers", "The Shaky Bridges", "Gym? What Gym?", "Dropping Like Flies"],
  pl: [
    "Pompeje", "Klata Roku", "Kanapowe Komando", "Zakwasy i Spółka", "Królowie Dywanu", "Ręce jak Makaron",
    "Grawitacja Kontra My", "Klub Obolałych Klat", "Z Pompą", "Triceratricepsy", "Jeszcze Jedna Seria", "Kontrola Podłogi",
    "Góra, Dół i Płacz", "Schabowy Sam Się Nie Spali", "Spoceni i Szczęśliwi", "Masa Krytyczna", "Uciekinierzy z Kanapy", "Po Tym Pizza",
    "Siła Rosołu", "Betonowe Klaty", "Pompownia", "Bicepsy z Promocji", "Od Jutra Dieta", "Podłoga Jest Nasza",
    "Drżące Łokcie", "Koszulki Pękają", "Nos w Podłogę", "Zadyszka", "Sto Problemów", "Chór Stękaczy",
    "Nie Czuję Rąk", "Wstać i Paść", "Pogromcy Pączków", "Mistrzowie Drzemki", "Leżymy, Ale Ćwiczymy", "Pierogowa Moc"]
};
const teamField = (value = "") => `<label>${t("Team name")}<small>${t("Everyone who joins will see it.")}</small><input name="team" maxlength="30" value="${esc(value)}" autocomplete="off" autocapitalize="words" spellcheck="false" required></label><div class="ideas teams"></div>`;
let teamDeck = [], attempt = {};
function wireTeams(form) {
  const box = $(".teams", form), input = form.elements.team;
  const mark = () => box.querySelectorAll("[aria-pressed]").forEach(b => b.setAttribute("aria-pressed", b.textContent === input.value.trim()));
  const deal = () => {
    if (teamDeck.lang !== lang || teamDeck.length < 3) {
      teamDeck = TEAMS[lang].map(x => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map(x => x[1]); teamDeck.lang = lang;
    }
    box.innerHTML = `<span>${t("Need an idea? Tap one:")}</span>${teamDeck.splice(0, 3).map(n => `<button type="button" aria-pressed="false">${esc(n)}</button>`).join("")}<button type="button" class="link">${t("Show others")}</button>`;
    box.querySelectorAll("[aria-pressed]").forEach(b => b.onclick = () => { input.value = b.textContent; input.dispatchEvent(new Event("input")); });
    $(".link", box).onclick = () => { deal(); $(".link", box).focus({ preventScroll: true }); };
    mark();
  };
  input.addEventListener("input", mark); deal();
}

function gate(mode, message = "", askCode = false) {
  const join = mode === "join", start = mode === "start", fresh = join || start;
  const kept = Object.fromEntries(new FormData($("form", app) || undefined));
  const now = new Date(), months = [];
  for (let i = nextMonth(now); months.length < 12; i++) {
    const first = firstDay(now.getFullYear(), now.getMonth() + i), d = new Date(Date.UTC(first.getFullYear(), first.getMonth(), first.getDate())), iso = d.toISOString().slice(0, 10);
    months.push(`<option value="${iso}">${monthName(iso)} ${d.getUTCFullYear()}</option>`);
  }
  app.innerHTML = `<div class="gate small"><div class="scene">${GYM}
      <div class="top"><a class="link" href="#">${t("Back")}</a>${langSwitch()}</div>${brand()}</div>
    <h2>${t(join ? "Join a challenge" : start ? "Start a new challenge" : "Sign in")}</h2>
    ${start ? `<p class="lead-in">${t("Pick a month. You'll be the organizer and get a code to share with friends.")} ${t("Each team can have up to {max} people.", { max: TEAM_MAX })}</p>` : ""}
    ${ios && !fresh && !navigator.standalone ? `<p class="banner">${t("On iPhone, tap Share, then Add to Home Screen. Open the app from there before you sign in.")}</p>` : ""}
    <form novalidate>
      ${fresh ? `<label class="face-pick"><span class="face" style="--d:84px" data-initial="+">${faceDraft ? `<img src="${faceDraft.url}" alt="">` : ""}</span><span><b>${t(faceDraft ? "Change photo" : "Add your photo")}</b><small>${t("Optional. Everyone in your challenge can see it, next to your name.")}</small></span><input type="file" accept="image/*" id="facefile"></label>` : ""}
      ${start ? `<label>${t("Month")}<select name="month">${months.join("")}</select></label>${teamField()}` : ""}
      ${join || askCode ? `<label>${t("Invite code")}<input name="code" value="${esc(invite)}" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label>` : ""}
      <label>${t("Name / username")}${fresh ? `<small>${t("Other players see this. Use a nickname if you'd rather stay anonymous.")}</small>` : ""}<input name="name" maxlength="20" autocomplete="username" autocapitalize="words" spellcheck="false" required></label>
      <label>${t("Password")}${fresh ? `<small>${t("At least 6 characters. Don't reuse one from another account.")}</small>` : ""}
        <span class="secret"><input name="pin" type="password" maxlength="72" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="${fresh ? "new" : "current"}-password" required><button type="button" class="link" id="peek" aria-pressed="false">${t("Show")}</button></span></label>
      ${start ? `<label class="pot-choice"><input type="checkbox" name="pot"><span><b>${t("Add a money pot")}</b><small>${t("Optional. Everyone who joins gets one chance to put in the amount you choose. The best player in the pot takes it all.")}</small></span></label>
      <div class="stake" hidden><label>${t("Per person")}<input name="stake" type="number" inputmode="numeric" min="1" max="10000" step="1" value="100"></label>
        <label>${t("Currency")}<select name="currency">${CURRENCIES.map(c => `<option value="${c}" ${c === (lang === "pl" ? "PLN" : "USD") ? "selected" : ""}>${c}, ${esc(new Intl.DisplayNames(lang, { type: "currency" }).of(c))}</option>`).join("")}</select></label>
        <p class="quiet">${t("You can't change this later. The app only keeps track. You pay and settle up between yourselves.")}</p></div>` : ""}
      <p class="error" role="alert">${esc(message)}</p>
      <button class="solid">${t(join ? "Join the challenge" : start ? "Start the challenge" : "Sign in")}</button>
    </form>
    <a class="link swap" href="#${fresh ? "signin" : "join"}">${t(fresh ? "I already joined. Sign in" : "New here? Join with an invite code")}</a>
    ${fresh ? "" : `<p class="quiet">${t("Forgot your password? Your organizer can reset it.")}</p>`}
  </div>`;
  const form = $("form", app);
  for (const [k, v] of Object.entries(kept)) if (form.elements[k]) k === "pot" ? form.elements[k].checked = true : form.elements[k].value = v;
  if (start) {
    wireTeams(form);
    // A pot has to be answered before the start, so a challenge that starts today can't have one.
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`, month = form.elements.month, pot = form.elements.pot;
    month.addEventListener("change", () => { const late = month.value === today; $(".pot-choice", form).hidden = late; if (late) { pot.checked = false; pot.onchange?.(); } });
    month.dispatchEvent(new Event("change"));
  }
  if (start) (form.elements.pot.onchange = () => $(".stake", form).hidden = !form.elements.pot.checked)();
  wireLang(app, () => gate(mode, "", askCode));
  if (fresh) $("#facefile").onchange = async e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    $(".error", form).textContent = "";
    try {
      const blob = await cropFace(file);
      if (!blob || !form.isConnected) return;
      if (faceDraft) URL.revokeObjectURL(faceDraft.url);
      faceDraft = { blob, url: URL.createObjectURL(blob) };
      $(".face-pick .face", form).innerHTML = `<img src="${faceDraft.url}" alt="">`; $(".face-pick b", form).textContent = t("Change photo");
    } catch (err) { $(".error", form).textContent = err.message; }
  };
  $("#peek").onclick = e => {
    const input = form.elements.pin, show = input.type === "password";
    input.type = show ? "text" : "password";
    e.target.textContent = t(show ? "Hide" : "Show"); e.target.setAttribute("aria-pressed", show);
  };
  onSubmit(form, async f => {
    const args = { p_name: f.name, p_pin: f.pin };
    if (fresh) Object.assign(args, { p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
    if (start && f.pot) {
      const stake = Number(f.stake);
      if (!f.stake || !Number.isInteger(stake) || stake < 1 || stake > 10000) throw { code: "stake", message: t("Enter an amount from 1 to 10,000.") };
      Object.assign(args, { p_stake: stake, p_currency: f.currency });
    }
    if (join && leftCodes().includes(plainCode(f.code))) throw { code: "code", message: t("Someone on this phone left this team or was blocked from it, so this phone can't join it again.") };
    if (start) Object.assign(args, { p_month: f.month, p_team: f.team }); else if (f.code) args.p_code = f.code; else if (join) args.p_code = "";
    if (fresh) {    // the same details again are a retry, so the database can tell if the first one went through
      const key = JSON.stringify([mode, args]);
      if (attempt.key !== key) attempt = { key, id: crypto.randomUUID() };
      args.p_request = attempt.id;
    }
    let result;
    try { result = await call(join ? "join_challenge" : start ? "create_challenge" : "sign_in", args); }
    catch (e) { if (e.code === "which" && !askCode) return gate(mode, e.message, true); throw e; }
    attempt = {}; invite = ""; store.set(result.token); shown = 0; accept(result.board);
    if (fresh && faceDraft) {
      const draft = faceDraft; faceDraft = null;
      saveFace(draft.blob).catch(() => toast(t("Your photo wasn't saved. Tap your name to add it again."))).finally(() => URL.revokeObjectURL(draft.url));
    }
    history.replaceState(null, "", location.pathname + location.search);
    home(); scrollTo(0, 0);
    welcome(true, start);
  });
}

// Which field a problem belongs to, so the message can sit right under it.
const FIELD = { code: "code", name: "name", taken: "name", used: "name", pin: "pin", old: "old", month: "month", team: "team", stake: "stake", currency: "currency", reps: "total" };
function showError(form, err) {
  const input = form.elements[FIELD[err.code]], text = err.message || t("Something went wrong. Try again.");
  if (!input) { $(".error", form).textContent = text; return; }
  const note = document.createElement("div");
  note.className = "problem"; note.setAttribute("role", "alert");
  note.innerHTML = `<p>${esc(text)}</p>${err.suggestions?.length ? `<p class="ideas"><span>${t("Free right now:")}</span>${err.suggestions.map(n => `<button type="button">${esc(n)}</button>`).join("")}</p>` : ""}`;
  input.closest("label").after(note);
  input.setAttribute("aria-invalid", "true");
  const clear = () => { note.remove(); input.removeAttribute("aria-invalid"); };
  input.addEventListener("input", clear, { once: true });
  note.querySelectorAll("button").forEach(b => b.onclick = () => { input.value = b.textContent; clear(); });
  if (!err.suggestions?.length) input.focus();   // keep the ideas visible instead of opening the keyboard
  input.closest("label").scrollIntoView({ block: "center", behavior: "smooth" });
}

function onSubmit(form, work) {
  form.onsubmit = async e => {
    e.preventDefault();
    const button = $("button.solid", form);
    if (button.disabled) return;
    button.disabled = true; $(".error", form).textContent = "";
    form.querySelectorAll(".problem").forEach(n => n.remove());
    form.querySelectorAll("[aria-invalid]").forEach(n => n.removeAttribute("aria-invalid"));
    try { await work(Object.fromEntries(new FormData(form))); }
    catch (err) { if (err.code === "session") handle(err); else showError(form, err); }
    finally { button.disabled = false; }
  };
}

// ---------- Home screen ----------
const dayNo = d => Math.round(Date.parse(d) / 864e5);
const ranked = () => [...board.players].sort((a, b) => a.rank - b.rank);
const niceDay = d => new Date(d + "T00:00Z").toLocaleDateString(lang, { month: "long", day: "numeric", timeZone: "UTC" });

function timeLeft() {
  const m = Math.max(0, Math.ceil((midnight - Date.now()) / 6e4)), h = Math.floor(m / 60);
  return h ? t("{h} hr {m} min until midnight", { h, m: m % 60 }) : t("{m} min until midnight", { m });
}

// How many letters the widest line of the team name has, so the headline can fill the screen. Longer names take two lines.
const teamWidth = name => {
  if (name.length <= 13) return Math.max(name.length, 6);
  const words = name.split(" ");
  return Math.min(...words.map((_, i) => Math.max(words.slice(0, i + 1).join(" ").length, words.slice(i + 1).join(" ").length)));
};
// The bar at the bottom. Every page is drawn each time, and only the chosen one shows.
const TABS = [
  ["today", "Today", '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3.500 2"/>'],
  ["standings", "Standings", '<path d="M7 4h10v5a5 5 0 0 1-10 0zM7 5H3.500c0 4 1.500 5.500 4 5.500M17 5h3.500c0 4-1.500 5.500-4 5.500M12 14v4M8 20h8"/>'],
  ["wall", "Wall", '<path d="M3.500 4.500h17v12H11l-5 4v-4H3.500zM8 9h8M8 12.500h5"/>'],
  ["body", "Body", '<path d="M3 20.500c-.8-5 .2-10.500 2.700-16.500l3.800-.8 1.800 2.600-1.600 2.200-1.700-.3c-.8 2-1 3.800-.8 5.500 2.300-3.200 6.500-4 9.600-1.600 3 2.300 4 5.500 3.700 8.900z" stroke-linejoin="round"/><path d="M11 16.500c1-1.300 2.500-1.800 4-1.500"/>'],
  ["more", "More", '<path d="M4 7h16M4 12h16M4 17h16"/>']
];
let tab = "today", view = "table", remindersOpen = false;    // view: the standings or the month
function showTab(name) {
  closeMenu();
  tab = name;
  app.querySelectorAll("[data-page]").forEach(x => x.hidden = x.dataset.page !== tab);
  app.querySelectorAll("[data-tab]").forEach(b => b.dataset.tab === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  if (tab === "wall") { wall.post = wall.editing = null; wall.pinOpen = false; drawWall(); if (!wall.opening) loadWall(); }
  scrollTo(0, 0);
}
function showView(name) {
  view = name;
  app.querySelectorAll("[data-list]").forEach(x => x.hidden = x.dataset.list !== view);
  app.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-pressed", b.dataset.view === view));
}
function home() {
  if (writing()) { wall.held = true; return; }      // redrawing would close the keyboard; done when they finish
  const focused = app.contains(document.activeElement) && document.activeElement.id;
  const { challenge: c, players } = board, me = players.find(p => p.id === board.me);
  const total = sum(me.sets), n = dayNo(board.today) - dayNo(c.start) + 1, length = dayNo(c.end) - dayNo(c.start) + 1;
  const before = n < 1, after = n > length, last = me.sets.at(-1);

  const during = !before && !after, resting = me.rests.includes(board.today), restLeft = c.rest_days - me.rests.length;

  // Ring: one mark per push-up, coloured by the set it came from.
  const marks = me.sets.flatMap(s => Array(Math.min(s.reps, c.goal)).fill(cls(s.reps))).slice(0, c.goal);
  const ring = Array.from({ length: 100 }, (_, i) => {
    const k = marks[i], fresh = k && i >= shown;
    return `<line x1="100" y1="6" x2="100" y2="23" transform="rotate(${i * 3.6 + 1.8} 100 100)" ${k ? `class="${k}${fresh ? " new" : ""}"` : ""} ${fresh ? `style="animation-delay:${(i - shown) * 9}ms"` : ""}/>`;
  }).join("");
  shown = marks.length;

  const race = players.filter(p => !p.left && !p.cheater).map(p => ({ ...p, t: Math.min(sum(p.sets), c.goal) })).sort((a, b) => b.t - a.t);
  const order = ranked(), pot = potSection(c, after), pics = photoSection(c);

  const body = $(".muscles", app);       // kept, so its pictures don't flash each time the scores refresh
  // Sections next to each other have different backgrounds.
  const when = before ? t("Starts {day}", { day: niceDay(c.start) }) : after ? t("Challenge finished") : t("Day {n} of {length}", { n, length });
  const page = (name, html) => `<div data-page="${name}" ${name === tab ? "" : "hidden"}>${name === "today" ? "" : `<div class="strip"><b style="--n:${(c.team || "").length || 9}">${esc(c.team || t(TABS.find(x => x[0] === name)[1]))}</b><span>${when}</span></div>`}${html}</div>`;
  const row = (id, title, note, extra = "") => `<button id="${id}" ${extra}><b>${title}</b>${note ? `<span>${note}</span>` : ""}</button>`;
  const going = !after && !c.frozen, remind = !c.frozen && !me.cheater, on = [!after && reminders?.morning && t("6 a.m."), !after && reminders?.evening && t("8 p.m."), reminders?.replies && t("Wall")].filter(Boolean);
  const stage = after && podium(order, me);       // the winners, once the results are final
  app.innerHTML = page("today", `${board.pin?.fresh ? `<button class="pinbar" id="pinbar">${PIN}<span><b>${pinnedBy()}</b><span>${esc(board.pin.text)}</span></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>` : ""}
  <div class="scene${stage ? " stage" : ""}">${stage ? "" : GYM}<header><p>${when}</p>${langSwitch(true)}<button class="link" id="menu">${esc(me.name)}</button></header>
    ${c.team ? `<p class="team big" style="--n:${teamWidth(c.team)}">${esc(c.team)}</p>` : me.organizer && !after && !c.frozen ? `<p class="team"><button class="link" id="nameteam">${t("Name your team")}</button></p>` : ""}
  ${stage ? stage : after ? finish(order, me) : `
    <div class="ring${total >= c.goal ? " complete" : resting ? " resting" : ""}"><svg viewBox="0 0 200 200" aria-hidden="true"><circle class="disc" cx="100" cy="100" r="98"/><circle class="hub" cx="100" cy="100" r="73"/>${ring}</svg>
      <div class="count"><strong class="${total > 999 ? "long" : ""}">${num(total)}</strong><span>${total > c.goal ? t("Done, {n} extra", { n: num(total - c.goal) }) : total === c.goal ? t("Done for today") : resting ? t("Rest day") : t("{n} to go", { n: c.goal - total })}</span></div></div>`}
    ${stage ? "" : Athlete.html}</div>
  ${c.frozen ? `<div class="day"><p class="banner"><b>${t("This team is frozen")}</b>${t("You can still look, but nobody can log push-ups or change anything right now.")}</p></div>` : ""}
  ${me.cheater && !after ? `<div class="day"><p class="banner cheat"><b>${t("Blocked for cheating")}</b>${t("You can still look, but you can't log push-ups any more.")} ${t(me.organizer ? BLOCKED_ORGANIZER : BLOCKED_HELP)}</p></div>` : ""}
  ${after ? "" : `${c.frozen || me.cheater ? "" : `<div class="day">
      ${board.password_reset ? `<p class="banner">${t("Your organizer set your password. Change it to one only you know.")} <button class="link" id="ownpass">${t("Change your password")}</button></p>` : ""}
    <p class="clock quiet">${timeLeft()}</p>
    <div class="plates">${[10, 20, 25].map(r => `<button class="plate ${cls(r)}" data-reps="${r}" aria-label="${t("Add {n} push-ups", { n: r })}">+${r}</button>`).join("")}<button class="plate sx" id="other">${t("Other")}</button></div>
    ${during && total < c.goal ? resting
      ? `<p class="banner resting">${t("Rest day. Today counts as completed. Do 100 anyway and you get the rest day back.")} <button class="link" id="rest">${t("Cancel rest day")}</button></p>`
      : `<div class="rest"><button class="outline" id="rest" ${restLeft > 0 ? "" : "disabled"}>${t("Rest day")}</button><span class="quiet">${t("For real muscle pain. {n} of {all} left this month.", { n: Math.max(0, restLeft), all: c.rest_days })}</span></div>` : ""}
    ${before ? `<div class="rest"><button class="outline" disabled>${t("Rest day")}</button><span class="quiet">${t("{n} rest days, available from {day}. A rest day counts as completed.", { n: c.rest_days, day: niceDay(c.start) })}</span></div>` : ""}
    <div class="undo quiet">${last ? `<span>${t("Last set: {n}", { n: num(last.reps) })}</span><button class="link" id="undo">${t("Undo")}</button>` : `<span>${t("Tap a plate after each set.")}</span>`}</div>
    <button class="howto" id="howto"><i aria-hidden="true"></i>${t("How to do a proper push-up")}</button>
    ${total >= c.goal && !before ? `<p class="banner">${t("100 is all you need. Extra push-ups are private and only count if there's a tie at the end.")}${board.my_extra ? ` <b>${t("Your extras this month: {n}", { n: num(board.my_extra) })}</b>` : ""}${board.extras_hidden ? " " + t(HIDDEN) : ""}</p>` : ""}
    ${before ? `<p class="banner">${t("You can practice now. Scoring starts on {day}, when everyone goes back to zero.", { day: niceDay(c.start) })}</p>` : ""}
  </div>`}
  <section class="band white"><h2>${t("Today's race")}</h2><p class="quiet">${t("Tap a player to see when they logged each set.")}</p><ol class="race">${race.map(p => `
    <li class="${p.id === me.id ? "me" : ""}"><button class="top" data-sets="${p.id}">${who(p, 40, p.id === me.id ? " " + t("(you)") : "")}<b>${p.t < c.goal && p.rests.includes(p.today) ? `<small>${t("Rest day")}</small> ` : ""}${num(p.t)}${p.t >= c.goal ? check() : ""}</b></button>
    <div class="bar${p.t < c.goal && p.rests.includes(p.today) ? " resting" : ""}" aria-hidden="true">${bar(p.sets, c.goal)}</div></li>`).join("")}</ol></section>`}`) + page("standings", `
  <div class="views">${[["table", t("{month} standings", { month: monthName(c.start) })], ["month", t("Month view")]].map(([k, text]) => `<button data-view="${k}" aria-pressed="${k === view}">${text}</button>`).join("")}</div>
  <div data-list="table" ${view === "table" ? "" : "hidden"}><section class="band lime">
    <table><thead><tr><th><span aria-label="${t("Rank")}"></span></th>${["Player", "Days", "Streak", "Missed"].map(h => `<th>${t(h)}</th>`).join("")}</tr></thead><tbody>${order.map(p => {
      return `<tr class="${p.left && !p.cheater ? "gone " : ""}${p.id === me.id ? "me " : ""}${p.rank === 1 && p.done ? "lead" : ""}"><td>${out(p) ? "" : p.rank}</td><th scope="row"><button data-sets="${p.id}">${who(p, 32, tag(p))}</button></th><td>${p.done}</td><td>${p.streak}</td><td>${p.missed}</td></tr>`; }).join("")}</tbody></table>
    <p class="quiet" style="margin-top:10px">${t("Most completed days wins, and rest days count. If it's a tie at the end, extra push-ups decide.")}</p></section>${pot}</div>
  <div data-list="month" ${view === "month" ? "" : "hidden"}><section class="band dark"><div class="months">
    <div class="scale" style="--n:${length}" aria-hidden="true">${[1, 8, 15, 22, 29].filter(d => d <= length).map(d => `<span style="grid-column:${d}">${d}</span>`).join("")}</div>
    ${order.filter(p => !p.left).map(p => month(p, c, length)).join("")}</div>
    <div class="key"><span><span class="squares"><i class="full"></i></span>${t("{goal} done", { goal: c.goal })}</span><span><span class="squares"><i style="--p:50%"></i></span>${t("In progress")}</span><span><span class="squares"><i class="miss" style="--p:40%"></i></span>${lang === "pl" ? t("Missed day") : "Missed"}</span><span><span class="squares"><i class="rested"></i></span>${t("Rest day")}</span></div></section></div>`) + page("wall", `<div class="band white wall" id="thewall"></div>`) + page("body", pics + muscleSection()) + page("more", `
  <section><h2>${t("More")}</h2><div class="menu">
    ${going ? row("invite", t("Invite friends"), t(during ? "Anyone can still join. The days before they join count as missed." : "The more friends, the better the race. Your link fills in the code for them.")) : ""}
    ${remind ? row("reminders", t("Notifications"), on.join(", ") || t("Off"), `aria-expanded="${remindersOpen}"`) + (remindersOpen ? remindersBox(after) : "") : ""}
    ${row("video", t("How to do a proper push-up"), t("Video"))}
    ${row("rules", t("Read the rules"))}
    ${row("account", t("Your account"), t("Name, photo, password and language"))}
    ${me.organizer && !c.frozen ? row("admin", t("Manage challenge"), t("You're the organizer")) : ""}
    ${going ? row("leave", t("Leave the challenge"), "", 'class="danger"') : ""}</div></section>`) + `
  <nav class="tabs"><div>${TABS.map(([k, name, icon]) => `<button data-tab="${k}" ${k === tab ? 'aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>${t(k === "today" && after ? "Results" : name)}${k === "wall" ? `<i class="badge" id="unread"></i>` : ""}</button>`).join("")}</div></nav>`;

  drawWall(); drawUnread();
  if ($("#pinbar")) $("#pinbar").onclick = () => { showTab("wall"); wall.pinOpen = true; fillWall(); pinSeen(); };
  if ($("#reveal")) $("#reveal").onclick = reveal;
  if ($("#sharewin")) { $("#sharewin").onclick = sharePodium; setTimeout(podiumPicture, 1200); }      // made in advance, because phones only share straight after a tap
  if (body && body.dataset.lang === lang) $(".muscles")?.replaceWith(body);
  if (me.cheater) rememberTeam(c.invite_code);
  Athlete.show(false);
  wireLang(app, home);
  app.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => showTab(b.dataset.tab));
  app.querySelectorAll("[data-view]").forEach(b => b.onclick = () => showView(b.dataset.view));
  $("#rules").onclick = openRules;
  $("#video").onclick = openVideo;
  $("#account").onclick = openMenu;
  if ($("#reminders")) $("#reminders").onclick = () => { remindersOpen = !remindersOpen; home(); };
  if ($("#leave")) $("#leave").onclick = openLeave;
  if ($("#invite")) $("#invite").onclick = shareInvite;
  if ($("#howto")) $("#howto").onclick = openVideo;
  if ($("#photos")) $("#photos").onclick = openPhotos;
  if ($("#potrules")) $("#potrules").onclick = openPotRules;
  if ($("#potnames")) $("#potnames").onclick = () => { potNames = !potNames; home(); $("#potnames").focus({ preventScroll: true }); };
  if ($("#remind")) $("#remind").onclick = () => setReminders(true, true, true);
  app.querySelectorAll("[data-remind]").forEach(b => b.onchange = () => setReminders(...["morning", "evening", "replies"].map(k => $(`[data-remind=${k}]`)?.checked ?? false)));
  if ($("#rest")) $("#rest").onclick = () => {
    if (resting) return change("set_rest", { p_on: false }, t("Rest day cancelled"));
    if (confirm(t("Take a rest day today? It counts as a completed day. You have {n} left this month.", { n: restLeft }))) change("set_rest", { p_on: true }, t("Rest well. Today counts as completed."));
  };
  $("#menu").onclick = openMenu;
  if ($("#admin")) $("#admin").onclick = openAdmin;
  if ($("#nameteam")) $("#nameteam").onclick = openAdmin;
  app.querySelectorAll("[data-sets]").forEach(b => b.onclick = () => openSets(b.dataset.sets));
  app.querySelectorAll("[data-reps]").forEach(b => b.onclick = () => log(+b.dataset.reps));
  if ($("#other")) $("#other").onclick = openOther;
  if ($("#ownpass")) $("#ownpass").onclick = openMyPassword;
  if (focused) $("#" + focused)?.focus({ preventScroll: true });
  if ($("#undo")) $("#undo").onclick = () => change("undo_set", { p_id: last.id }, t("Removed {n}", { n: last.reps }));
}

const HIDDEN = "Your extras from before the password reset are hidden, but they still count in a tie.";
let potNames = false;    // whether the names are open
function potSection(c, after) {
  const inPot = ranked().filter(p => p.pot);
  if (!inPot.length) return "";
  const sum = money(inPot.length * c.stake);
  return `<section class="band white pot"><h2>${t("The money pot")}</h2>
    <p class="sum" style="--len:${sum.length}">${sum}${after ? "" : ` <small>${t("to win")}</small>`}</p>
    ${potNames ? `<ul id="potlist">${inPot.map(p => `<li>${who(p, 40, tag(p))}</li>`).join("")}</ul>`
      : `<div class="pot-faces" id="potlist" role="img" aria-label="${esc(inPot.map(p => p.name).join(", "))}">${inPot.map(p => face(p, 60)).join("")}</div>`}
    <button class="link" id="potnames" aria-expanded="${potNames}" aria-controls="potlist">${t(potNames ? "Hide names" : "Show names")}</button>
    <button class="link" id="potrules">${t("How to win the pot")}</button></section>`;
}

function bar(sets, goal) {
  let left = goal;
  return sets.map(s => { const w = Math.min(s.reps, left); left -= w; return w ? `<i class="${cls(s.reps)}" style="width:calc(${w / goal * 100}% - 2px)"></i>` : ""; }).join("");
}

function month(p, c, length) {
  const start = dayNo(c.start), now = dayNo(p.today);
  const cells = Array.from({ length }, (_, i) => {
    const d = start + i, iso = new Date(d * 864e5).toISOString().slice(0, 10), reps = p.days[iso] || 0;
    const kind = reps >= c.goal ? "full" : p.rests.includes(iso) ? "rested" : d < now ? "miss" : "";
    return `<i class="${kind}${d === now ? " now" : ""}" style="--p:${Math.min(100, reps / c.goal * 100)}%"></i>`;
  }).join("");
  return `<div class="${p.id === board.me ? "me" : ""}">${who(p, 26, tag(p))}<div class="squares" style="--n:${length}" role="img" aria-label="${t("Days done: {done}, missed: {missed}, rest days: {rests}", { ...p, rests: p.rests.length })}">${cells}</div></div>`;
}

const places = order => [1, 2, 3].map(rank => ({ rank, who: order.filter(p => !out(p) && p.done && p.rank === rank) })).filter(x => x.who.length);
// What goes under the results: ties, the pot and the player's own numbers.
function resultNotes(order, me) {
  const best = out(order[0]) ? 0 : order[0].done, notes = [];
  if (!board.final) notes.push(t("The results become final 24 hours after everyone's last day. Until then, the organizer can still fix a mistake."));
  else if (best && order.filter(p => p.rank === 1).length === 1 && order.filter(p => p.done === best && !out(p)).length > 1) notes.push(t("It was a tie, so extra push-ups decided it."));
  const inPot = board.players.filter(p => p.pot), takers = inPot.filter(p => p.pot_rank === 1).map(p => p.name);
  if (board.final && inPot.length > 1) notes.push(`<b>${!inPot.some(p => p.done && !out(p)) ? t("Nobody wins the pot. Everyone in it gets their own money back.") : t(takers.length > 1 ? "{name} split the {money} pot." : "{name} wins the {money} pot.", { name: esc(takers.join(t(" and "))), money: money(inPot.length * board.challenge.stake) })}</b>`);
  notes.push((board.final && !out(me) ? t("Your place: {n}.", { n: me.rank }) + " " : "") + t("Your days done: {days}. Your extra push-ups: {extra}.", { days: me.done, extra: num(board.my_extra) }) + (board.extras_hidden ? " " + t(HIDDEN) : ""));
  return notes;
}
// Before the results are final, or when nobody finished a single day.
function finish(order, me) {
  const title = board.final ? t("Nobody finished a day in {month}", { month: monthName(board.challenge.start) }) : t("Final results are close");
  return `<div class="winner"><h1>${title}</h1>${resultNotes(order, me).map(n => `<p>${n}</p>`).join("")}</div>`;
}

// ---------- The podium ----------
// Third place first, then second, then the winner. Each phone remembers how far its player got.
const podiumKey = () => `pushups.podium.${board.challenge.start}.${board.me}`;
let podiumMemory = {}, podiumNew = 0, podiumFile = null;
const revealed = () => { try { return Number(localStorage.getItem(podiumKey())) || podiumMemory[podiumKey()] || 0; } catch { return podiumMemory[podiumKey()] || 0; } };
const dayCount = n => n === 1 ? t("1 day") : t("{n} days", { n });
const CROWN = "M4 34 1 9l15 11L30 2l14 18L59 9l-3 25z";
// The same pieces every time, so they don't jump when the screen is drawn again: [across, down, turn, color], all from 0 to 1.
const CONFETTI = (() => { let x = 11; const r = () => (x = x * 16807 % 2147483647) / 2147483647; return Array.from({ length: 50 }, (_, i) => i % 3 ? [r(), r() * .36, r(), r()] : [r() * .07 + (i % 2 ? .93 : 0), r(), r(), r()]); })();      // above the names or beside them, never behind
const PAPER = ["#d7ff00", "#fff", "#35b8ff", "#ff5a36"];
function podium(order, me) {
  const steps = places(order); if (!board.final || !steps.length) return "";
  const open = Math.min(revealed(), steps.length), done = open === steps.length, next = steps[steps.length - 1 - open];
  const step = ({ rank, who }, i) => {
    const up = i >= steps.length - open, more = who.length - 3;
    return `<div class="step s${rank}${up && podiumNew === rank ? " new" : ""}">${!up ? `<span class="mystery" aria-label="${t("Not revealed yet")}">?</span>`
      : `${rank === 1 ? `<svg class="crown" viewBox="0 0 60 38" aria-hidden="true"><path d="${CROWN}"/></svg>` : ""}<span class="faces${who.length > 1 ? " many" : ""}">${who.slice(0, 3).map(p => face(p, 100)).join("")}</span>${who.slice(0, 3).map(p => `<b>${esc(p.name)}</b>`).join("")}${more > 0 ? `<b>+${more}</b>` : ""}<small>${dayCount(who[0].done)}</small>`}<div class="block">${rank}</div></div>`;
  };
  const shown = steps.map(step);
  return `<div class="podium"><i class="beam"></i><i class="beam"></i><i class="beam"></i>
    ${done ? `<div class="paper${podiumNew ? " falling" : ""}" aria-hidden="true">${CONFETTI.map(([x, y, turn, c]) => `<i style="left:${(x * 100).toFixed(1)}%;top:${(y * 100).toFixed(1)}%;--turn:${Math.round(turn * 360)}deg;--wait:${(c * .9).toFixed(2)}s;background:${PAPER[Math.floor(c * 4)]}"></i>`).join("")}</div>` : ""}
    <h1>${t("{month} winners", { month: `<em>${monthName(board.challenge.start)}</em>` })}</h1>
    <div class="stand" style="--cols:${steps.length}">${[1, 0, 2].map(i => shown[steps.findIndex(s => s.rank === i + 1)] || "").join("")}</div></div>
    ${done ? `<button class="solid" id="sharewin">${t("Share the results")}</button><div class="notes">${resultNotes(order, me).map(n => `<p>${n}</p>`).join("")}</div>`
      : `<button class="solid" id="reveal">${t(next.rank === 1 ? next.who.length > 1 ? "Reveal the winners" : "Reveal the winner" : next.rank === 2 ? "Reveal 2nd place" : "Reveal 3rd place")}</button>`}`;
}
function reveal() {
  const steps = places(ranked()), n = Math.min(revealed() + 1, steps.length);
  podiumMemory[podiumKey()] = n; try { localStorage.setItem(podiumKey(), n); } catch {}
  podiumNew = steps[steps.length - n].rank; home(); podiumNew = 0;
  $("#reveal, #sharewin").scrollIntoView({ block: "nearest" });
  setTimeout(() => app.querySelectorAll(".step.new, .falling").forEach(x => x.classList.remove("new", "falling")), 3200);     // or they'd play again with every change of tab
  if (n < steps.length || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cv = document.body.appendChild(Object.assign(document.createElement("canvas"), { className: "sky" }));
  fireworks(cv, 8, () => cv.remove());
}
// The podium as a picture, for the phone's share menu.
async function podiumPicture() {
  if (!board?.final) return null;
  const steps = places(ranked()), key = JSON.stringify([lang, board.challenge.team, steps.map(s => s.who.map(p => [p.name, p.done, faces[p.id]?.version]))]);
  if (podiumFile?.key === key) return podiumFile.file;
  const W = 1080, H = 1350, floor = 1150, cv = document.createElement("canvas"), g = cv.getContext("2d");
  cv.width = W; cv.height = H;
  const font = (size, style = "700") => g.font = `${style} ${size}px Kanit, sans-serif`;
  await Promise.all(["italic 800 80px Kanit", "700 40px Kanit"].map(f => document.fonts.load(f, "Aaą")));
  const write = (text, x, y, size, width, color, style) => { do font(size, style); while (g.measureText(text).width > width && size-- > 20); g.fillStyle = color; g.fillText(text, x, y); };
  const glow = g.createRadialGradient(W / 2, 640, 0, W / 2, 640, 720); glow.addColorStop(0, "#4a4a4a"); glow.addColorStop(1, "#191919");
  g.fillStyle = glow; g.fillRect(0, 0, W, H); g.textAlign = "center";
  for (const x of [210, 540, 870]) { const beam = g.createLinearGradient(0, 260, 0, 1130); beam.addColorStop(0, "#ffffff38"); beam.addColorStop(1, "#ffffff00"); g.fillStyle = beam; g.beginPath(); g.moveTo(x - 35, 260); g.lineTo(x + 35, 260); g.lineTo(x + 215, 1130); g.lineTo(x - 215, 1130); g.fill(); }
  for (const [x, y, turn, c] of CONFETTI) { g.save(); g.translate(x * W, 270 + y * 760); g.rotate(turn * 6.283); g.fillStyle = PAPER[Math.floor(c * 4)]; g.fillRect(-11, -18, 22, 36); g.restore(); }
  if (board.challenge.team) write(board.challenge.team.toUpperCase(), W / 2, 125, 96, W - 100, "#d7ff00", "italic 800");
  write(t("{month} winners", { month: monthName(board.challenge.start) }).toUpperCase(), W / 2, 225, 74, W - 100, "#fff", "italic 800");
  const look = { 1: [330, "#d7ff00", "#eaff7a", 290, 190], 2: [230, "#e4e4e4", "#fff", 220, 140], 3: [165, "#8f8f8f", "#b4b4b4", 200, 125] }, wide = 320, cols = [2, 1, 3].map(r => steps.find(s => s.rank === r)).filter(Boolean);
  for (const [i, { rank, who }] of cols.entries()) {
    const [high, color, lid, size, number] = look[rank], x = W / 2 + (i - (cols.length - 1) / 2) * wide, top = floor - high, few = who.slice(0, 3), d = few.length > 1 ? size * .62 : size;
    g.fillStyle = color; g.fillRect(x - wide / 2, top, wide, high);
    g.fillStyle = lid; g.beginPath(); g.moveTo(x - wide / 2, top); g.lineTo(x - wide / 2 + 38, top - 36); g.lineTo(x + wide / 2 - 38, top - 36); g.lineTo(x + wide / 2, top); g.fill();
    write(String(rank), x - 6, top + number * .86, number, wide, "#191919", "italic 800");
    let y = top - 62; write(dayCount(who[0].done), x, y, 32, wide - 20, "#d0d0d0"); y -= 46;
    const names = few.map(p => p.name).concat(who.length > 3 ? ["+" + (who.length - 3)] : []).reverse();
    for (const name of names) { write(name, x, y, rank === 1 ? 46 : 38, wide - 20, "#fff"); y -= 48; }
    const mid = y - d / 2 + 4;
    for (const [n, p] of few.entries()) {
      const cx = x + (n - (few.length - 1) / 2) * d * .72;
      g.save(); g.beginPath(); g.arc(cx, mid, d / 2, 0, 6.283); g.fillStyle = "#5a5a5a"; g.fill(); g.clip();
      const url = faces[p.id]?.url, img = new Image(); let ok = false;
      if (url) try { img.src = url; await img.decode(); ok = true; } catch {}
      if (ok) g.drawImage(img, cx - d / 2, mid - d / 2, d, d); else write([...p.name][0].toUpperCase(), cx, mid + d * .17, d * .46, d, "#fff");
      g.restore(); g.beginPath(); g.arc(cx, mid, d / 2, 0, 6.283); g.lineWidth = 11; g.strokeStyle = color; g.stroke();
    }
    if (rank === 1) { g.save(); g.translate(x - 75, mid - d / 2 - 82); g.scale(2.5, 2.5); const c = new Path2D(CROWN); g.fillStyle = "#ffd33d"; g.fill(c); g.lineWidth = 2.5; g.lineJoin = "round"; g.strokeStyle = "#191919"; g.stroke(c); g.restore(); }
  }
  g.fillStyle = "#191919"; g.fillRect(0, floor, W, H - floor);
  write(t("100 push-ups a day"), W / 2, floor + 118, 60, W - 100, "#d7ff00", "italic 800");
  const file = new File([await toJpeg(cv)], `podium-${board.challenge.start.slice(0, 7)}.jpg`, { type: "image/jpeg" });
  podiumFile = { key, file }; return file;
}
async function sharePodium(e) {
  const b = e.currentTarget; b.disabled = true;
  try { await sendFiles([await podiumPicture()]); } catch { toast(t("Something went wrong. Try again.")); } finally { b.disabled = false; }
}

// ---------- Logging ----------
let pending = null;    // kept after a failed send, so trying again can't count twice. Only good for the same player, day and size.
async function change(fn, args, done) {
  if (busy) return false;
  busy = true; app.querySelectorAll(".plates button, .undo button, #rest").forEach(b => b.disabled = true);
  try { accept(await call(fn, { p_token: store.get(), ...args })); if (done) toast(done); return true; }
  catch (e) { if (e.code === "cheat" || e.code === "blocked") openCheat(e, args.p_reps); else handle(e); if (e.code === "undo" || e.code === "frozen" || e.code === "blocked") setTimeout(() => refresh(true)); return e.code; }
  finally { busy = false; if (board) home(); }
}
let loggedAt = 0;
async function log(reps) {
  if (Date.now() - loggedAt < 1000) return;      // an accidental double tap, not a second set
  if (!pending || pending.reps !== reps || pending.day !== board.today || pending.token !== store.get()) pending = { id: crypto.randomUUID(), reps, day: board.today, token: store.get() };
  const me = () => sum(board.players.find(p => p.id === board.me).sets), was = me();
  const r = await change("log_set", { p_id: pending.id, p_reps: reps });
  if (r !== "network" && r !== "server" && r !== "stale" && r !== false) pending = null;
  if (r === true) { loggedAt = Date.now(); Athlete.reps(3); }
  if (r !== true || !board) return;
  const goal = board.challenge.goal, now = me(), passed = n => was < n && now >= n;
  if (passed(goal)) cheer(goal, "You accomplished your daily goal!", 6);
  else if (passed(goal / 2)) cheer(goal / 2, "You're halfway there!", 3);
  else if (!was) cheer(now, "You completed your first set of the day!", 3);
}

// Fireworks and a message, for the first set of the day, half of the day's push-ups and all of them. A tap closes it, and so does waiting.
const cheerBox = document.body.appendChild(Object.assign(document.createElement("div"), { id: "cheer" }));
cheerBox.setAttribute("role", "status");
let cheerTimer;
const endCheer = () => { clearTimeout(cheerTimer); cheerBox.innerHTML = ""; };
cheerBox.onclick = endCheer;
function cheer(n, text, rockets) {
  endCheer();
  cheerBox.innerHTML = `<canvas aria-hidden="true"></canvas><div><b>${num(n)}</b><h2>${t("Congratulations!")}</h2><p>${t(text)}</p></div>`;
  cheerTimer = setTimeout(endCheer, 2500 + rockets * 400);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;   // the message is enough
  fireworks($("canvas", cheerBox), rockets);
}
function fireworks(cv, rockets, over) {
  const g = cv.getContext("2d"), w = innerWidth, h = innerHeight, k = Math.min(devicePixelRatio || 1, 2);
  cv.width = w * k; cv.height = h * k; g.scale(k, k);
  const colors = ["#d7ff00", "#fff", "#3ea6ff", "#ff5a36"], sparks = [];
  let sent = 0, start, last;
  const burst = () => {
    const x = w * (sent % 2 ? .62 + Math.random() * .25 : .13 + Math.random() * .25), y = h * (.12 + Math.random() * .2), color = colors[sent % colors.length];
    for (let i = 0; i < 60; i++) { const a = Math.random() * 6.283, v = 60 + Math.random() * 200; sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, color: i % 5 ? color : "#fff" }); }
  };
  const frame = now => {
    if (!cv.isConnected) return;
    start ??= now; const dt = Math.min(.05, (now - (last ?? now)) / 1000); last = now;
    while (sent < rockets && now - start >= sent * 420) { burst(); sent++; }
    g.clearRect(0, 0, w, h); g.lineWidth = 3; g.lineCap = "round";
    for (let i = sparks.length; i--;) {
      const s = sparks[i]; s.life -= dt / 1.4;
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      s.vx *= 1 - 1.4 * dt; s.vy = s.vy * (1 - 1.4 * dt) + 130 * dt; s.x += s.vx * dt; s.y += s.vy * dt;
      g.globalAlpha = s.life; g.strokeStyle = s.color; g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(s.x - s.vx * .05, s.y - s.vy * .05); g.stroke();
    }
    g.globalAlpha = 1;
    if (sent < rockets || sparks.length) requestAnimationFrame(frame); else over?.();
  };
  requestAnimationFrame(frame);
}

// ---------- The Wall ----------
// Results post themselves (the database works them out); people react, comment and write their own.
const newWall = () => ({ items: null, pinned: null, pinOpen: false, more: false, post: null, comments: null, text: "", reply: "", edit: "", editing: null, to: null, hit: null, opening: null, menu: null, at: 0, unread: 0, edits: 0, held: false, sending: false, failed: false, back: 0, retry: null });
let wall = newWall();
const LIKES = [["clap", "👏", "Clap"], ["fire", "🔥", "Fire"], ["strong", "💪", "Strong"], ["laugh", "😂", "Funny"]];
const writing = () => document.activeElement?.matches("#thewall textarea");
const canWrite = () => !board.challenge.frozen && !board.players.find(p => p.id === board.me).cheater;
function drawUnread() {
  const b = $("#unread"); if (!b) return;
  b.textContent = !wall.unread ? "" : wall.unread > 9 ? "9+" : wall.unread;
  b.setAttribute("aria-label", wall.unread ? t("New messages: {n}", { n: wall.unread }) : "");
}
const wallTime = at => {
  const d = new Date(at), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()), ago = Math.round((day(new Date()) - day(d)) / 864e5);
  return `${ago < 1 ? t("Today") : ago === 1 ? t("Yesterday") : d.toLocaleDateString(lang, { day: "numeric", month: "long" })}, ${d.toLocaleTimeString(lang, { hour: "numeric", minute: "2-digit" })}`;
};
const wallFace = (x, size) => face(board.players.find(p => p.id === x.player) || { id: x.player, name: x.name }, size);
const mayEdit = x => canWrite() && x.player === board.me;
// Three dots, for whoever may change or delete this message
const PIN = `<svg class="pin" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3h8l-1 7 3.500 4h-13L9 10z"/><path d="M12 14v7"/></svg>`;
const pinnedBy = () => board.pin.by ? t("Pinned by {name}", { name: esc(board.pin.by) }) : t("Pinned");
function pinSeen() {
  if (!board.pin?.fresh) return;
  board.pin.fresh = false; version++; $("#pinbar")?.remove();
  call("wall_pin_seen", { p_token: store.get(), p_item: board.pin.item }).catch(() => {});      // if it fails, the strip just comes back
}
const wallDots = (x, id, post) => mayDelete(x) ? `<button class="dots" data-menu="${esc(id)}" data-pin="${post && board.players.find(p => p.id === board.me).organizer ? board.pin?.item === x.id ? "off" : "on" : ""}" data-own="${mayEdit(x) ? 1 : ""}" aria-haspopup="menu" aria-expanded="${wall.menu === id}" aria-label="${t("Options")}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>` : "";
const mayDelete = x => canWrite() && (x.player === board.me || board.players.find(p => p.id === board.me).organizer);
// A pinned post in the list shows three lines, and the rest when it's opened.
function wallItem(x, alone) {
  const pinned = board.pin?.item === x.id, short = pinned && !alone && !wall.pinOpen && wall.editing !== x.id.slice(2);
  const done = t("{goal} done", { goal: board.challenge.goal });
  const id = x.id.slice(2), says = x.kind === "post" && wall.editing === id ? wallBox("edit", "Edit your message", "Save") : x.kind === "post" ? `<p class="text${short ? " short" : ""}">${esc(x.text)}</p>`
    : `<div class="news${x.kind === "rest" ? " rested" : ""}">${[x.kind === "rest" ? t("Taking a rest day") : done, x.first && t("First one of the day!"), x.streak && t("{n} days in a row", { n: x.streak })].filter(Boolean).map((a, i) => i ? `<small>${a}</small>` : a).join("")}</div>`;
  return `<article data-item="${esc(x.id)}"${pinned ? ` class="pinned"` : ""}>${pinned ? `<div class="pin-top">${PIN}${pinnedBy()}</div>` : ""}<div class="by">${wallFace(x, 44)}<div><b>${esc(x.name)}</b><small>${wallTime(x.at)}${x.edited ? ` (${t("edited")})` : ""}</small></div>${x.kind === "post" && wall.editing !== id ? wallDots(x, id, true) : ""}</div>${says}
    ${short ? `<button class="unfold" data-unfold="1" aria-expanded="false"><span>${t("Show more")}</span>${x.fresh ? `<i aria-label="${t("New")}"></i>` : ""}</button></article>` : `<div class="likes">${LIKES.map(([k, icon, name]) => `<button data-like="${k}" aria-pressed="${x.mine.includes(k)}" aria-label="${t(name)}${x.likes[k] ? ": " + x.likes[k] : ""}" ${canWrite() ? "" : "disabled"}>${icon}${x.likes[k] ? `<span>${x.likes[k]}</span>` : ""}</button>`).join("")}</div>${alone ? "" : `${x.comments ? `<button class="link talk" data-open>${x.comments === 1 ? t("1 comment") : t("{n} comments", { n: x.comments })}${x.fresh ? `<i aria-label="${t("New")}"></i>` : ""}</button>` : ""}${canWrite() ? `<div class="reply-to">${face(board.players.find(p => p.id === board.me), 34)}<button data-open="write">${t("Write a comment…")}</button></div>` : ""}${pinned && wall.pinOpen ? `<button class="unfold" data-unfold="" aria-expanded="true">${t("Show less")}</button>` : ""}`}</article>`}`;
}
const WALL_MAX = 600;      // the database has the same limit
// Whom the comment answers, above the box
function drawTo() {
  const box = $("#replyto"); if (!box) return;
  box.innerHTML = wall.to ? `<span><b>${t("Replying to {name}", { name: esc(wall.to.name) })}</b><span>${esc(wall.to.text)}</span></span><button aria-label="${t("Cancel")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : "";
  if (wall.to) { const b = $("button", box); b.onpointerdown = b.onmousedown = e => e.preventDefault(); b.onclick = () => { wall.to = null; drawTo(); }; }
}
const quote = r => `<span class="quote"><b>${r.player === board.me ? t("You") : esc(r.name)}</b><span>${esc(r.text)}</span></span>`;
const wallBox = (key, hint, button) => canWrite() ? `<div class="say ${{ text: "big", reply: "reply", edit: "edit" }[key]}">${key === "reply" ? `<div id="replyto" role="status"></div>` : ""}${key === "edit" ? "" : face(board.players.find(p => p.id === board.me), key === "text" ? 44 : 36)}<div class="box"><textarea rows="1" maxlength="${WALL_MAX}" data-draft="${key}" placeholder="${t(hint)}" aria-label="${t(hint)}" aria-describedby="left-${key}">${esc(wall[key])}</textarea>
    <div class="send"><span id="left-${key}"></span>${key === "edit" ? `<button class="cancel" data-cancel>${t("Cancel")}</button>` : ""}<button data-send="${key}" aria-label="${t(button)}">${key !== "reply" ? t(button) : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.500 21 3l-5.500 18-4-7.500z"/></svg>`}</button></div></div></div>` : "";

function wireBoxes(root) {
  root.querySelectorAll("textarea").forEach(a => {
    const fit = () => {
      const left = WALL_MAX - a.value.length, note = $("span", a.nextElementSibling);
      a.style.height = ""; if (a.value) a.style.height = a.scrollHeight + "px";
      note.textContent = t("{n} left", { n: left }); note.classList.toggle("low", left <= 50);
      a.closest(".say").classList.toggle("full", !!a.value.trim());
    };
    a.oninput = () => { wall[a.dataset.draft] = a.value; fit(); };
    fit();
    a.onblur = () => setTimeout(() => { if (wall.held && !writing()) { wall.held = false; if (board && !busy) home(); } }, 400);
  });
  root.querySelectorAll("[data-send]").forEach(b => { b.onpointerdown = b.onmousedown = e => e.preventDefault(); b.onclick = () => b.dataset.send === "edit" ? saveEdit() : sendWall(b.dataset.send); });   // keeps the keyboard up
}

// The frame holds what people type, so it's only drawn when the page changes. The lists inside are drawn on every update.
function drawWall() {
  closeMenu();
  const box = $("#thewall"); if (!box) return;
  box.innerHTML = wall.post ? `<button class="link" id="wallback">${t("Back to the wall")}</button><div id="wallpost"></div><div id="wallsaid"></div>${wallBox("reply", "Write a comment…", "Send")}`
    : `${wallBox("text", "Write something to your team…", "Post")}<div id="walllist"></div>`;
  if ($("#wallback")) $("#wallback").onclick = () => { const back = wall.back; wall.post = wall.comments = wall.editing = wall.to = wall.hit = null; drawWall(); scrollTo(0, back); loadWall(); };
  wireBoxes(box); drawTo();
  fillWall();
}
function fillWall() {
  if (wall.post) {
    if (!$("#wallpost")) return;
    $("#wallpost").innerHTML = wallItem(wall.post, true);
    $("#wallsaid").innerHTML = !wall.comments ? `<p class="quiet">${t("Loading…")}</p>` : !wall.comments.length ? `<p class="quiet">${t("No comments yet.")}</p>`
      : wall.comments.map(x => wall.editing === x.id ? `<div class="said editing">${wallBox("edit", "Edit your message", "Save")}</div>` : `<div class="said${x.player === board.me ? " mine" : ""}${x.id === wall.hit ? " hit" : ""}" data-said="${esc(x.id)}">${x.player === board.me ? "" : wallFace(x, 36)}<div>${x.player === board.me ? "" : `<b>${esc(x.name)}</b>`}${x.reply ? quote(x.reply) : ""}<p>${esc(x.text)}</p><small>${wallTime(x.at)}${x.edited ? ` (${t("edited")})` : ""}${canWrite() && x.player !== board.me ? `<button class="answer" data-answer="${esc(x.id)}" aria-label="${t("Reply to {name}", { name: esc(x.name) })}">${t("Reply")}</button>` : ""}</small></div>${wallDots(x, x.id)}</div>`).join("");
  } else {
    if (!$("#walllist")) return;
    $("#walllist").innerHTML = !wall.items ? `<p class="quiet">${wall.failed ? `${t("Can't reach the scoreboard. Check your connection and try again.")} <button class="link" id="wallagain">${t("Try again")}</button>` : t("Loading…")}</p>`
      : !wall.items.length && !wall.pinned ? `<p class="quiet">${t("Nothing here yet. Finish your 100 or write the first message.")}</p>`
      : [wall.pinned, ...wall.items.filter(x => x.id !== wall.pinned?.id)].filter(Boolean).map(x => wallItem(x)).join("") + (wall.more ? `<button class="outline" id="wallmore">${t("Show older")}</button>` : "");
    if ($("#wallagain")) $("#wallagain").onclick = () => { wall.failed = false; fillWall(); loadWall(); };
    if ($("#wallmore")) $("#wallmore").onclick = e => { e.target.disabled = true; loadWall(wall.items.at(-1).at); };
  }
  const brief = $("#walllist .short"), all = brief && brief.scrollHeight <= brief.clientHeight + 1;
  if (all && canWrite()) $("#walllist .unfold span").textContent = t("React or comment");
  if (all && tab === "wall" && !document.hidden) pinSeen();      // it's all there to read
  $("#thewall").querySelectorAll("[data-unfold]").forEach(b => b.onclick = () => {
    wall.pinOpen = !!b.dataset.unfold; wall.pinned.fresh = false; fillWall(); pinSeen();
    if (!wall.pinOpen) $("#walllist .pinned").scrollIntoView({ block: "nearest" });
    $("#walllist .unfold")?.focus({ preventScroll: true });
  });
  $("#thewall").querySelectorAll("[data-item]").forEach(a => {
    const x = wall.post || (wall.pinned?.id === a.dataset.item ? wall.pinned : wall.items.find(i => i.id === a.dataset.item));
    a.querySelectorAll("[data-like]").forEach(b => b.onclick = () => like(x, b.dataset.like));
    a.querySelectorAll("[data-open]").forEach(b => b.onclick = () => {
      wall.back = scrollY; x.fresh = false; wall.post = x; wall.comments = wall.editing = wall.to = wall.hit = null; wall.reply = ""; wall.retry = null;
      drawWall(); scrollTo(0, 0);
      if (b.dataset.open) $("[data-draft=reply]").focus();      // phones only open the keyboard straight after a tap
      loadWall().then(() => { if (b.dataset.open && wall.post?.id === x.id) $("#wallsaid").lastElementChild?.scrollIntoView({ block: "center" }); });
    });
  });
  for (const id of ["#wallpost", "#wallsaid", "#walllist"]) if ($(id)) wireBoxes($(id));
  $("#thewall").querySelectorAll("[data-menu]").forEach(b => b.onclick = () => wall.menu === b.dataset.menu ? closeMenu() : openWallMenu(b));
  $("#thewall").querySelectorAll("[data-answer]").forEach(b => { b.onpointerdown = b.onmousedown = e => e.preventDefault(); b.onclick = () => {
    wall.to = wall.comments.find(x => x.id === b.dataset.answer); drawTo(); $("[data-draft=reply]").focus();      // phones only open the keyboard straight after a tap
  }; });
  if ($("[data-cancel]")) $("[data-cancel]").onclick = stopEdit;
}
// Takes in an answer from the database. Posts further down that were already loaded stay.
function takeWall(r, older) {
  if (r.item) { wall.post = r.item; wall.comments = r.comments; const i = wall.items?.findIndex(x => x.id === r.item.id); if (i >= 0) wall.items[i] = { ...r.item, fresh: false }; if (wall.pinned?.id === r.item.id) wall.pinned = { ...r.item, fresh: false }; }
  else {
    const fresh = new Set((wall.items || []).filter(x => x.fresh).map(x => x.id));       // stays marked until it's opened
    r.items.forEach(x => x.fresh ||= fresh.has(x.id));
    if (r.pinned && r.pinned.id === wall.pinned?.id) r.pinned.fresh ||= wall.pinned.fresh;
    wall.pinned = r.pinned || null; board.pin = r.pin || null;
    if (older) { const have = new Set(wall.items.map(x => x.id)); wall.items.push(...r.items.filter(x => !have.has(x.id))); wall.more = r.more; }
    else {
      const last = r.items.at(-1)?.at, tail = r.more ? (wall.items || []).filter(x => x.at < last) : [];
      if (!tail.length) wall.more = r.more;
      wall.items = [...r.items, ...tail]; wall.unread = 0; drawUnread();
    }
  }
  wall.failed = false; fillWall();
}
async function loadWall(before = null) {
  const mine = wall, edits = wall.edits, post = wall.post?.id; wall.at = Date.now();
  if (wall.editing) return;       // the lists stay still while somebody is changing a message in them
  try {
    const r = await (post ? call("get_wall_post", { p_token: store.get(), p_item: post }) : call("get_wall", { p_token: store.get(), p_before: before }));
    if (mine !== wall || wall.editing || edits !== wall.edits || post !== wall.post?.id) return;       // something changed meanwhile
    takeWall(r, before);
  } catch (e) {
    if (mine !== wall || e.code === "stale") return;
    if (e.code === "session") handle(e);
    else if (e.code === "gone") { if (post === wall.post?.id) { wall.items = wall.items?.filter(x => x.id !== post); wall.post = null; drawWall(); toast(e.message); } }
    else if (!wall.items && !post) { wall.failed = true; fillWall(); }
    else if (before || post && !wall.comments) { toast(e.message); fillWall(); }
  }
}
// From a notification: straight to the post, with the comment outlined.
async function openPost(item, comment) {
  wall.opening = { item, comment };
  if (!board) return;                                  // home() comes back to it once the scores are in
  const mine = wall, now = wall.opening;
  if (sheet.open && !locked) sheet.close();
  if (writing()) document.activeElement.blur();
  showTab("wall");
  try {
    const r = await call("get_wall_post", { p_token: store.get(), p_item: item });
    if (mine !== wall || now !== wall.opening || tab !== "wall" || wall.post) return;
    wall.edits++; wall.back = 0; wall.comments = wall.editing = wall.to = wall.retry = null; wall.reply = ""; wall.hit = comment; wall.post = r.item;
    drawWall(); takeWall(r); if (item === board.pin?.item) pinSeen();
    $(`[data-said="${comment}"]`)?.scrollIntoView({ block: "center" });
  } catch (e) { if (mine === wall && now === wall.opening) { wall.opening = null; handle(e); if (board && tab === "wall" && !wall.post) loadWall(); } }
  finally { if (now === wall.opening) wall.opening = null; }
}
async function like(x, kind) {
  const on = !x.mine.includes(kind), mine = wall; wall.edits++;
  x.mine = on ? [...x.mine, kind] : x.mine.filter(k => k !== kind);
  x.likes = { ...x.likes, [kind]: Math.max(0, (x.likes[kind] || 0) + (on ? 1 : -1)) };
  fillWall(); $(`[data-item="${x.id}"] [data-like=${kind}]`)?.focus({ preventScroll: true });
  try { await call("wall_react", { p_token: store.get(), p_item: x.id, p_kind: kind, p_on: on }); }
  catch (e) { if (mine === wall) { handle(e); if (board) loadWall(); } }
}
async function sendWall(key) {
  const text = wall[key].trim(), mine = wall, item = key === "reply" ? wall.post.id : null, to = item && wall.to?.id || null, button = $(`[data-send=${key}]`);
  if (!text || wall.sending) return $(`[data-draft=${key}]`).focus();
  if (wall.retry?.text !== text || wall.retry.item !== item || wall.retry.to !== to) wall.retry = { id: crypto.randomUUID(), text, item, to };      // the same text again is a retry
  wall.sending = true; wall.edits++; button.disabled = true;
  try {
    const r = await call("wall_write", { p_token: store.get(), p_id: wall.retry.id, p_text: text, p_item: item, p_reply: to });
    if (mine !== wall) return;
    wall.retry = null; wall.edits++; wall[key] = "";
    if (item !== (wall.post?.id ?? null)) return loadWall();
    if (item) { wall.to = wall.hit = null; drawTo(); }
    const a = $(`[data-draft=${key}]`); if (a) { a.value = ""; a.oninput(); a.blur(); }
    takeWall(r);
    if (item) $("#wallsaid").lastElementChild?.scrollIntoView({ block: "center" });
  } catch (e) { if (mine === wall) handle(e); }
  finally { mine.sending = false; if (button) button.disabled = false; }
}
function openWallMenu(b) {
  closeMenu();
  const id = b.dataset.menu, box = document.body.appendChild(document.createElement("div"));
  box.className = "pop"; box.setAttribute("role", "menu");
  box.innerHTML = `${b.dataset.pin ? `<button role="menuitem" data-dopin>${PIN}${t(b.dataset.pin === "on" ? "Pin to top" : "Unpin")}</button>` : ""}${b.dataset.own ? `<button role="menuitem" data-edit><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4.500L16.500 4 20 7.500 8.500 19z"/></svg>${t("Edit")}</button>` : ""}<button role="menuitem" data-delete><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.500 6.500h15M9.500 6V4h5v2M6.500 6.500l1 13.500h9l1-13.500M10.500 10.500v6M13.500 10.500v6"/></svg>${t("Delete")}</button>`;
  const at = b.getBoundingClientRect(), up = at.bottom + box.offsetHeight + 80 > innerHeight;      // opens upwards near the tabs
  box.style.top = scrollY + (up ? at.top - box.offsetHeight - 5 : at.bottom + 5) + "px";
  box.style.left = Math.min(Math.max(12, at.left > innerWidth / 2 ? at.right - box.offsetWidth : at.left), innerWidth - box.offsetWidth - 12) + "px";
  wall.menu = id; b.setAttribute("aria-expanded", "true");
  if ($("[data-dopin]", box)) $("[data-dopin]", box).onclick = () => { closeMenu(); b.dataset.pin === "on" ? askPin(id) : pinPost(id, false); };
  if ($("[data-edit]", box)) $("[data-edit]", box).onclick = () => { closeMenu(); startEdit(id); };
  $("[data-delete]", box).onclick = () => { closeMenu(); unpost(id); };
  $("button", box).focus({ preventScroll: true });
}
function askPin(id) {
  open(t("Pin this post for everyone?"), `<p>${t("It stays at the top of the Wall until you unpin it.")}${board.pin ? " " + t("It replaces the post that's pinned now.") : ""}</p>
    <label class="pot-choice" style="margin-top:16px"><input type="checkbox" id="pintell"><span><b>${t("Notify everyone")}</b><small>${t("Sends a notification to teammates who have them turned on. Between 10 p.m. and 6 a.m. it waits until morning.")}</small></span></label>
    <div class="ask"><button class="solid" id="pinyes">${t("Pin to top")}</button><button class="outline" id="pinno">${t("Cancel")}</button></div>`);
  $("#pinno").onclick = () => sheet.close();
  $("#pinyes").onclick = async () => {
    const b = $("#pinyes"); b.disabled = true;
    if (await pinPost(id, true, $("#pintell").checked)) sheet.close(); else if (b.isConnected) b.disabled = false;
  };
}
async function pinPost(id, on, tell = false) {
  const mine = wall; wall.edits++;
  try {
    const r = await call("wall_pin", { p_token: store.get(), p_id: id, p_on: on, p_notify: tell });
    if (mine !== wall) return true;
    wall.edits++; version++; wall.pinOpen = false; takeWall(r);      // a score answer from before this would bring the old one back
    if (wall.post) loadWall(); else if (on) scrollTo(0, 0);
    toast(t(on ? "Pinned for everyone" : "Unpinned")); return true;
  } catch (e) { if (mine === wall) handle(e); }
}
function closeMenu(back) {
  const b = wall.menu && $(`[data-menu="${wall.menu}"]`);
  $(".pop")?.remove(); wall.menu = null;
  if (b) { b.setAttribute("aria-expanded", "false"); if (back) b.focus({ preventScroll: true }); }
}
document.addEventListener("click", e => {       // a tap elsewhere only closes the menu, it doesn't press what's underneath
  if (!wall.menu || e.target.closest(".pop, .tabs, [data-menu]")) return;
  e.preventDefault(); e.stopPropagation(); closeMenu();
}, true);
document.addEventListener("keydown", e => { if (wall.menu && e.key === "Escape") closeMenu(true); });
function startEdit(id) {
  const x = wall.comments?.find(c => c.id === id) || [wall.post, wall.pinned, ...wall.items || []].find(i => i?.id === "p:" + id);
  if (!x) return loadWall();
  wall.editing = id; wall.edit = x.text; fillWall();
  const a = $("[data-draft=edit]"); a.focus(); a.setSelectionRange(a.value.length, a.value.length);
}
function stopEdit() { wall.editing = null; wall.edit = ""; fillWall(); loadWall(); }
async function saveEdit() {
  const text = wall.edit.trim(), mine = wall, button = $("[data-send=edit]");
  if (!text || wall.sending) return $("[data-draft=edit]").focus();
  wall.sending = true; wall.edits++; button.disabled = true;
  try {
    await call("wall_edit", { p_token: store.get(), p_id: wall.editing, p_text: text });
    if (mine !== wall) return;
    const id = wall.editing, old = [wall.post, wall.pinned, ...wall.items || [], ...wall.comments || []].filter(x => x && (x.id === id || x.id === "p:" + id));
    old.forEach(x => { x.text = text; x.edited = true; });
    wall.edits++; stopEdit();
  } catch (e) { if (mine === wall) { handle(e); if (e.code === "gone") stopEdit(); } }
  finally { mine.sending = false; if (button) button.disabled = false; }
}
async function unpost(id) {
  if (!confirm(t("Delete this message? This can't be undone."))) return;
  const mine = wall; wall.edits++;
  try {
    await call("wall_delete", { p_token: store.get(), p_id: id });
    if (mine !== wall) return;
    wall.edits++; wall.items = wall.items?.filter(x => x.id !== "p:" + id);
    if (board.pin?.item === "p:" + id) wall.pinned = board.pin = null;
    if (wall.post?.id === "p:" + id) { wall.post = null; drawWall(); }
    toast(t("Deleted")); loadWall();
  } catch (e) { if (mine === wall) handle(e); }
}

// ---------- Reminders ----------
// Phone notifications at 6 a.m. and 8 p.m., and when somebody answers on the Wall. Each phone has to turn them on itself.
const ios = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
let reminders = null, reminding = false, asking = false;    // { key, morning, evening, replies } for this phone
const reminded = r => !!(r && (r.morning || r.evening || r.replies));
const phonePush = async () => canPush ? (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) || null : null;

async function loadReminders() {
  if (!canPush || !store.get()) return;
  const token = store.get();
  try {
    const sub = Notification.permission === "granted" ? await phonePush() : null;
    const r = await call("get_reminders", { p_token: token, p_endpoint: sub?.endpoint ?? null, p_lang: lang });
    if (token !== store.get() || reminding) return;
    const changed = !reminders || r.morning !== reminders.morning || r.evening !== reminders.evening || r.replies !== reminders.replies;
    reminders = r;
    if (changed && reminded(r) && board && !busy) home();
  } catch {}
}

function remindersBox(after) {
  const on = reminded(reminders), off = reminding ? "disabled" : "";
  const pick = (kind, title, note) => `<label class="pot-choice"><input type="checkbox" data-remind="${kind}" ${reminders[kind] ? "checked" : ""} ${off}><span><b>${title}</b><small>${note}</small></span></label>`;
  return `<div class="reminders">${on
    ? `${after ? "" : `${pick("morning", t("6 a.m."), t("Every morning of the challenge."))}${pick("evening", t("8 p.m."), t("Only if you haven't finished your 100."))}`}${pick("replies", t("Replies and comments"), t("When someone replies to you or comments on your post. Never between 10 p.m. and 6 a.m."))}`
    : `<button class="outline" id="remind" ${off}>${t("Turn on notifications")}</button><p class="quiet">${after ? "" : t("A notification at 6 a.m., and another at 8 p.m. if you haven't finished your 100.") + " "}${t("You'll also hear when someone replies to you or comments on your post.")}</p>`}</div>`;
}

async function setReminders(morning, evening, replies) {
  const any = morning || evening || replies;
  if (reminding) return;
  if (!canPush) return remindersHelp();
  // Phones only allow this question straight after a tap, so it comes first.
  asking = true;
  const allowed = any ? await Notification.requestPermission().finally(() => asking = false) : "granted";
  asking = false;
  if (allowed !== "granted") { if (allowed === "denied") remindersHelp(true); return; }
  reminding = true; home();
  let made = null;
  try {
    const first = !reminded(reminders);
    let sub = await phonePush();
    if (!sub && any) {
      if (!reminders?.key) reminders = await call("get_reminders", { p_token: store.get() });
      if (!reminders.key) throw {};
      await navigator.serviceWorker.register("sw.js");
      const ready = await navigator.serviceWorker.ready;
      const key = Uint8Array.from(atob(reminders.key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
      const subscribe = () => ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      // Sometimes the browser's own notification service is just slow to answer, so try twice.
      try { sub = made = await subscribe(); }
      catch { await new Promise(r => setTimeout(r, 1500)); try { sub = made = await subscribe(); } catch { throw { code: "service" }; } }
    }
    if (sub) {
      const { endpoint, keys } = sub.toJSON();
      reminders = await call("set_reminders", { p_token: store.get(), p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth, p_morning: morning, p_evening: evening, p_replies: replies, p_lang: lang });
      if (!any) await sub.unsubscribe();
    }
    toast(t(!any ? "Notifications are off" : first ? "Notifications are on. A test one is on its way." : "Notifications saved"));
  } catch (e) {
    made?.unsubscribe().catch(() => {});
    if (e.code === "service") remindersHelp("service");
    else handle(typeof e.code === "string" ? e : { message: t("This phone couldn't turn on notifications. Try again.") });   // browser errors have number codes
  } finally { reminding = false; if (board) home(); }
}

// The questions a player gets after signing in, one at a time.
let welcoming = false;
async function welcome(signedIn, started) {
  if (welcoming) return;
  welcoming = true;
  try {
    await askPot();
    if (started && board) openAdmin();
    await sheetClosed();
    await askInstall(signedIn);
    await loadReminders(); askReminders(signedIn);
    await loadPhotos(); askPhotos();
  } finally { welcoming = false; }
}

async function sheetClosed() {
  while (sheet.open) await new Promise(done => sheet.addEventListener("close", () => setTimeout(done, 300), { once: true }));
}

// ---------- Install ----------
// Android browsers hand over an event that opens their own install window. iPhones have none, so they get the steps.
let installer = null;
const installed = () => navigator.standalone || matchMedia("(display-mode: standalone)").matches;
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installer = e; });
addEventListener("appinstalled", () => installer = null);
const canInstall = () => !installed() && (ios || !!installer);

// Asks after signing up or signing in, and once on phones that were already signed in.
async function askInstall(signedIn) {
  if (!board || !canInstall() || !(ios || /Android/i.test(navigator.userAgent))) return;
  try { if (!signedIn && localStorage.getItem("pushups.asked.install")) return; localStorage.setItem("pushups.asked.install", "1"); } catch { if (!signedIn) return; }
  openInstall();
  await sheetClosed();
}

function openInstall() {
  const me = board.players.find(p => p.id === board.me);
  const share = `<svg class="share-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M8 6.500 12 2.500l4 4M8 10H5.500v11h13V10H16" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
  open(t("Put the app on your phone"), `<div class="install"><img src="icons/icon-192.png" alt="" width="76" height="76"><p>${t("It opens full screen with one tap, like any other app. No app store needed.")}</p></div>
    ${ios ? `<p class="banner"><b>${t("On iPhone, you need this for reminders and before and after photos.")}</b></p>
    <ol class="steps"><li>${t("In Safari, tap Share {icon}. If you don't see it, tap the three dots first.", { icon: share })}</li><li>${t("Choose Add to Home Screen, then Add.")}</li><li>${t("Open the app from its new icon and sign in as {name}.", { name: `<b>${esc(me.name)}</b>` })}</li></ol>
    <div class="ask"><button class="solid" id="later">${t("Got it")}</button></div>
    <p class="quiet">${t("Did you open this from a chat app? Open the link in Safari first.")}</p>`
    : `<div class="ask"><button class="solid" id="install">${t("Install the app")}</button><button class="outline" id="later">${t("Not now")}</button></div>`}`);
  sheet.scrollTop = 0;
  $("#later").onclick = () => sheet.close();
  if ($("#install")) $("#install").onclick = async () => {
    const ask = installer; installer = null;       // the browser lets each event be used once
    try { await ask.prompt(); await ask.userChoice; } catch {}
    sheet.close();
  };
}

// The money pot is offered once. The panel stays until it's answered, and the database keeps the answer.
let locked = false;
function askPot() {
  return new Promise(done => {
    if (!board?.pot_offer) return done();
    const n = { money: money(board.challenge.stake) };
    open(t("Do you have balls of steel? Prove it!"), `<p class="pot-pitch">${t("Put {money} on yourself. At the end of the challenge, the best player in the pot takes it all.", n)}</p>
      <p class="banner"><b>${t("This is your only chance to join.")}</b>${t("Say no and you won't get another one. Say yes and there's no backing out.")}</p>
      <p style="margin-top:14px">${t("Why now? Because sometimes you have to make quick decisions for the best gains and results.")}</p>
      <details class="pot-rules"><summary>${t("How to win the pot")}</summary>${potRules()}</details>
      <p class="error" role="alert"></p>
      <div class="ask"><button class="solid" id="potyes">${t("I'm in for {money}", n)}</button><button class="outline" id="potno">${t("No, I'll pass")}</button></div>
      <p class="quiet">${t("It's optional, and you can play without it. The app only keeps track. You pay and settle up between yourselves.")}</p>`);
    $("#close").remove(); sheet.scrollTop = 0; locked = true;
    $(".head h2", sheet).insertAdjacentHTML("afterbegin", `<small>${t("One Time Offer")}</small>`);
    const finish = () => { locked = false; sheet.removeEventListener("close", again); if (sheet.open) sheet.close(); done(); };
    const again = () => locked && board ? sheet.showModal() : finish();
    sheet.addEventListener("close", again);
    // Asked inside the panel, because some in-app browsers block the usual question box.
    const choices = $(".ask", sheet).innerHTML;
    const ask = () => { $("#potyes").onclick = () => sure(true); $("#potno").onclick = () => sure(false); };
    const sure = p_in => {
      $(".ask", sheet).innerHTML = `<p class="sure" role="alert"><b>${t(p_in ? "Join the pot for {money}? You can't leave it later." : "Pass on the pot? You won't be asked again.", n)}</b></p><button class="solid" id="sure">${t("Yes, I'm sure")}</button><button class="outline" id="unsure">${t("Back")}</button>`;
      $("#sure").onclick = () => answer(p_in);
      $("#unsure").onclick = () => { $(".error", sheet).textContent = ""; $(".ask", sheet).innerHTML = choices; ask(); };
      $("#sure").focus();
    };
    const answer = async p_in => {
      const buttons = sheet.querySelectorAll(".ask button"); buttons.forEach(b => b.disabled = true);
      try { accept(await call("set_pot", { p_token: store.get(), p_in })); home(); finish(); toast(t(p_in ? "You're in the pot" : "No pot for you. Now do your 100.")); }
      catch (e) {
        if (e.code === "session" || e.code === "stale") { finish(); return handle(e); }
        if (e.code === "pot") { board.pot_offer = false; finish(); toast(e.message); return refresh(true); }
        $(".error", sheet).textContent = e.message || t("Something went wrong. Try again."); buttons.forEach(b => b.disabled = false);
      }
    };
    ask();
  });
}

// Asks after every sign-in, and once on phones that were already signed in.
const ASKED = "pushups.asked";
function askReminders(signedIn) {
  if (!board || board.today > board.challenge.end) return;
  if (canPush ? !reminders?.key || reminded(reminders) || Notification.permission === "denied" : true) return;
  if (sheet.open) { asking = true; return sheet.addEventListener("close", () => setTimeout(() => { asking = false; askReminders(signedIn); }, 300), { once: true }); }
  try { if (!signedIn && localStorage.getItem(ASKED)) return; localStorage.setItem(ASKED, "1"); } catch { if (!signedIn) return; }
  open(t("Want a daily reminder?"), `<p>${t("We can send a notification to this phone at 6 a.m., and another at 8 p.m. if you haven't finished your 100.")} ${t("You'll also hear when someone replies to you or comments on your post.")}</p>
    <div class="ask"><button class="solid" id="yes">${t("Yes, remind me")}</button><button class="outline" id="later">${t("Not now")}</button></div>
    <p class="quiet">${t("You can change this any time under More.")}</p>`);
  $("#yes").onclick = () => { sheet.close(); setReminders(true, true, true); };
  $("#later").onclick = () => sheet.close();
}

function remindersHelp(blocked) {
  const steps = list => `<ol class="steps">${list.map(x => `<li>${t(x)}</li>`).join("")}</ol>`;
  if (blocked === "service") return open(t("Turn on notifications"), `<p>${t("Your browser couldn't reach the service that delivers its notifications. Try this:")}</p>
    ${steps(navigator.brave ? ["In Brave's settings, open Privacy and security.", "Turn on Use Google services for push messaging.", "Close Brave fully, open it again and turn on notifications."]
      : ["Turn off any VPN or ad blocker, and leave private browsing.", "Close the browser fully, open it again and turn on notifications.", "Still not working? Use the app in Chrome instead, or on another network."])}
    <p class="quiet">${t("Everything else in the app works without notifications.")}</p>`);
  open(t("Turn on notifications"), blocked
    ? `<p>${t("Notifications are blocked for this app. Allow them in your phone's settings, then come back and try again.")}</p>`
    : ios && !navigator.standalone
      ? `<p>${t("On iPhone, notifications only work when the app is on your Home Screen.")}</p>${steps(["In Safari, tap Share, then Add to Home Screen.", "Open the app from its new icon and sign in.", "Tap More, then Notifications. Turn them on and tap Allow."])}<p class="quiet">${t("You need iOS 16.4 or later.")}</p>`
      : ios ? `<p>${t("You need iOS 16.4 or later.")}</p>`
        : `<p>${t("This browser can't show notifications. Open the app in Chrome and turn them on there.")}</p>`);
}

// ---------- Before and after photos ----------
// Photos are kept in this phone's own storage and are never sent anywhere.
// The home screen only shows a button, so nobody sees them over a player's shoulder.
const POSES = [["front"], ["side"], ["back"]];
const poseName = p => p === "back" ? (lang === "pl" ? "Tył" : "Back") : t(p === "front" ? "Front" : "Side");    // "Back" alone is also the way back
let photos = null, photosFor = null, photoWait;    // { "before-front": { data, day }, ... } for this player
const has = when => POSES.some(([p]) => photos?.[when + "-" + p]), hasAll = when => POSES.every(([p]) => photos?.[when + "-" + p] || (when === "after" && !photos?.["before-" + p]));   // nothing to compare without a before
const photoBlob = p => new Blob([p.data], { type: "image/jpeg" });

function photoStore(mode, work) {
  return new Promise((ok, no) => {
    const req = indexedDB.open("pushups-photos", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("photos");
    req.onerror = () => no(req.error);
    req.onsuccess = () => {
      const db = req.result, tx = db.transaction("photos", mode), result = work(tx.objectStore("photos"));
      tx.oncomplete = () => { db.close(); ok(result); };
      tx.onerror = tx.onabort = () => { db.close(); no(tx.error); };
    };
  });
}

async function loadPhotos() {
  const id = board?.me;
  if (!id || photosFor === id) return;
  let found = null;
  try {
    const keys = ["before", "after"].flatMap(w => POSES.map(([p]) => w + "-" + p));
    const reqs = await photoStore("readonly", s => keys.map(k => s.get(id + "/" + k)));
    found = {}; keys.forEach((k, i) => { if (reqs[i].result) found[k] = reqs[i].result; });
  } catch {}                                       // no storage, for example in a private tab
  if (board?.me !== id) return;
  photos = found; photosFor = id;
  if (!busy) home();
}

const photosOpen = () => board.today >= board.challenge.end;      // after photos: from the last day on

function photoSection(c) {
  if (!photos || photosFor !== board.me) return "";
  const end = photosOpen();
  if (end && !has("before")) return "";
  const [text, button] = !hasAll("before") && !end ? ["Take a front, a side and a back photo now, and again at the end. See what a month of push-ups did.", "Add my before photos"]
    : !end ? ["Your before photos are saved. Come back on {day} for the after photos.", "See my photos"]
      : !hasAll("after") ? ["You made it to the end. Time to see the difference.", "Add my after photos"]
        : ["Your before and after photos are ready.", "See the difference"];
  return `<section class="band lime photo-box"><h2>${t("Before and after")}</h2><p>${t(text, { day: niceDay(c.end) })}</p>
    <button class="outline" id="photos">${t(button)}</button><p class="quiet">${t("Only you can see your photos.")}</p></section>`;
}

const privacy = () => `<p class="banner"><b>${t("Only you can see these photos.")}</b>${t("They stay on this phone and are never uploaded. Nobody else can see them, not even the organizer, unless you decide to share them at the end.")}</p>`;

// Asked once at the start, and once more when it's time for the after photos.
function askPhotos() {
  clearTimeout(photoWait);
  if (!board || !photos || photosFor !== board.me || (ios && !navigator.standalone)) return;
  const end = photosOpen();
  if (end ? !has("before") || hasAll("after") : has("before")) return;
  if (sheet.open || asking || reminding) { photoWait = setTimeout(askPhotos, 700); return; }
  const key = `pushups.asked.photos.${end ? "end" : "start"}.${board.me}`;
  try { if (localStorage.getItem(key)) return; localStorage.setItem(key, "1"); } catch { return; }
  open(t(end ? "Time for your after photos" : "Want to see the difference yourself?"), `<p>${t(end ? "Take the same photos again, front, side and back, and put them next to your first ones." : "Take three photos now, front, side and back, and three more at the end of the challenge. Then see what a month of push-ups did.")}</p>
    ${privacy()}<div class="ask"><button class="solid" id="yes">${t("Yes, add my photos")}</button><button class="outline" id="later">${t("Not now")}</button></div>
    <p class="quiet">${t("You can also do this later under Body.")}</p>`);
  $("#yes").onclick = openPhotos;
  $("#later").onclick = () => sheet.close();
}

let photoUrls = [];
const photoUrl = blob => { const u = URL.createObjectURL(blob); photoUrls.push(u); return u; };
const dropUrls = () => { photoUrls.forEach(u => URL.revokeObjectURL(u)); photoUrls = []; };
sheet.addEventListener("close", dropUrls);

function openPhotos() {
  if (ios && !navigator.standalone) return open(t("Before and after"), `<p>${t("On iPhone, add the app to your Home Screen first. Photos you add in the browser won't show up there.")}</p>
    <ol class="steps">${["In Safari, tap Share, then Add to Home Screen.", "Open the app from its new icon and sign in."].map(x => `<li>${t(x)}</li>`).join("")}</ol>`);
  dropUrls();
  const end = photosOpen(), c = board.challenge;
  const tile = (when, pose) => {
    const k = when + "-" + pose, p = photos[k], name = `${t(when === "before" ? "Before" : "After")}, ${poseName(pose)}`;
    if (!p && when === "after" && !end) return `<div class="shot locked"><span>${t("From {day}", { day: niceDay(c.end) })}</span></div>`;
    return `<div><label class="shot">${p ? `<img src="${photoUrl(photoBlob(p))}" alt="${name}">` : `<span>${t("Add photo")}</span>`}<input type="file" accept="image/*" data-shot="${k}" aria-label="${name}"></label>
      ${p ? `<small>${niceDay(p.day)}</small><button class="link danger" data-drop="${k}" aria-label="${t("Delete")}: ${name}">${t("Delete")}</button>` : ""}</div>`;
  };
  const any = has("before") || has("after"), pair = POSES.some(([p]) => photos["before-" + p] && photos["after-" + p]);
  open(t("Before and after"), `${privacy()}
    <div class="shots"><b></b><b>${t("Before")}</b><b>${t("After")}</b>${POSES.map(([p]) => `<b>${poseName(p)}</b>${tile("before", p)}${tile("after", p)}`).join("")}</div>
    <p class="quiet">${t("Use the same spot, light and pose both times. Tap a photo to replace it.")}</p>
    <p class="error" role="alert"></p>
    ${pair ? `<button class="solid" id="compare">${t("Put them side by side")}</button>` : ""}
    ${any ? `<button class="outline" id="copy">${t("Save a copy")}</button><p class="quiet">${t("If you delete the app, clear its data or change phones, these photos are gone. Save a copy to be safe.")}</p>
    <button class="link danger" id="dropall">${t("Delete all my photos")}</button>` : ""}`);
  sheet.querySelectorAll("[data-shot]").forEach(i => i.onchange = () => i.files[0] && savePhoto(i.dataset.shot, i.files[0]));
  sheet.querySelectorAll("[data-drop]").forEach(b => b.onclick = () => confirm(t("Delete this photo? This can't be undone.")) && dropPhotos([b.dataset.drop]));
  if ($("#dropall")) $("#dropall").onclick = () => confirm(t("Delete all your photos? This can't be undone.")) && dropPhotos(Object.keys(photos));
  if ($("#copy")) $("#copy").onclick = () => sendFiles(Object.entries(photos).map(([k, p]) => new File([p.data], `${k}-${p.day}.jpg`, { type: "image/jpeg" })));
  if ($("#compare")) $("#compare").onclick = openCompare;
}

async function readImage(blob) {
  const img = new Image(), url = URL.createObjectURL(blob);
  try { img.src = url; await img.decode(); return img; } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
const toJpeg = canvas => new Promise((ok, no) => canvas.toBlob(b => b ? ok(b) : no(), "image/jpeg", .86));

async function savePhoto(key, file) {
  const id = board.me, note = $(".error", sheet);
  if (note) note.textContent = "";
  try {
    // Redrawing makes it smaller and drops hidden details such as the location.
    const img = await readImage(file), k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement("canvas");
    cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
    cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
    const entry = { data: await (await toJpeg(cv)).arrayBuffer(), day: board.today };
    await photoStore("readwrite", s => { s.put(entry, id + "/" + key); });
    navigator.storage?.persist?.().catch(() => {});     // ask the phone not to tidy them away
    if (board?.me !== id) return;
    photos[key] = entry; home(); openPhotos(); toast(t("Photo saved on this phone"));
  } catch { if (note?.isConnected) note.textContent = t("That photo couldn't be saved. Try another one."); }
}

async function dropPhotos(keys) {
  const id = board.me;
  try { await photoStore("readwrite", s => { keys.forEach(k => s.delete(id + "/" + k)); }); }
  catch { return toast(t("Something went wrong. Try again.")); }
  if (board?.me !== id) return;
  keys.forEach(k => delete photos[k]); home(); openPhotos(); toast(t("Deleted"));
}

// Opens the phone's share menu, which also has Save Image. Computers download the files.
async function sendFiles(files) {
  try {
    if (navigator.canShare?.({ files })) return await navigator.share({ files });
    files.forEach(f => { const a = document.createElement("a"); a.href = photoUrl(f); a.download = f.name; a.click(); });
  } catch (e) { if (e.name !== "AbortError") toast(t("Something went wrong. Try again.")); }
}

async function openCompare() {
  const poses = POSES.filter(([p]) => photos["before-" + p] && photos["after-" + p]), W = 1080, top = 210, H = 700, gap = 12;
  const cv = document.createElement("canvas"), g = cv.getContext("2d"), w = (W - gap) / 2;
  cv.width = W; cv.height = top + poses.length * (H + gap) - gap;
  g.fillStyle = "#191919"; g.fillRect(0, 0, W, cv.height);
  g.textAlign = "center"; g.fillStyle = "#d7ff00"; g.font = "italic 800 64px Kanit, sans-serif"; g.fillText(t("100 push-ups a day"), W / 2, 88);
  g.fillStyle = "#fff"; g.font = "700 44px Kanit, sans-serif"; g.fillText(t("Before"), w / 2, 176); g.fillText(t("After"), W - w / 2, 176);
  let file;
  try {
    for (const [row, [pose]] of poses.entries()) for (const [col, when] of ["before", "after"].entries()) {
      const img = await readImage(photoBlob(photos[when + "-" + pose])), k = Math.max(w / img.naturalWidth, H / img.naturalHeight), sw = w / k, sh = H / k;
      g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, col * (w + gap), top + row * (H + gap), w, H);
    }
    file = new File([await toJpeg(cv)], "before-after.jpg", { type: "image/jpeg" });
  } catch { return toast(t("Something went wrong. Try again.")); }
  dropUrls();
  open(t("The difference"), `<img class="compare" src="${photoUrl(file)}" alt="${t("Before and after")}">
    <p class="quiet">${t("This picture is still only on your phone. If you share it, you choose who gets it.")}</p>
    <button class="solid" id="send">${t("Share this picture")}</button><button class="link" id="back">${t("Back to my photos")}</button>`);
  sheet.scrollTop = 0;
  $("#send").onclick = () => sendFiles([file]);
  $("#back").onclick = openPhotos;
}

// ---------- Pop-up panels ----------
function open(title, html, top = "") {      // top: shown in place of the plain title
  sheet.innerHTML = `<div class="head">${top ? "" : `<h2>${esc(title)}</h2>`}<button class="link" id="close">${t("Close")}</button></div>${top}${html}`;
  $("#close").onclick = () => sheet.close();
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener("click", e => { if (e.target === sheet && !locked) sheet.close(); });
sheet.addEventListener("cancel", e => { if (locked) e.preventDefault(); });

// When a player logged each set, newest day first. The database leaves out everything above 100 a day.
let setsFor = null;
async function openSets(id) {
  const p = board.players.find(x => x.id === id), c = board.challenge, ask = setsFor = {};
  if (!p) return;
  const stats = [["Place", out(p) ? "–" : p.rank], ["Days done", p.done], ["Streak", p.streak]];
  const top = `<div class="profile">${face(p, 184)}<h2>${esc(p.name)}${tag(p)}</h2>${p.today >= c.start ? `<dl>${stats.map(([a, b]) => `<div><dt>${t(a)}</dt><dd>${b}</dd></div>`).join("")}</dl>` : ""}</div>`;
  const frame = body => open(p.name, `<p class="quiet">${t("When each set was logged, in this player's own time zone. Only the first 100 a day show, so extras stay private.")}</p><div id="when" aria-live="polite">${body}</div>`, top);
  frame(`<p class="quiet">${t("Loading…")}</p>`); sheet.scrollTop = 0;
  const still = () => sheet.open && setsFor === ask && $("#when");      // the panel may have been closed or changed meanwhile
  const clock = at => new Date("2000-01-01T" + at).toLocaleTimeString(lang, { hour: "numeric", minute: "2-digit" });
  try {
    const { days } = await call("get_sets", { p_token: store.get(), p_player: id });
    if (!still()) return;
    $("#when").innerHTML = days.map(d => {
      const n = sum(d.sets), rested = d.rested && n < c.goal;
      return `<h3 class="when"><span>${d.day === p.today ? t("Today") : niceDay(d.day)}</span><span>${rested ? t("Rest day") : num(n)}${n >= c.goal ? check() : ""}</span></h3>
        ${d.sets.length ? `<ul class="when">${d.sets.map(s => `<li><span>${s.by_organizer ? t("Set by the organizer") : clock(s.at)}</span><b>${num(s.reps)}</b></li>`).join("")}</ul>` : rested ? "" : `<p class="quiet">${t("Nothing logged")}</p>`}`;
    }).join("");
  } catch (e) {
    if (e.code === "session") return handle(e);
    if (still()) $("#when").innerHTML = `<p class="error" role="alert">${esc(e.message || t("Something went wrong. Try again."))}</p>`;
  }
}

// The database refused a set logged sooner after the last one than anyone could do it.
function openCheat(e, reps) {
  const out = e.code === "blocked";
  open(t(out ? "Blocked for cheating" : "No cheating!"), out
    ? `<p class="banner cheat"><b>${t("You can't log push-ups any more.")}</b>${t("Your team now sees “Cheater” next to your name.")}</p><p>${t(board.players.find(p => p.id === board.me)?.organizer ? BLOCKED_ORGANIZER : BLOCKED_HELP)}</p><button class="solid" id="ok">${t("OK")}</button>`
    : `<p class="banner cheat"><b>${t("If you cheat, you will be banned.")}</b>${t("Push-ups you tried to add: {n}. Seconds since your last set: {s}. Nobody is that fast, so they weren't added.", { n: reps, s: e.seconds })}</p>
      <p>${e.strikes ? `<b>${t("Warning {n} of 3.", { n: e.strikes })}</b> ${t("The third time this month, you're blocked and “Cheater” appears next to your name.")}` : t("This is only practice, so it doesn't count as a warning. From the first day of the challenge, 3 of these get you blocked.")}</p>
      <h3>${t("Really did them?")}</h3><p>${t("Log everything you did as one set: tap Undo, then Other, and enter the total.")}</p><button class="solid" id="ok">${t("Got it")}</button>`);
  sheet.scrollTop = 0; $("#ok").onclick = () => sheet.close();
}
const BLOCKED_HELP = "If this is a mistake, ask your organizer to unblock you.", BLOCKED_ORGANIZER = "If this is a mistake, make someone else the organizer in Manage challenge. They can unblock you.";

function openOther() {
  open(t("Add a set"), `<form novalidate><label>${t("Push-ups")}<input name="reps" type="number" inputmode="numeric" min="1" max="100" autofocus></label><p class="error" role="alert"></p><button class="solid">${t("Add push-ups")}</button></form>`);
  onSubmit($("form", sheet), async f => {
    const reps = Number(f.reps);
    if (!Number.isInteger(reps) || reps < 1 || reps > 100) throw { message: t("Enter a number from 1 to 100. Log bigger totals as separate sets.") };
    sheet.close(); await log(reps);
  });
}

// The player loads only when asked for, and is removed on closing so the sound stops.
const VIDEO = "ZYuocE5AMgU";
function openVideo() {
  open(t("How to do a proper push-up"), `<div class="video"><iframe src="https://www.youtube-nocookie.com/embed/${VIDEO}?rel=0&playsinline=1&hl=${lang}" title="${t("How to do a proper push-up")}" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
    <p class="quiet">${t("Video by THENX, in English.")} <a href="https://www.youtube.com/watch?v=${VIDEO}" target="_blank" rel="noopener">${t("Open it on YouTube")}</a></p>`);
}
sheet.addEventListener("close", () => $("iframe", sheet)?.remove());

// Opens the phone's share menu. Where there is none, copies the invite and shows it.
async function shareInvite() {
  const c = board.challenge, link = new URL(lang === "pl" ? "pl/" : "./", location.href.split(/[?#]/)[0]) + "#invite=" + c.invite_code;   // pl/ has the Polish preview
  const month = lang === "pl" ? monthName(c.start).toLowerCase() : monthName(c.start);
  const join = board.today < c.start ? t(c.team ? "Join \"{team}\" before {day}:" : "Join me before {day}:", { team: c.team, day: niceDay(c.start) }) : t(c.team ? "Join \"{team}\" now:" : "Join now:", { team: c.team });
  const text = t("I challenge you to do 100 push-ups a day for the entire month of {month}.", { month })
    + "\n\n" + t("No gym. No excuses. Miss a day and everyone on the team sees it.")
    + "\n\n" + t("Challenge yourself! If you can't do 100 push-ups a day, start with 10.")
    + `\n\n${join} ${link}\n${t("Invite code: {code}", { code: c.invite_code })}`;
  try {
    if (navigator.share) return await navigator.share({ text });
    await navigator.clipboard.writeText(text); toast(t("Invite copied"));
  } catch (e) {
    if (e.name === "AbortError") return;
    open(t("Invite friends"), `<p style="margin-top:14px">${t("Share the app link and this code:")}</p><p class="code">${esc(c.invite_code)}</p><p class="quiet" style="overflow-wrap:anywhere;user-select:all">${esc(link)}</p>`);
  }
}

function openRules() {
  const pot = board.challenge.pot_on;
  open(t("The rules"), rulesList(pot ? [...RULES, TIMES_RULE, CHEAT_RULE, LEAVE_RULE, POT_RULE] : [...RULES, TIMES_RULE, CHEAT_RULE, LEAVE_RULE]) + (pot ? `<button class="link" id="morepot">${t("How to win the pot")}</button>` : ""));
  if (pot) $("#morepot").onclick = openPotRules;
  sheet.scrollTop = 0;
}

function openPotRules() {
  open(t("How to win the pot"), potRules());
  sheet.scrollTop = 0;
}

// Clears this player from the phone and goes back to the front page.
function forget() {
  tab = "today"; view = "table"; remindersOpen = false; closeMenu(); wall = newWall();
  store.set(null); board = null; reminders = null; photos = photosFor = null; dropFaces(); version++; shown = 0; sheet.close(); landing(); scrollTo(0, 0);
}

// Codes of teams somebody left or got blocked from on this phone, so they can't just join again under another name.
const LEFT = "pushups.left", plainCode = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const rememberTeam = code => { try { localStorage.setItem(LEFT, JSON.stringify([...new Set([...leftCodes(), plainCode(code)])].slice(-50))); } catch {} };
const leftCodes = () => { try { return JSON.parse(localStorage.getItem(LEFT)) || []; } catch { return []; } };

function openLeave() {
  const c = board.challenge, me = board.players.find(p => p.id === board.me), n = { money: money(c.stake) };
  if (me.organizer && board.players.some(p => !p.left && p.id !== me.id)) {
    open(t("Leave the challenge"), `<p>${t("You're the organizer, so choose who takes over first. Tap a player, then Make organizer.")}</p>
      <div class="ask"><button class="solid" id="pick">${t("Manage challenge")}</button><button class="outline" id="stay">${t("Cancel")}</button></div>`);
    $("#pick").onclick = openAdmin; $("#stay").onclick = () => sheet.close();
    return;
  }
  open(t("Leave the challenge"), `<p class="banner"><b>${t("Once you leave, you can't come back to this team.")}</b>${t("You can still start or join a different challenge.")}</p>
    <ul class="leaving"><li>${t("Your name and completed days stay in the standings, marked as left.")}</li>
      ${me.pot ? `<li><b>${t("Your {money} stays in the pot, and you can't win it any more.", n)}</b></li>` : ""}
      ${me.face ? `<li>${t("Your profile photo is deleted.")}</li>` : ""}
      ${photosFor === board.me && Object.keys(photos || {}).length ? `<li>${t("You won't be able to open your before and after photos in the app. Save a copy first.")}</li>` : ""}</ul>
    <p class="error" role="alert"></p>
    <div class="ask"><button class="solid" id="stay">${t("Stay in")}</button><button class="outline" id="go">${t("Leave the challenge")}</button></div>`);
  sheet.scrollTop = 0;
  $("#stay").onclick = () => sheet.close();
  // Asked inside the panel, because some in-app browsers block the usual question box.
  $("#go").onclick = () => {
    $(".ask", sheet).innerHTML = `<p class="sure" role="alert"><b>${t("Leave for good? This can't be undone.")}</b></p><button class="solid" id="stay">${t("Stay in")}</button><button class="outline" id="gone">${t("Yes, leave for good")}</button>`;
    $("#stay").onclick = () => sheet.close(); $("#stay").focus();
    $("#gone").onclick = async () => {
      if (busy) return;
      const buttons = sheet.querySelectorAll(".ask button"); buttons.forEach(b => b.disabled = true); busy = true;
      try {
        await call("leave_challenge", { p_token: store.get() });
        rememberTeam(c.invite_code);
        busy = false; forget(); toast(t("You've left the challenge"));
        phonePush().then(sub => sub?.unsubscribe()).catch(() => {});
      } catch (e) {
        busy = false;
        if (e.code === "session" || e.code === "stale") return handle(e);
        $(".error", sheet).textContent = e.message || t("Something went wrong. Try again."); buttons.forEach(b => b.disabled = false);
        if (e.code) refresh(true);
      }
    };
  };
}

function openMenu() {
  const me = board.players.find(p => p.id === board.me);
  open(me.name, `
    ${me.organizer ? `<button class="solid" id="manage">${t("Manage challenge")}</button>` : ""}
    <h3>${t("Your account")}</h3>
    <ul class="people"><li><button id="myphoto">${face(me, 44)}<b>${t("Your photo")}</b><span>${t(me.face ? "Change or remove it" : "Add one, so friends see your face")}</span></button></li>
      <li><button id="myname"><b>${t("Change your name")}</b><span>${esc(me.name)}</span></button></li>
      <li><button id="mypassword"><b>${t("Change your password")}</b><span>${t("You'll need your current one.")}</span></button></li></ul>
    ${canInstall() ? `<h3>${t("On your phone")}</h3><ul class="people"><li><button id="getapp"><b>${t("Install the app")}</b><span>${t("Open it with one tap from your Home Screen")}</span></button></li></ul>` : ""}
    <h3>${t("Language")}</h3>${langSwitch()}
    <p class="quiet" style="margin-top:20px">${t("Your day ends at midnight, {tz} time.", { tz: esc(me.tz.replace(/_/g, " ")) })}</p>
    <p style="margin-top:14px"><button class="link danger" id="out">${t("Sign out")}</button></p>`);
  wireLang(sheet, () => { home(); openMenu(); });
  if ($("#manage", sheet)) $("#manage", sheet).onclick = openAdmin;
  $("#myphoto").onclick = () => openMyPhoto();
  if ($("#getapp")) $("#getapp").onclick = openInstall;
  $("#myname").onclick = openMyName;
  $("#mypassword").onclick = openMyPassword;
  $("#out").onclick = async () => {
    const token = store.get(); forget();
    try {   // this phone shouldn't be reminded any more
      const sub = await phonePush();
      if (sub) { await sub.unsubscribe(); await call("set_reminders", { p_token: token, p_endpoint: sub.endpoint, p_p256dh: "", p_auth: "", p_morning: false, p_evening: false }); }
    } catch {}
    try { await call("sign_out", { p_token: token }); } catch {}
  };
}

function openMyName() {
  const me = board.players.find(p => p.id === board.me);
  open(t("Change your name"), `<button class="link" id="back">${t("Back")}</button>
    <form novalidate><label>${t("Name / username")}<small>${t("Everyone in the challenge sees it, and you'll sign in with it from now on.")}</small><input name="name" maxlength="20" value="${esc(me.name)}" autocomplete="username" autocapitalize="words" spellcheck="false" required></label>
      <p class="error" role="alert"></p><button class="solid">${t("Save name")}</button></form>`);
  $("#back").onclick = openMenu;
  onSubmit($("form", sheet), f => manage("change_name", { p_name: f.name }, t("Name saved")));
}

function openMyPassword() {
  const me = board.players.find(p => p.id === board.me);
  const field = (name, label, note, auto) => `<label>${label}${note ? `<small>${note}</small>` : ""}<input name="${name}" type="password" maxlength="72" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="${auto}" required></label>`;
  open(t("Change your password"), `<button class="link" id="back">${t("Back")}</button>
    <form novalidate><input name="username" value="${esc(me.name)}" autocomplete="username" hidden>
      ${field("old", t("Current password"), "", "current-password")}
      ${field("pin", t("New password"), t("At least 6 characters. Don't reuse one from another account."), "new-password")}
      <label class="pot-choice"><input type="checkbox" id="peek"><span><b>${t("Show passwords")}</b></span></label>
      <p class="error" role="alert"></p><button class="solid">${t("Save password")}</button></form>
    <p class="quiet" style="margin-top:14px">${t("This signs you out on your other phones. Forgot your current password? Your organizer can reset it.")}</p>`);
  const form = $("form", sheet);
  $("#back").onclick = openMenu;
  $("#peek").onchange = e => ["old", "pin"].forEach(n => form.elements[n].type = e.target.checked ? "text" : "password");
  onSubmit(form, f => manage("change_password", { p_old: f.old, p_new: f.pin }, t("Password changed")));
}

// ---------- Organizer ----------
// Runs one organizer action, then shows the updated screen behind and in the panel.
async function manage(fn, args, text, next) {
  accept(await call(fn, { p_token: store.get(), ...args }));
  home(); sheet.close(); next && next(); toast(text);
}
// The same for a plain button, which has no form to show an error in.
function onTap(selector, work) {
  const b = $(selector, sheet);
  if (b) b.onclick = async () => { b.disabled = true; try { await work(); } catch (e) { handle(e); } finally { b.disabled = false; } };
}

function openAdmin() {
  const c = board.challenge, me = board.players.find(p => p.id === board.me);
  if (!me.organizer) return;
  const inPot = board.players.filter(p => p.pot);
  const team = `<h3>${t(c.team ? "Change the team name" : "Name your team")}</h3><form id="team" novalidate>${teamField(c.team || "")}<p class="error" role="alert"></p><button class="solid">${t("Save team name")}</button></form>`;
  open(t("Manage challenge"), `${c.team ? "" : team}
    <h3>${t("Players ({n} of {max})", { max: TEAM_MAX, n: board.players.filter(p => !p.left).length })}</h3>
    <p class="quiet">${t("Tap a player to fix a day, reset their password, rename or remove them.")}</p>
    <ul class="people">${board.players.map(p => {
      const notes = [t("Days: {done}, missed: {missed}, rest: {rests}", { ...p, rests: p.rests.length })];
      if (p.organizer) notes.unshift(t("Organizer"));
      if (p.left) notes.unshift(t("Left"));
      if (p.cheater) notes.unshift(t("Cheater"));
      if (p.pot) notes.push(t(p.paid ? "Pot: paid" : "Pot: not paid yet"));
      return `<li><button data-player="${p.id}">${face(p, 44)}<b>${esc(p.name)}</b><span>${notes.join(" | ")}</span></button></li>`; }).join("")}</ul>
    ${inPot.length ? `<p class="quiet">${t("Paid into the pot: {n} of {all}", { n: inPot.filter(p => p.paid).length, all: inPot.length })}</p>` : ""}
    ${c.pot_on && c.pot_open ? `<h3>${t("Money pot")}</h3><p class="quiet">${t("You can turn the pot off until the challenge starts. Everyone in it is taken out, and it can't be turned back on.")}</p><button class="link danger" id="potoff">${t("Turn off the money pot")}</button>` : ""}
    <h3>${t("Invite friends")}</h3><p>${t("Share the app link and this code:")}</p><p class="code">${esc(c.invite_code)}</p>
    <button class="solid" id="share">${t("Share invite")}</button>
    <button class="link" id="newcode">${t("Get a new code")}</button>
    <p class="quiet">${t("A new code stops the old one from working. Everyone who has joined stays in.")}</p>${c.team ? team : ""}`);
  sheet.scrollTop = 0;
  sheet.querySelectorAll("[data-player]").forEach(b => b.onclick = () => openPlayer(b.dataset.player));
  $("#share").onclick = shareInvite;
  wireTeams($("#team"));
  onSubmit($("#team"), v => manage("organizer_set_team", { p_team: v.team }, t("Team name saved"), openAdmin));
  onTap("#potoff", async () => {
    if (confirm(t("Turn off the money pot for the whole team? This can't be undone. If anyone has paid, give the money back."))) await manage("organizer_close_pot", {}, t("The money pot is off"), openAdmin);
  });
  onTap("#newcode", async () => {
    if (confirm(t("Get a new code? Invites you've already sent will stop working."))) await manage("organizer_new_code", {}, t("New code ready"), openAdmin);
  });
}

function openPlayer(id) {
  const p = board.players.find(x => x.id === id), c = board.challenge, self = id === board.me;
  if (!p) return openAdmin();
  const lastDay = p.today < c.end ? p.today : c.end;
  open(p.name, `
    <button class="link" id="back">${t("Back to all players")}</button>
    ${p.cheater ? `<p class="banner cheat"><b>${t("Blocked for cheating")}</b>${t("Three times, {name} logged a set faster than anyone could do it.", { name: esc(p.name) })}</p>${self ? `<p>${t(BLOCKED_ORGANIZER)}</p>` : p.left || board.final ? "" : `<p class="quiet">${t("Unblocking removes the Cheater label and starts the warnings from zero. Days missed while blocked stay missed unless you fix them.")}</p><button class="solid" id="unblock">${t("Unblock this player")}</button>`}` : ""}
    ${p.pot ? `<h3>${t("Money pot")}</h3><p>${t(p.paid ? "{name} has paid {money}." : "{name} hasn't paid the {money} yet.", { name: esc(p.name), money: money(c.stake) })}</p>
      <button class="${p.paid ? "link" : "solid"}" id="paid">${t(p.paid ? "Mark as not paid" : "Mark as paid")}</button>${self || board.final ? "" : `<br><button class="link danger" id="potout">${t("Take {name} out of the pot", { name: esc(p.name) })}</button>`}` : ""}
    ${p.left ? `<p class="banner">${t("{name} left the challenge and can't come back.", { name: esc(p.name) })}</p>` : `<h3>${t("Fix a day")}</h3>
    ${board.final ? `<p class="quiet">${t("The results are final, so this can't be changed any more.")}</p>` : p.today >= c.start ? `<form id="fix" novalidate>
      <label>${t("Day")}<input name="day" type="date" min="${c.start}" max="${lastDay}" value="${lastDay}"></label>
      <label>${t("Total for that day")}<small>${t("This replaces everything logged that day, including private extras.")}</small><input name="total" type="number" inputmode="numeric" min="0" max="5000"></label>
      <p class="error" role="alert"></p><button class="solid">${t("Save total")}</button></form>` : `<p class="quiet">${t("Available once the challenge starts.")}</p>`}`}
    <h3>${t("Change the name")}</h3><form id="rename" novalidate><label>${t("Name / username")}<small>${t("This is also the name used to sign in.")}</small><input name="name" maxlength="20" value="${esc(p.name)}" autocomplete="off"></label>
      <p class="error" role="alert"></p><button class="solid">${t("Save name")}</button></form>
    ${p.face && !self ? `<h3>${t("Profile photo")}</h3><p>${face(p, 84)}</p><button class="link danger" id="dropface">${t("Remove photo")}</button>` : ""}
    ${p.left ? "" : self ? `<h3>${t("Change your password")}</h3><button class="outline" id="ownpin">${t("Change your password")}</button>` : `<h3>${t("Reset the password")}</h3><form id="pin" novalidate><label>${t("New password")}<small>${t("This signs them out everywhere and hides their earlier extras, which still count in a tie. Send them the new password yourself.")}</small><input name="pin" maxlength="72" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"></label>
      <p class="error" role="alert"></p><button class="solid">${t("Save password")}</button></form>`}
    ${self ? "" : `${p.left ? "" : `<h3>${t("Make organizer")}</h3><p class="quiet">${t("Hands these controls to {name}. You stay in as a player.", { name: esc(p.name) })}</p>
      <button class="link" id="handover">${t("Make {name} the organizer", { name: esc(p.name) })}</button>`}${board.final ? "" : `
    <h3>${t("Remove from the challenge")}</h3><p class="quiet">${t("Deletes the player and all their push-ups. To keep them from coming back, get a new code afterwards.")}</p>
      <button class="link danger" id="remove">${t("Remove {name}", { name: esc(p.name) })}</button>`}`}`);
  sheet.scrollTop = 0;
  const again = () => openPlayer(id);
  $("#back").onclick = openAdmin;
  onTap("#unblock", () => manage("organizer_unblock", { p_player: id }, t("Unblocked: {name}", { name: p.name }), again));
  onTap("#potout", async () => {
    if (confirm(t("Take {name} out of the pot? If they paid, give the money back.", { name: p.name }))) await manage("organizer_remove_from_pot", { p_player: id }, t("Out of the pot: {name}", { name: p.name }), openAdmin);
  });
  onTap("#paid", () => manage("organizer_update_player", { p_player: id, p_paid: !p.paid }, t(p.paid ? "Marked as not paid" : "Marked as paid"), openAdmin));
  if ($("#fix")) {
    const f = $("#fix"), fill = () => f.total.value = p.days[f.day.value] ?? "";
    f.day.onchange = fill; fill();
    onSubmit(f, v => {
      if (!v.day) throw { message: t("Pick a day.") };
      if (!/^\d+$/.test(v.total)) throw { message: t("Enter a total from 0 to 5000.") };
      if (+v.total === p.days[v.day]) throw { message: t("That's already the total for that day.") };   // would wipe extras for nothing
      return manage("organizer_set_day", { p_player: id, p_day: v.day, p_total: +v.total }, t("Total saved"), again);
    });
  }
  onSubmit($("#rename"), v => manage("organizer_update_player", { p_player: id, p_name: v.name }, t("Name saved"), again));
  if (self) $("#ownpin").onclick = openMyPassword;
  else if ($("#pin")) onSubmit($("#pin"), v => manage("organizer_reset_pin", { p_player: id, p_pin: v.pin }, t("Password saved for {name}", { name: p.name }), again));
  onTap("#dropface", async () => {
    if (confirm(t("Remove the photo of {name}?", { name: p.name }))) await manage("organizer_remove_face", { p_player: id }, t("Photo removed"), again);
  });
  onTap("#handover", async () => {
    if (confirm(t("Make {name} the organizer? Only they can give it back.", { name: p.name }))) await manage("organizer_hand_over", { p_player: id }, t("{name} is now the organizer", { name: p.name }));
  });
  onTap("#remove", async () => {
    if (confirm(t("Remove {name} and all their push-ups? This can't be undone.", { name: p.name }))) await manage("organizer_remove_player", { p_player: id }, t("Player removed"), openAdmin);
  });
}

// ---------- Updates ----------
// Shows a bar when a newer version is out. Nothing reloads until the player taps it.
// index.html names the version in app.js?v=, and the same number is in this script's own address.
const running = Number(new URL(document.currentScript.src).searchParams.get("v"));
const news = document.body.appendChild(Object.assign(document.createElement("div"), { id: "news" }));
news.setAttribute("role", "status");
let checked = Date.now(), updating = false;
const newsText = () => `<button><b>${t("A new version is available.")}</b> <span>${t(updating ? "Updating…" : "Click here to update.")}</span></button>`;
async function checkVersion() {
  checked = Date.now();
  if (!running || updating) return;
  try {
    const page = await (await fetch("index.html", { cache: "no-store" })).text();
    if (Number(page.match(/app\.js\?v=(\d+)/)?.[1]) > running) news.innerHTML = newsText();
  } catch {}
}
news.onclick = async () => {
  if (updating) return;
  updating = true; news.innerHTML = newsText();
  while (busy) await new Promise(done => setTimeout(done, 100));      // a set that is being saved goes first
  location.reload();
};
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(); });
setInterval(() => { if (!document.hidden && Date.now() - checked > 3e5) checkVersion(); }, 3e4);

// ---------- Start ----------
$(".loading").textContent = t("Loading…");
if (!cfg.supabaseUrl || !cfg.supabaseKey) {
  app.innerHTML = `<div class="gate"><h2>${t("Almost ready")}</h2><p style="margin-top:12px">${t("The organizer still needs to connect the database. The steps are in README.md.")}</p></div>`;
} else {
  route();
  setInterval(() => {
    if (!board || document.hidden) return;
    if ($(".clock")) $(".clock").textContent = timeLeft();
    if (tab === "wall" && Date.now() - wall.at > 2e4) loadWall();
    if (Date.now() - lastSync > 3e4 || Date.now() >= midnight) { lastSync = Date.now(); refresh(true); }
  }, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { refresh(true); if (board && tab === "wall") loadWall(); } });
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("message", e => { if (e.data?.item && store.get()) openPost(e.data.item, e.data.comment); });      // a tapped notification, with the app already open
}
