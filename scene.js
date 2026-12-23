"use strict";
// The gym behind the app, and the athlete who does a push-up when you log a set.
const GYM = (() => {
  const plate = (x, y, r, c) => `<rect x="${x}" y="${y - r}" width="9" height="${r * 2}" rx="2.5" fill="${c}"/><rect x="${x}" y="${y - r}" width="2.5" height="${r * 2}" rx="1" fill="#fff" opacity=".16"/>`;
  const rack = (x, flip) => `<g transform="translate(${x} 0)${flip ? " scale(-1 1)" : ""}">
    <path d="M22 130V460M92 150V460M22 134L92 152M22 250L92 256M8 460H108" stroke="#0f0f0f" stroke-width="11" fill="none"/>
    <path d="M19 130V460M89.500 150V460" stroke="#4a4a4a" stroke-width="2" fill="none"/>
    ${Array.from({ length: 14 }, (_, i) => `<circle cx="22" cy="${152 + i * 21}" r="2" fill="#6a6a6a"/>`).join("")}
    <rect x="-60" y="226" width="196" height="5" rx="2" fill="#b5b5b5"/>
    ${plate(108, 228, 44, "#f4f4f4")}${plate(119, 228, 44, "#2b2b2b")}${plate(130, 228, 30, "#8d8d8d")}</g>`;
  const bell = (x, y, c) => `<rect x="${x + 7}" y="${y + 6}" width="13" height="4" fill="#b5b5b5"/><rect x="${x}" y="${y}" width="9" height="16" rx="2.500" fill="${c}"/><rect x="${x + 18}" y="${y}" width="9" height="16" rx="2.500" fill="${c}"/>`;
  const kettle = (x, c) => `<path d="M${x - 8} 436q-4-22 8-22t8 22" fill="none" stroke="${c}" stroke-width="5"/><circle cx="${x}" cy="445" r="15" fill="${c}"/><path d="M${x - 10} 438a13 13 0 0 1 9-6" stroke="#fff" stroke-width="2" opacity=".3" fill="none"/>`;
  return `<svg class="gym" viewBox="0 0 480 500" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <defs>
      <linearGradient id="wall" x2="0" y2="1"><stop stop-color="#1c1c1c"/><stop offset="1" stop-color="#3b3b3b"/></linearGradient>
      <linearGradient id="beam" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".2"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
      <radialGradient id="pool"><stop stop-color="#fff" stop-opacity=".3"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="480" height="500" fill="url(#wall)"/>
    <path d="M0 90H480M0 170H480M0 250H480M0 330H480M0 410H480M80 0V90M240 0V90M400 0V90M160 90V170M320 90V170M80 170V250M240 170V250M400 170V250M160 250V330M320 250V330M80 330V410M240 330V410M400 330V410" stroke="#0f0f0f" stroke-width="2" opacity=".5"/>
    <path d="M34 0H196L480 284V446Z" fill="#d7ff00"/><path d="M262 0H318L480 162V218Z" fill="#d7ff00"/><path d="M0 330L128 458H0Z" fill="#d7ff00"/>
    ${rack(-22)}${rack(502, true)}
    <g><path d="M136 402H344M136 434H344M144 396V460M336 396V460" stroke="#0f0f0f" stroke-width="6"/>
      ${[0, 1, 2, 3, 4, 5].map(i => bell(148 + i * 32, 383, ["#e9e9e9", "#0f0f0f"][i % 2]) + bell(148 + i * 32, 415, ["#0f0f0f", "#8d8d8d"][i % 2])).join("")}</g>
    ${kettle(112, "#8d8d8d")}${kettle(368, "#0f0f0f")}
    <path d="M100 0L-10 460H250L140 0ZM340 0L230 460H490L380 0Z" fill="url(#beam)"/>
    <path d="M92 0H148L140 14H100ZM332 0H388L380 14H340Z" fill="#fff"/>
    <rect y="458" width="480" height="42" fill="#191919"/><rect y="456" width="480" height="3" fill="#0b0b0b"/>
    <ellipse cx="240" cy="476" rx="230" ry="26" fill="url(#pool)"/>
  </svg>`;
})();

// A 3D athlete, rendered frame by frame. still.webp is the top of the push-up, moves.webp has the way down
// (3 across, 6 down). Going up plays the same frames backwards.
const Athlete = (() => {
  const W = 900, H = 390, COLS = 3, FRAMES = 18, still = matchMedia("(prefers-reduced-motion: reduce)");
  const base = new URL("athlete/", document.currentScript.src).href;
  let depth = 0, queue = 0, start = 0, frame = 0, loop = false, moves = null;
  const top = new Image();
  top.onload = () => {
    draw();
    if (still.matches) return;
    const m = new Image();      // the bigger file waits until the first picture is on screen
    m.src = base + "moves.webp";
    m.decode().then(() => { moves = m; if (loop) go(); }, () => {});
  };
  top.src = base + "still.webp";
  function draw() {
    const g = document.getElementById("athlete")?.getContext("2d"), i = Math.round(depth * (FRAMES - 1));
    if (!g || !top.complete || !top.naturalWidth) return;
    g.clearRect(0, 0, W, H);
    if (i && moves) g.drawImage(moves, i % COLS * W, Math.floor(i / COLS) * H, W, H, 0, 0, W, H);
    else g.drawImage(top, 0, 0, W, H);
  }
  function step(now) {
    const time = loop ? 1900 : 900, k = Math.min((now - start) / time, 1);
    depth = (1 - Math.cos(k * 2 * Math.PI)) / 2;
    draw();
    if (k === 1) { start = now; queue = Math.max(0, queue - 1); }
    frame = (queue || loop) && document.getElementById("athlete") ? requestAnimationFrame(step) : (depth = 0, draw(), 0);
  }
  function go() { if (!frame && moves && !still.matches) { start = performance.now(); frame = requestAnimationFrame(step); } }
  return {
    html: `<canvas class="athlete" id="athlete" width="${W}" height="${H}" aria-hidden="true"></canvas>`,
    show(looping) { loop = looping; if (loop) go(); draw(); },
    reps(n) { queue = n; go(); }
  };
})();
