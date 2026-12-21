"use strict";
const cfg = window.APP_CONFIG || {};
const KEY = "pushups.token";
const $ = (s, r = document) => r.querySelector(s);
const app = $("#app"), sheet = $("#sheet");
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const num = n => Number(n).toLocaleString();
const plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;
const sum = sets => sets.reduce((t, s) => t + s.reps, 0);
const cls = reps => ({ 10: "s10", 20: "s20", 25: "s25" })[reps] || "sx";
const CHECK = '<svg viewBox="0 0 20 20" aria-label="100 done" role="img"><path d="M3 11l5 5L17 5" fill="none" stroke="currentColor" stroke-width="3.6"/></svg>';

// The phone remembers a sign-in token, never the PIN.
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
  try {
    res = await fetch(cfg.supabaseUrl.trim().replace(/\/+$/, "") + "/rest/v1/rpc/" + fn, {
      method: "POST", headers, body: JSON.stringify(args), cache: "no-store", signal: AbortSignal.timeout(15000)
    });
    data = await res.json();
  } catch { throw { code: "network", message: "Can't reach the scoreboard. Check your connection and try again." }; }
  if (!res.ok) throw { code: "server", message: "The scoreboard isn't responding properly. Tell your organizer." };
  if (data.error) throw { code: data.error, message: data.message };
  return data;
}

function accept(b) {
  board = b; version++; lastSync = Date.now();
  midnight = Date.now() + b.seconds_left * 1000;
}

function handle(err) {
  if (err.code === "session") { store.set(null); board = null; version++; if (sheet.open) sheet.close(); gate("in", err.message); }
  else toast(err.message || "Something went wrong. Try again.");
}

async function refresh(quiet) {
  if (!store.get() || busy) return;
  const v = version;
  try {
    const b = await call("get_board", { p_token: store.get() });
    if (v !== version) return;               // something newer arrived meanwhile
    accept(b); home();
  } catch (e) {
    if (v !== version) return;
    if (e.code === "session") handle(e);
    else if (!board) retry(e.message);
    else if (!quiet) toast(e.message);
  }
}

function retry(message) {
  app.innerHTML = `<div class="gate"><h2>Can't load the scoreboard</h2><p style="margin:12px 0 20px">${esc(message)}</p><button class="solid">Try again</button></div>`;
  $("button", app).onclick = () => refresh();
}

