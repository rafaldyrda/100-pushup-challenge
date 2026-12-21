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

const Athlete = (() => {
  const TOE = [34, 121], HAND = [236, 122], ARM = 37, still = matchMedia("(prefers-reduced-motion: reduce)");
  let depth = 0, queue = 0, start = 0, frame = 0, loop = false;
  // Outline around two circles of different size: one tapered limb.
  const limb = ([x1, y1], r1, [x2, y2], r2) => {
    const a = Math.atan2(y2 - y1, x2 - x1), b = Math.acos((r1 - r2) / Math.max(Math.hypot(x2 - x1, y2 - y1), 1));
    const at = (x, y, r, q) => `${(x + r * Math.cos(q)).toFixed(1)} ${(y + r * Math.sin(q)).toFixed(1)}`;
    return `M${at(x1, y1, r1, a + b)}A${r1} ${r1} 0 1 1 ${at(x1, y1, r1, a - b)}L${at(x2, y2, r2, a - b)}A${r2} ${r2} 0 0 1 ${at(x2, y2, r2, a + b)}Z`;
  };
  const shape = (d, fill) => `<path d="${d}" fill="${fill}"/>`;
  function arm(sh, hand, skin, sleeve) {
    const dx = hand[0] - sh[0], dy = hand[1] - sh[1], d = Math.min(Math.hypot(dx, dy), ARM * 2 - .5), h = Math.sqrt(ARM * ARM - d * d / 4), l = Math.hypot(dx, dy);
    const el = [(sh[0] + hand[0]) / 2 - dy / l * h, (sh[1] + hand[1]) / 2 + dx / l * h];   // elbow points back
    const mid = [sh[0] + (el[0] - sh[0]) * .5, sh[1] + (el[1] - sh[1]) * .5];
    return shape(limb(sh, 8.5, el, 6.2), skin) + shape(limb(el, 6.4, hand, 4), skin) + shape(limb(sh, 10, mid, 8.6), sleeve)
      + `<path d="M${hand[0] - 5} 125.500q0-6 6-6h7q7 0 9 6z" fill="${skin}"/>`;
  }
  function draw() {
    const g = document.getElementById("athlete");
    if (!g) return;
    const a = -(17.2 - 11.2 * depth) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const on = (along, up = 0) => [TOE[0] + along * c + up * s, TOE[1] - 6 + along * s - up * c];
    const ankle = on(8), knee = on(66, -1), hip = on(122, 5), waist = on(146, 3), chest = on(180, 1), sh = on(196, 0), neck = on(212, 5), head = on(227, 7);
    const face = 6 - 4 * depth, deg = a * 180 / Math.PI;
    g.innerHTML = `<ellipse cx="140" cy="126" rx="${118 + 6 * depth}" ry="5" fill="#000" opacity=".45"/>`
      + arm([sh[0] + 7, sh[1] + 1], [HAND[0] + 10, 121], "#8d5a3c", "#b9b9b9")
      + shape(limb([ankle[0] + 7, ankle[1] + 1], 5, [knee[0] + 4, knee[1] + 2], 7.5), "#8d5a3c")
      + `<path d="M${TOE[0] - 5} 125.500q-3-13 1-22q7-3 11 3l-1 9q3 5 3 10z" fill="#d7ff00"/><path d="M${TOE[0] - 5} 125.500h14v-3h-14.500z" fill="#fff"/>`
      + shape(limb(ankle, 5.6, on(38, 1), 8.6) + limb(on(38, 1), 8.6, knee, 7.8), "#b9774f")
      + shape(limb(knee, 8, hip, 13), "#b9774f") + shape(limb(on(82, 0), 10.4, hip, 14), "#0f0f0f")
      + shape(limb(hip, 13.6, waist, 12.4), "#0f0f0f") + shape(limb(on(134, 4), 13, chest, 16.5) + limb(chest, 16.5, sh, 12.5), "#fafafa")
      + shape(limb(sh, 8, head, 7), "#b9774f")
      + `<g transform="translate(${head[0].toFixed(1)} ${head[1].toFixed(1)}) rotate(${(deg + face + 12).toFixed(1)})"><ellipse rx="13" ry="10.500" fill="#b9774f"/><path d="M-13 2C-15-10-4-14 5-11.500 12-9 13-5 13-2 7-6 2-6-2-3-5 1-6 6-10 7Z" fill="#1c1210"/><ellipse cx="-2.500" cy="1.500" rx="2.400" ry="3" fill="#8d5a3c"/><path d="M-13.500-2Q-1-8.500 13-3.500" stroke="#d7ff00" stroke-width="3.400" fill="none"/></g>`
      + arm(sh, HAND, "#b9774f", "#dedede");
  }
  function step(now) {
    const time = loop ? 1900 : 620, k = Math.min((now - start) / time, 1);
    depth = (1 - Math.cos(k * 2 * Math.PI)) / 2;
    draw();
    if (k === 1) { start = now; queue = Math.max(0, queue - 1); }
    frame = (queue || loop) && document.getElementById("athlete") ? requestAnimationFrame(step) : (depth = 0, draw(), 0);
  }
  function go() { if (!frame && !still.matches) { start = performance.now(); frame = requestAnimationFrame(step); } }
  return {
    svg: `<svg class="athlete" viewBox="14 32 268 98" aria-hidden="true"><g id="athlete"></g></svg>`,
    show(looping) { loop = looping; if (loop) go(); draw(); },
    reps(n) { queue = n; go(); }
  };
})();
