"use strict";
const cfg = window.APP_CONFIG || {};
const KEY = "pushups.token";
const $ = (s, r = document) => r.querySelector(s);
const app = $("#app"), sheet = $("#sheet");
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const num = n => Number(n).toLocaleString(lang);
const sum = sets => sets.reduce((n, s) => n + s.reps, 0);
const cls = reps => ({ 10: "s10", 20: "s20", 25: "s25" })[reps] || "sx";
const check = () => `<svg viewBox="0 0 20 20" aria-label="${t("100 done")}" role="img"><path d="M3 11l5 5L17 5" fill="none" stroke="currentColor" stroke-width="3.6"/></svg>`;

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
  } catch { throw { code: "network", message: t("Can't reach the scoreboard. Check your connection and try again.") }; }
  if (!res.ok) throw { code: "server", message: t("The scoreboard isn't responding properly. Tell your organizer.") };
  if (data.error) throw { code: data.error, message: t(data.message) };
  return data;
}

function accept(b) {
  board = b; version++; lastSync = Date.now();
  midnight = Date.now() + b.seconds_left * 1000;
}

function handle(err) {
  if (err.code === "session") { store.set(null); board = null; version++; if (sheet.open) sheet.close(); gate("in", err.message); }
  else toast(err.message || t("Something went wrong. Try again."));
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
  app.innerHTML = `<div class="gate"><h2>${t("Can't load the scoreboard")}</h2><p style="margin:12px 0 20px">${esc(message)}</p><button class="solid">${t("Try again")}</button></div>`;
  $("button", app).onclick = () => refresh();
}

// ---------- Language ----------
const langSwitch = short => `<div class="langs" role="group" aria-label="${t("Language")}">${[["en", "English"], ["pl", "Polski"]].map(([code, name]) =>
  `<button type="button" lang="${code}" data-lang="${code}" aria-pressed="${lang === code}"${short ? ` aria-label="${name}"` : ""}>${short ? code.toUpperCase() : name}</button>`).join("")}</div>`;
function wireLang(root, redraw) {
  root.querySelectorAll("[data-lang]").forEach(b => b.onclick = () => { setLang(b.dataset.lang); redraw(); });
}