// ---------- Sign in and join ----------
function gate(mode, message = "") {
  const join = mode === "join";
  const ios = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
  app.innerHTML = `<div class="gate">
    <h1>Hundo Challenge</h1>
    <p>100 push-ups a day, all January. Do them in one go or spread them out before midnight.</p>
    ${ios ? `<p class="banner">On iPhone, tap Share, then Add to Home Screen. Open the app from there before you sign in.</p>` : ""}
    <form novalidate>
      ${join ? `<label>Invite code<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label>` : ""}
      <label>Name<input name="name" maxlength="20" autocomplete="username" autocapitalize="words" spellcheck="false" required></label>
      <label>6-digit PIN${join ? "<small>You need this to sign in on another phone. Don't reuse your bank PIN.</small>" : ""}
        <input name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="${join ? "new" : "current"}-password" required></label>
      <p class="error" role="alert">${esc(message)}</p>
      <button class="solid">${join ? "Join the challenge" : "Sign in"}</button>
    </form>
    <button class="link swap">${join ? "I already joined. Sign in" : "New here? Join with an invite code"}</button>
    ${join ? "" : `<p class="quiet">Forgot your PIN? Your organizer can reset it.</p>`}
  </div>`;
  $(".swap", app).onclick = () => gate(join ? "in" : "join");
  onSubmit($("form", app), async f => {
    const args = { p_name: f.name, p_pin: f.pin };
    if (join) Object.assign(args, { p_code: f.code, p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
    const r = await call(join ? "join_challenge" : "sign_in", args);
    store.set(r.token); shown = 0; accept(r.board); home(); scrollTo(0, 0);
  });
}

function onSubmit(form, work) {
  form.onsubmit = async e => {
    e.preventDefault();
    const button = $("button.solid", form), error = $(".error", form);
    if (button.disabled) return;
    button.disabled = true; error.textContent = "";
    try { await work(Object.fromEntries(new FormData(form))); }
    catch (err) { if (err.code === "session") handle(err); else error.textContent = err.message || "Something went wrong. Try again."; }
    finally { button.disabled = false; }
  };
}

// ---------- Home screen ----------
const dayNo = d => Math.round(Date.parse(d) / 864e5);
const ranked = () => [...board.players].sort((a, b) => b.done - a.done || b.total - a.total);
const niceDay = d => new Date(d + "T00:00Z").toLocaleDateString(undefined, { month: "long", day: "numeric", timeZone: "UTC" });

function timeLeft() {
  const m = Math.max(0, Math.ceil((midnight - Date.now()) / 6e4)), h = Math.floor(m / 60);
  return h ? `${h} hr ${m % 60} min until midnight` : `${m} min until midnight`;
}

function home() {
  const { challenge: c, players } = board, me = players.find(p => p.id === board.me);
  const total = sum(me.sets), n = dayNo(board.today) - dayNo(c.start) + 1, length = dayNo(c.end) - dayNo(c.start) + 1;
  const before = n < 1, after = n > length, last = me.sets.at(-1);

  // Ring: one mark per push-up, coloured by the set it came from.
  const marks = me.sets.flatMap(s => Array(Math.min(s.reps, c.goal)).fill(cls(s.reps))).slice(0, c.goal);
  const ring = Array.from({ length: 100 }, (_, i) => {
    const k = marks[i], fresh = k && i >= shown;
    return `<line x1="100" y1="5" x2="100" y2="24" transform="rotate(${i * 3.6 + 1.8} 100 100)" ${k ? `class="${k}${fresh ? " new" : ""}"` : ""} ${fresh ? `style="animation-delay:${(i - shown) * 9}ms"` : ""}/>`;
  }).join("");
  shown = marks.length;

  const race = players.map(p => ({ ...p, t: sum(p.sets) })).sort((a, b) => b.t - a.t);
  const order = ranked();

  app.innerHTML = `
  <header><p>${before ? `Starts ${niceDay(c.start)}` : after ? "Challenge finished" : `Day ${n} of ${length}`}</p><button class="link" id="menu">${esc(me.name)}</button></header>
  ${after ? finish(order, me) : `
  <div class="day">
    <div class="ring"><svg viewBox="0 0 200 200" aria-hidden="true">${ring}</svg>
      <div class="count"><strong class="${total > 999 ? "long" : ""}">${num(total)}</strong><span>${total >= c.goal ? "Done for today" : `${c.goal - total} to go`}</span></div></div>
    <p class="clock quiet">${timeLeft()}</p>
    <div class="plates">${[10, 20, 25].map(r => `<button class="plate ${cls(r)}" data-reps="${r}" aria-label="Add ${r} push-ups">+${r}</button>`).join("")}<button class="plate sx" id="other">Other</button></div>
    <div class="undo quiet">${last ? `<span>Last set: ${num(last.reps)}</span><button class="link" id="undo">Undo</button>` : `<span>Tap a plate after each set.</span>`}</div>
    ${before ? `<p class="banner">You can practice now. Scoring starts on ${niceDay(c.start)}, when everyone goes back to zero.</p>` : ""}
  </div>
  <section><h2>Today's race</h2><ol class="race">${race.map(p => `
    <li class="${p.id === me.id ? "me" : ""}"><div class="top"><span class="name">${esc(p.name)}${p.id === me.id ? " (you)" : ""}</span><b>${num(p.t)}${p.t >= c.goal ? CHECK : ""}</b></div>
    <div class="bar" aria-hidden="true">${bar(p.sets, c.goal)}</div></li>`).join("")}</ol></section>`}
  <section><h2>January standings</h2>
    <table><thead><tr><th><span aria-label="Rank"></span></th><th>Player</th><th>Days</th><th>Streak</th><th>Missed</th><th>Total</th></tr></thead><tbody>${order.map(p => {
      const rank = order.findIndex(q => q.done === p.done && q.total === p.total) + 1;
      return `<tr class="${p.id === me.id ? "me" : ""}"><td>${rank}</td><th scope="row">${esc(p.name)}</th><td>${p.done}</td><td>${p.streak}</td><td>${p.missed}</td><td>${num(p.total)}</td></tr>`; }).join("")}</tbody></table>
    <p class="quiet" style="margin-top:10px">Most days at ${c.goal} wins. Total push-ups break ties.</p></section>
  <section><h2>The month</h2><div class="months">
    <div class="scale" aria-hidden="true">${[1, 8, 15, 22, 29].map(d => `<span style="grid-column:${d}/span 3">${d}</span>`).join("")}</div>
    ${order.map(p => month(p, c, length)).join("")}</div>
    <div class="key"><span><span class="squares"><i class="full"></i></span>${c.goal} done</span><span><span class="squares"><i style="--p:50%"></i></span>In progress</span><span><span class="squares"><i class="miss" style="--p:40%"></i></span>Missed</span></div></section>`;

  $("#menu").onclick = openMenu;
  app.querySelectorAll("[data-reps]").forEach(b => b.onclick = () => log(+b.dataset.reps));
  if ($("#other")) $("#other").onclick = openOther;
  if ($("#undo")) $("#undo").onclick = () => change("undo_set", { p_id: last.id }, `Removed ${last.reps}`);
}

function bar(sets, goal) {
  let left = goal;
  return sets.map(s => { const w = Math.min(s.reps, left); left -= w; return w ? `<i class="${cls(s.reps)}" style="width:calc(${w / goal * 100}% - 2px)"></i>` : ""; }).join("");
}

function month(p, c, length) {
  const start = dayNo(c.start), now = dayNo(p.today);
  const cells = Array.from({ length }, (_, i) => {
    const d = start + i, t = p.days[new Date(d * 864e5).toISOString().slice(0, 10)] || 0;
    const kind = t >= c.goal ? "full" : d < now ? "miss" : "";
    return `<i class="${kind}${d === now ? " now" : ""}" style="--p:${Math.min(100, t / c.goal * 100)}%"></i>`;
  }).join("");
  return `<div class="${p.id === board.me ? "me" : ""}"><span class="name">${esc(p.name)}</span><div class="squares" role="img" aria-label="${plural(p.done, "day")} done, ${p.missed} missed">${cells}</div></div>`;
}

function finish(order, me) {
  const top = order.filter(p => p.done === order[0].done && p.total === order[0].total).map(p => p.name);
  return `<section class="gate" style="margin:0"><h1>${esc(top.join(" and "))} ${top.length > 1 ? "win" : "wins"} January</h1>
    <p>You finished ${plural(me.done, "day")} and did <span class="nb">${plural(me.total, "push-up")}.</span></p></section>`;
}

// ---------- Logging ----------
let pending = null;    // kept after a failed send, so trying again can't count twice
async function change(fn, args, done) {
  if (busy) return false;
  busy = true; app.querySelectorAll(".day button").forEach(b => b.disabled = true);
  try { accept(await call(fn, { p_token: store.get(), ...args })); if (done) toast(done); return true; }
  catch (e) { handle(e); return e.code; }
  finally { busy = false; if (board) home(); }
}
async function log(reps) {
  if (!pending || pending.p_reps !== reps) pending = { p_id: crypto.randomUUID(), p_reps: reps };
  const me = () => sum(board.players.find(p => p.id === board.me).sets), was = me();
  const r = await change("log_set", pending);
  if (r !== "network" && r !== "server") pending = null;
  if (r === true && was < board.challenge.goal && me() >= board.challenge.goal) toast("That's 100. Done for today.");
}

// ---------- Pop-up panels ----------
function open(title, html) {
  sheet.innerHTML = `<div class="head"><h2>${esc(title)}</h2><button class="link" id="close">Close</button></div>${html}`;
  $("#close").onclick = () => sheet.close();
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener("click", e => { if (e.target === sheet) sheet.close(); });

function openOther() {
  open("Add a set", `<form novalidate><label>Push-ups<input name="reps" type="number" inputmode="numeric" min="1" max="500" autofocus></label><p class="error" role="alert"></p><button class="solid">Add push-ups</button></form>`);
  onSubmit($("form", sheet), async f => {
    const reps = Number(f.reps);
    if (!Number.isInteger(reps) || reps < 1 || reps > 500) throw { message: "Enter a number from 1 to 500." };
    sheet.close(); await log(reps);
  });
}

function openMenu() {
  const me = board.players.find(p => p.id === board.me), c = board.challenge;
  const options = board.players.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
  const others = board.players.filter(p => p.id !== me.id).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
  const link = location.origin + location.pathname;
  const canFix = me.today >= c.start;
  open(me.name, `
    <p class="quiet">Your day ends at midnight, ${esc(me.tz.replace(/_/g, " "))} time.</p>
    ${me.organizer ? `
    <h3>Invite friends</h3><p>Share the app link and this code:</p><p class="code">${esc(c.invite_code)}</p>
    <button class="link" id="share">Share invite</button>
    <h3>Fix a day</h3>
    ${canFix ? `<form id="fix" novalidate><label>Player<select name="player">${options}</select></label>
      <label>Day<input name="day" type="date" min="${c.start}" max="${me.today < c.end ? me.today : c.end}" value="${me.today < c.end ? me.today : c.end}"></label>
      <label>Total for that day<input name="total" type="number" inputmode="numeric" min="0" max="5000"></label>
      <p class="error" role="alert"></p><button class="solid">Save total</button></form>` : `<p class="quiet">Available once the challenge starts.</p>`}
    ${others ? `<h3>Reset a PIN</h3><form id="pin" novalidate><label>Player<select name="player">${others}</select></label>
      <label>New 6-digit PIN<input name="pin" inputmode="numeric" maxlength="6" autocomplete="off"></label><p class="error" role="alert"></p><button class="solid">Reset PIN</button></form>
    <h3>Remove a player</h3><form id="remove" novalidate><label>Player<select name="player">${others}</select></label><p class="error" role="alert"></p><button class="solid">Remove player</button></form>` : ""}` : ""}
    <p style="margin-top:26px"><button class="link danger" id="out">Sign out</button></p>`);

  const save = async (fn, args, text) => { accept(await call(fn, { p_token: store.get(), ...args })); home(); sheet.close(); toast(text); };
  const nameOf = id => board.players.find(p => p.id === id).name;
  if ($("#share")) $("#share").onclick = async () => {
    const text = `Join the Hundo Challenge, 100 push-ups a day all January: ${link}\nInvite code: ${c.invite_code}`;
    try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast("Invite copied"); } }
    catch (e) { if (e.name !== "AbortError") toast("Couldn't share. Copy the code instead."); }
  };
  if ($("#fix")) onSubmit($("#fix"), f => {
    if (!/^\d+$/.test(f.total)) throw { message: "Enter a total from 0 to 5000." };
    if (!f.day) throw { message: "Pick a day." };
    return save("organizer_set_day", { p_player: f.player, p_day: f.day, p_total: +f.total }, "Total saved");
  });
  if ($("#pin")) onSubmit($("#pin"), f => save("organizer_reset_pin", { p_player: f.player, p_pin: f.pin }, `PIN reset for ${nameOf(f.player)}`));
  if ($("#remove")) onSubmit($("#remove"), async f => {
    if (confirm(`Remove ${nameOf(f.player)} and all their push-ups? This can't be undone.`)) await save("organizer_remove_player", { p_player: f.player }, "Player removed");
  });
  $("#out").onclick = async () => {
    const t = store.get(); store.set(null); board = null; version++; shown = 0; sheet.close(); gate("in");
    try { await call("sign_out", { p_token: t }); } catch {}
  };
}

// ---------- Start ----------
if (!cfg.supabaseUrl || !cfg.supabaseKey) {
  app.innerHTML = `<div class="gate"><h2>Almost ready</h2><p style="margin-top:12px">The organizer still needs to connect the database. The steps are in README.md.</p></div>`;
} else {
  store.get() ? refresh() : gate("in");
  setInterval(() => {
    if (!board || document.hidden) return;
    if ($(".clock")) $(".clock").textContent = timeLeft();
    if (Date.now() - lastSync > 3e4 || Date.now() >= midnight) { lastSync = Date.now(); refresh(true); }
  }, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(true); });
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
