"use strict";
// The app creator's page: every team and how many players it has. It has its own password, separate from any player account.
const cfg = window.APP_CONFIG, KEY = "pushups.owner", $ = s => document.querySelector(s), app = $("#app");
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const num = n => Number(n).toLocaleString(lang);
const TEAM_MAX = 50;
let memory = null, data = null;
const store = {
  get() { try { return localStorage.getItem(KEY); } catch { return memory; } },
  set(v) { memory = v; try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch {} }
};

async function call(fn, args) {
  let res, out;
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
  try {
    res = await fetch(cfg.supabaseUrl + "/rest/v1/rpc/" + fn, {
      method: "POST", headers: { "Content-Type": "application/json", apikey: cfg.supabaseKey }, body: JSON.stringify(args), cache: "no-store", signal: stop.signal
    });
    out = await res.json();
  } catch { throw { message: t("Can't reach the scoreboard. Check your connection and try again.") }; }
  finally { clearTimeout(timer); }
  if (!res.ok) throw { message: t("Something went wrong. Try again.") };
  if (out.error) throw { code: out.error, message: t(out.message) };
  return out;
}

const bar = () => `<div class="top"><a class="link" href="../">${t("Back to the app")}</a><button class="link" id="lang" lang="${lang === "pl" ? "en" : "pl"}">${lang === "pl" ? "English" : "Polski"}</button></div>`;
function wire(redraw) {
  document.title = t("All teams");
  $("#lang").onclick = () => { setLang(lang === "pl" ? "en" : "pl"); redraw(); };
}

// setup: the one-time code from the setup link, if there is one
function gate(setup, message = "") {
  app.innerHTML = `${bar()}<h1>${t("All teams")}</h1>
    <p class="lead-in">${t(setup ? "Choose a password for this page. Only you should know it." : "This page is only for the creator of the app.")}</p>
    <form novalidate><input type="text" name="username" value="owner" autocomplete="username" hidden>
      <label>${t(setup ? "New password" : "Password")}${setup ? `<small>${t("At least 10 characters. Don't reuse one from another account.")}</small>` : ""}
        <span class="secret"><input name="pin" type="password" maxlength="72" autocomplete="${setup ? "new" : "current"}-password" autocapitalize="none" autocorrect="off" spellcheck="false" required><button type="button" class="link" id="peek" aria-pressed="false">${t("Show")}</button></span></label>
      ${setup ? `<label>${t("Type it again")}<input name="again" type="password" maxlength="72" autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>` : ""}
      <p class="error" role="alert">${esc(message)}</p>
      <button class="solid">${t(setup ? "Save password" : "Sign in")}</button></form>`;
  wire(() => gate(setup));
  const form = $("form");
  // Shows or hides what was typed, in both boxes when choosing a password.
  $("#peek").onclick = e => {
    const show = form.elements.pin.type === "password";
    ["pin", "again"].forEach(n => { if (form.elements[n]) form.elements[n].type = show ? "text" : "password"; });
    e.target.textContent = t(show ? "Hide" : "Show"); e.target.setAttribute("aria-pressed", show);
  };
  form.onsubmit = async e => {
    e.preventDefault();
    const button = $("button.solid"), pin = form.elements.pin.value;
    if (button.disabled) return;
    if (setup && pin !== form.elements.again.value) { $(".error").textContent = t("The two passwords don't match."); return; }
    button.disabled = true; $(".error").textContent = "";
    try {
      const r = await call(setup ? "owner_setup" : "owner_sign_in", setup ? { p_code: setup, p_pin: pin } : { p_pin: pin });
      store.set(r.token); history.replaceState(null, "", location.pathname); await load();
    } catch (err) { if (err.code === "code") { history.replaceState(null, "", location.pathname); gate("", err.message); } else $(".error").textContent = err.message; }
    finally { button.disabled = false; }
  };
}

const day = (d, options) => new Date(d).toLocaleDateString(lang, options);
function show() {
  const today = new Date(), iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const months = new Map();
  data.list.forEach(c => months.set(c.start, [...months.get(c.start) || [], c]));
  app.innerHTML = `${bar()}<h1>${t("All teams")}</h1>
    <div class="totals">${[["Teams", data.teams], ["Players", data.players], ["Active in the last 7 days", data.active]].map(([a, n]) => `<div><b>${num(n)}</b><span>${t(a)}</span></div>`).join("")}</div>
    <p class="quiet">${t("Active means they logged a set.")}</p>
    ${[...months].map(([start, list]) => {
      const name = day(start + "T00:00Z", { month: "long", year: "numeric", timeZone: "UTC" });
      return `<section><h2>${esc(name)}</h2><p class="quiet">${t(iso < start ? "Not started yet" : iso > list[0].end ? "Finished" : "Running now")}. ${t("Teams: {teams}, players: {players}", { teams: num(list.length), players: num(list.reduce((n, c) => n + c.players, 0)) })}</p>
        <ul class="teams-list">${list.map(c => `<li><b class="${c.team ? "" : "none"}">${c.team ? esc(c.team) : t("No team name yet")}</b>
          <small>${t("Active: {n}. Created {day}.", { n: num(c.active), day: day(c.created, { day: "numeric", month: "short" }) })}</small>
          <strong>${num(c.players)}<small>${t("of {max}", { max: TEAM_MAX })}</small></strong></li>`).join("")}</ul></section>`;
    }).join("") || `<p class="lead-in">${t("No teams yet.")}</p>`}
    ${data.teams > data.list.length ? `<p class="quiet">${t("Showing the {n} newest teams.", { n: num(data.list.length) })}</p>` : ""}
    <p class="foot"><button class="link" id="again">${t("Refresh")}</button><button class="link" id="out">${t("Sign out")}</button></p>`;
  wire(show);
  $("#again").onclick = async e => { e.target.disabled = true; await load(); };
  $("#out").onclick = () => { const p_owner = store.get(); store.set(null); data = null; gate(); call("owner_sign_out", { p_owner }).catch(() => {}); };
}

async function load() {
  const token = store.get();
  if (!token) return gate();
  try { const r = await call("owner_teams", { p_owner: token }); if (token !== store.get()) return; data = r; show(); }
  catch (e) {
    if (token !== store.get()) return;
    if (e.code === "owner") { store.set(null); data = null; return gate("", e.message); }
    app.innerHTML = `${bar()}<h1>${t("All teams")}</h1><p class="error" role="alert" style="margin:18px 0">${esc(e.message)}</p><button class="solid" id="retry">${t("Try again")}</button>`;
    wire(load); $("#retry").onclick = load;
  }
}

const setup = (location.hash.match(/^#setup=([A-Za-z0-9]{20,})$/) || [])[1];
setup ? gate(setup) : load();
document.addEventListener("visibilitychange", () => { if (!document.hidden && data) load(); });