// ---------- Sign in and join ----------
function gate(mode, message = "") {
  const join = mode === "join";
  const ios = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
  app.innerHTML = `<div class="gate">
    <div class="scene">${GYM}${langSwitch()}
    <h1 class="brand"><span>Hundo</span> <span class="slab">Challenge</span></h1>${Athlete.svg}</div>
    <p class="pitch">${t("100 push-ups a day, all January. Do them in one go or spread them out before midnight.")}</p>
    ${ios ? `<p class="banner">${t("On iPhone, tap Share, then Add to Home Screen. Open the app from there before you sign in.")}</p>` : ""}
    <form novalidate>
      ${join ? `<label>${t("Invite code")}<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label>` : ""}
      <label>${t("Name")}<input name="name" maxlength="20" autocomplete="username" autocapitalize="words" spellcheck="false" required></label>
      <label>${t("6-digit PIN")}${join ? `<small>${t("You need this to sign in on another phone. Don't reuse your bank PIN.")}</small>` : ""}
        <input name="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="${join ? "new" : "current"}-password" required></label>
      ${join ? `<label class="pot-choice"><input type="checkbox" name="pot"><span><b>${t("Join the money pot: 100 zł")}</b><small>${t("Optional. 100 zł or the same value in dollars. The best player in the pot takes it all. You can change your mind until the challenge starts.")}</small></span></label>` : ""}
      <p class="error" role="alert">${esc(message)}</p>
      <button class="solid">${t(join ? "Join the challenge" : "Sign in")}</button>
    </form>
    <button class="link swap">${t(join ? "I already joined. Sign in" : "New here? Join with an invite code")}</button>
    ${join ? "" : `<p class="quiet">${t("Forgot your PIN? Your organizer can reset it.")}</p>`}
  </div>`;
  Athlete.show(true);
  wireLang(app, () => gate(mode));
  $(".swap", app).onclick = () => gate(join ? "in" : "join");
  onSubmit($("form", app), async f => {
    const args = { p_name: f.name, p_pin: f.pin };
    if (join) Object.assign(args, { p_code: f.code, p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone, p_pot: !!f.pot });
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
    catch (err) { if (err.code === "session") handle(err); else error.textContent = err.message || t("Something went wrong. Try again."); }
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

function home() {
  const { challenge: c, players } = board, me = players.find(p => p.id === board.me);
  const total = sum(me.sets), n = dayNo(board.today) - dayNo(c.start) + 1, length = dayNo(c.end) - dayNo(c.start) + 1;
  const before = n < 1, after = n > length, last = me.sets.at(-1);

  // Ring: one mark per push-up, coloured by the set it came from.
  const marks = me.sets.flatMap(s => Array(Math.min(s.reps, c.goal)).fill(cls(s.reps))).slice(0, c.goal);
  const ring = Array.from({ length: 100 }, (_, i) => {
    const k = marks[i], fresh = k && i >= shown;
    return `<line x1="100" y1="6" x2="100" y2="23" transform="rotate(${i * 3.6 + 1.8} 100 100)" ${k ? `class="${k}${fresh ? " new" : ""}"` : ""} ${fresh ? `style="animation-delay:${(i - shown) * 9}ms"` : ""}/>`;
  }).join("");
  shown = marks.length;

  const race = players.map(p => ({ ...p, t: Math.min(sum(p.sets), c.goal) })).sort((a, b) => b.t - a.t);
  const order = ranked();

  app.innerHTML = `
  <div class="scene">${GYM}<header><p>${before ? t("Starts {day}", { day: niceDay(c.start) }) : after ? t("Challenge finished") : t("Day {n} of {length}", { n, length })}</p>${langSwitch(true)}<button class="link" id="menu">${esc(me.name)}</button></header>
  ${after ? finish(order, me) : `
    <div class="ring${total >= c.goal ? " complete" : ""}"><svg viewBox="0 0 200 200" aria-hidden="true"><circle class="disc" cx="100" cy="100" r="98"/><circle class="hub" cx="100" cy="100" r="73"/>${ring}</svg>
      <div class="count"><strong class="${total > 999 ? "long" : ""}">${num(total)}</strong><span>${total > c.goal ? t("Done, {n} extra", { n: num(total - c.goal) }) : total === c.goal ? t("Done for today") : t("{n} to go", { n: c.goal - total })}</span></div></div>`}
    ${Athlete.svg}</div>
  ${after ? "" : `<div class="day">
    <p class="clock quiet">${timeLeft()}</p>
    <div class="plates">${[10, 20, 25].map(r => `<button class="plate ${cls(r)}" data-reps="${r}" aria-label="${t("Add {n} push-ups", { n: r })}">+${r}</button>`).join("")}<button class="plate sx" id="other">${t("Other")}</button></div>
    <div class="undo quiet">${last ? `<span>${t("Last set: {n}", { n: num(last.reps) })}</span><button class="link" id="undo">${t("Undo")}</button>` : `<span>${t("Tap a plate after each set.")}</span>`}</div>
    ${total >= c.goal && !before ? `<p class="banner">${t("100 is all you need. Extra push-ups are private and only count if there's a tie at the end.")}${board.my_extra ? ` <b>${t("Your extras this month: {n}", { n: num(board.my_extra) })}</b>` : ""}</p>` : ""}
    ${before ? `<p class="banner">${t("You can practice now. Scoring starts on {day}, when everyone goes back to zero.", { day: niceDay(c.start) })}</p>` : ""}
  </div>
  <section><h2>${t("Today's race")}</h2><ol class="race">${race.map(p => `
    <li class="${p.id === me.id ? "me" : ""}"><div class="top"><span class="name">${esc(p.name)}${p.id === me.id ? " " + t("(you)") : ""}</span><b>${num(p.t)}${p.t >= c.goal ? check() : ""}</b></div>
    <div class="bar" aria-hidden="true">${bar(p.sets, c.goal)}</div></li>`).join("")}</ol></section>`}
  <section class="band white"><h2>${t("January standings")}</h2>
    <table><thead><tr><th><span aria-label="${t("Rank")}"></span></th>${["Player", "Days", "Streak", "Missed"].map(h => `<th>${t(h)}</th>`).join("")}</tr></thead><tbody>${order.map(p => {
      return `<tr class="${p.id === me.id ? "me " : ""}${p.rank === 1 && p.done ? "lead" : ""}"><td>${p.rank}</td><th scope="row">${esc(p.name)}</th><td>${p.done}</td><td>${p.streak}</td><td>${p.missed}</td></tr>`; }).join("")}</tbody></table>
    <p class="quiet" style="margin-top:10px">${t("Most days at {goal} wins. If it's a tie at the end, extra push-ups decide.", { goal: c.goal })}</p></section>
  ${potSection(c, me, after)}
  <section><h2>${t("The month")}</h2><div class="months">
    <div class="scale" aria-hidden="true">${[1, 8, 15, 22, 29].map(d => `<span style="grid-column:${d}/span 3">${d}</span>`).join("")}</div>
    ${order.map(p => month(p, c, length)).join("")}</div>
    <div class="key"><span><span class="squares"><i class="full"></i></span>${t("{goal} done", { goal: c.goal })}</span><span><span class="squares"><i style="--p:50%"></i></span>${t("In progress")}</span><span><span class="squares"><i class="miss" style="--p:40%"></i></span>${lang === "pl" ? t("Missed day") : "Missed"}</span></div></section>`;

  Athlete.show(false);
  wireLang(app, home);
  $("#menu").onclick = openMenu;
  app.querySelectorAll("[data-reps]").forEach(b => b.onclick = () => log(+b.dataset.reps));
  if ($("#pot")) $("#pot").onclick = () => change("set_pot", { p_in: !me.pot }, t(me.pot ? "You left the pot" : "You're in the pot"));
  if ($("#other")) $("#other").onclick = openOther;
  if ($("#undo")) $("#undo").onclick = () => change("undo_set", { p_id: last.id }, t("Removed {n}", { n: last.reps }));
}

function potSection(c, me, after) {
  const inPot = board.players.filter(p => p.pot);
  if (!inPot.length && !c.pot_open) return "";
  return `<section class="band lime pot"><h2>${t("The money pot")}</h2>
    <p class="sum">${num(inPot.length * c.stake)} zł</p>
    <p>${inPot.length ? t("In the pot: {names}", { names: esc(inPot.map(p => p.name).join(", ")) }) : t("Nobody is in yet.")}</p>
    ${after ? "" : `<p class="quiet">${t("Optional: {n} zł each, or the same value in dollars. The best player in the pot takes it all. If they still tie on extras, they split it.", { n: c.stake })}</p>`}
    <p class="quiet">${t("The app only keeps track. You pay and settle up between yourselves.")}</p>
    ${c.pot_open ? `<button class="${me.pot ? "link" : "solid"}" id="pot">${t(me.pot ? "Leave the pot" : "Join the pot for {n} zł", { n: c.stake })}</button>` : ""}</section>`;
}

function bar(sets, goal) {
  let left = goal;
  return sets.map(s => { const w = Math.min(s.reps, left); left -= w; return w ? `<i class="${cls(s.reps)}" style="width:calc(${w / goal * 100}% - 2px)"></i>` : ""; }).join("");
}

function month(p, c, length) {
  const start = dayNo(c.start), now = dayNo(p.today);
  const cells = Array.from({ length }, (_, i) => {
    const d = start + i, reps = p.days[new Date(d * 864e5).toISOString().slice(0, 10)] || 0;
    const kind = reps >= c.goal ? "full" : d < now ? "miss" : "";
    return `<i class="${kind}${d === now ? " now" : ""}" style="--p:${Math.min(100, reps / c.goal * 100)}%"></i>`;
  }).join("");
  return `<div class="${p.id === board.me ? "me" : ""}"><span class="name">${esc(p.name)}</span><div class="squares" role="img" aria-label="${t("Days done: {done}, missed: {missed}", p)}">${cells}</div></div>`;
}

function finish(order, me) {
  const best = order[0].done, top = order.filter(p => p.rank === 1).map(p => p.name);
  const title = board.final ? t(top.length > 1 ? "{name} win January" : "{name} wins January", { name: esc(top.join(t(" and "))) }) : t("Final results are close");
  const notes = [];
  if (!board.final) notes.push(t("Someone's last day is still running. Check back after their midnight."));
  else if (top.length === 1 && order.filter(p => p.done === best).length > 1) notes.push(t("It was a tie, so extra push-ups decided it."));
  const inPot = board.players.filter(p => p.pot), takers = inPot.filter(p => p.pot_rank === 1).map(p => p.name);
  if (board.final && inPot.length > 1) notes.push(`<b>${t(takers.length > 1 ? "{name} split the {n} zł pot." : "{name} wins the {n} zł pot.", { name: esc(takers.join(t(" and "))), n: num(inPot.length * board.challenge.stake) })}</b>`);
  notes.push(t("Your days done: {days}. Your extra push-ups: {extra}.", { days: me.done, extra: num(board.my_extra) }));
  return `<div class="winner"><h1>${title}</h1>${notes.map(n => `<p>${n}</p>`).join("")}</div>`;
}

// ---------- Logging ----------
let pending = null;    // kept after a failed send, so trying again can't count twice
async function change(fn, args, done) {
  if (busy) return false;
  busy = true; app.querySelectorAll(".plates button, .undo button, #pot").forEach(b => b.disabled = true);
  try { accept(await call(fn, { p_token: store.get(), ...args })); if (done) toast(done); return true; }
  catch (e) { handle(e); return e.code; }
  finally { busy = false; if (board) home(); }
}
async function log(reps) {
  if (!pending || pending.p_reps !== reps) pending = { p_id: crypto.randomUUID(), p_reps: reps };
  const me = () => sum(board.players.find(p => p.id === board.me).sets), was = me();
  const r = await change("log_set", pending);
  if (r !== "network" && r !== "server") pending = null;
  if (r === true) Athlete.reps(3);
  if (r === true && was < board.challenge.goal && me() >= board.challenge.goal) toast(t("That's 100. Done for today."));
}

// ---------- Pop-up panels ----------
function open(title, html) {
  sheet.innerHTML = `<div class="head"><h2>${esc(title)}</h2><button class="link" id="close">${t("Close")}</button></div>${html}`;
  $("#close").onclick = () => sheet.close();
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener("click", e => { if (e.target === sheet) sheet.close(); });

function openOther() {
  open(t("Add a set"), `<form novalidate><label>${t("Push-ups")}<input name="reps" type="number" inputmode="numeric" min="1" max="500" autofocus></label><p class="error" role="alert"></p><button class="solid">${t("Add push-ups")}</button></form>`);
  onSubmit($("form", sheet), async f => {
    const reps = Number(f.reps);
    if (!Number.isInteger(reps) || reps < 1 || reps > 500) throw { message: t("Enter a number from 1 to 500.") };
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
    <p class="quiet">${t("Your day ends at midnight, {tz} time.", { tz: esc(me.tz.replace(/_/g, " ")) })}</p>
    <h3>${t("Language")}</h3>${langSwitch()}
    ${me.organizer ? `
    <h3>${t("Invite friends")}</h3><p>${t("Share the app link and this code:")}</p><p class="code">${esc(c.invite_code)}</p>
    <button class="link" id="share">${t("Share invite")}</button>
    <h3>${t("Fix a day")}</h3>
    ${canFix ? `<form id="fix" novalidate><label>${t("Player")}<select name="player">${options}</select></label>
      <label>${t("Day")}<input name="day" type="date" min="${c.start}" max="${me.today < c.end ? me.today : c.end}" value="${me.today < c.end ? me.today : c.end}"></label>
      <label>${t("Total for that day")}<input name="total" type="number" inputmode="numeric" min="0" max="5000"></label>
      <p class="error" role="alert"></p><button class="solid">${t("Save total")}</button></form>` : `<p class="quiet">${t("Available once the challenge starts.")}</p>`}
    ${others ? `<h3>${t("Reset a PIN")}</h3><form id="pin" novalidate><label>${t("Player")}<select name="player">${others}</select></label>
      <label>${t("New 6-digit PIN")}<input name="pin" inputmode="numeric" maxlength="6" autocomplete="off"></label><p class="error" role="alert"></p><button class="solid">${t("Reset PIN")}</button></form>
    <h3>${t("Remove a player")}</h3><form id="remove" novalidate><label>${t("Player")}<select name="player">${others}</select></label><p class="error" role="alert"></p><button class="solid">${t("Remove player")}</button></form>` : ""}` : ""}
    <p style="margin-top:26px"><button class="link danger" id="out">${t("Sign out")}</button></p>`);

  const save = async (fn, args, text) => { accept(await call(fn, { p_token: store.get(), ...args })); home(); sheet.close(); toast(text); };
  const nameOf = id => board.players.find(p => p.id === id).name;
  wireLang(sheet, () => { home(); openMenu(); });
  if ($("#share")) $("#share").onclick = async () => {
    const text = t("Join the Hundo Challenge, 100 push-ups a day all January: {link}\nInvite code: {code}", { link, code: c.invite_code });
    try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); toast(t("Invite copied")); } }
    catch (e) { if (e.name !== "AbortError") toast(t("Couldn't share. Copy the code instead.")); }
  };
  if ($("#fix")) onSubmit($("#fix"), f => {
    if (!/^\d+$/.test(f.total)) throw { message: t("Enter a total from 0 to 5000.") };
    if (!f.day) throw { message: t("Pick a day.") };
    return save("organizer_set_day", { p_player: f.player, p_day: f.day, p_total: +f.total }, t("Total saved"));
  });
  if ($("#pin")) onSubmit($("#pin"), f => save("organizer_reset_pin", { p_player: f.player, p_pin: f.pin }, t("PIN reset for {name}", { name: nameOf(f.player) })));
  if ($("#remove")) onSubmit($("#remove"), async f => {
    if (confirm(t("Remove {name} and all their push-ups? This can't be undone.", { name: nameOf(f.player) }))) await save("organizer_remove_player", { p_player: f.player }, t("Player removed"));
  });
  $("#out").onclick = async () => {
    const token = store.get(); store.set(null); board = null; version++; shown = 0; sheet.close(); gate("in");
    try { await call("sign_out", { p_token: token }); } catch {}
  };
}

// ---------- Start ----------
$(".loading").textContent = t("Loading…");
if (!cfg.supabaseUrl || !cfg.supabaseKey) {
  app.innerHTML = `<div class="gate"><h2>${t("Almost ready")}</h2><p style="margin-top:12px">${t("The organizer still needs to connect the database. The steps are in README.md.")}</p></div>`;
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
