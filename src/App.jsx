import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import defaultDummyGroups from "../test.json";
import { Capacitor } from "@capacitor/core";
import { Clipboard } from "@capacitor/clipboard";
import { Share } from "@capacitor/share";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";

/* ─────────────────────────────────────────────────────────────
   Palettes
───────────────────────────────────────────────────────────── */
const TILE_PAL = [
  { bg: "#F6D365", tx: "#2d2d2d" }, { bg: "#F8B878", tx: "#2d2d2d" },
  { bg: "#D6E681", tx: "#2d2d2d" }, { bg: "#6ED6B8", tx: "#12302a" },
  { bg: "#72D6D0", tx: "#123032" }, { bg: "#78C7F2", tx: "#123047" },
  { bg: "#7EA7F2", tx: "#fff" }, { bg: "#9E96E8", tx: "#fff" },
  { bg: "#62C89A", tx: "#113225" }, { bg: "#C7B8F5", tx: "#272044" },
];

const GROUP_PAL = [
  { section: "#1a1228", accent: "#A29BFE", glow: "rgba(162,155,254,0.18)" },
  { section: "#0d1f2d", accent: "#48DBFB", glow: "rgba(72,219,251,0.15)" },
  { section: "#0d241e", accent: "#1DD1A1", glow: "rgba(29,209,161,0.15)" },
  { section: "#261520", accent: "#FD79A8", glow: "rgba(253,121,168,0.15)" },
  { section: "#22180d", accent: "#FF9F43", glow: "rgba(255,159,67,0.15)" },
  { section: "#251515", accent: "#FF6B6B", glow: "rgba(255,107,107,0.15)" },
  { section: "#1a1f0d", accent: "#FECA57", glow: "rgba(254,202,87,0.15)" },
  { section: "#0f1a2a", accent: "#54A0FF", glow: "rgba(84,160,255,0.15)" },
];

/* ─────────────────────────────────────────────────────────────
   Helpers
───────────────────────────────────────────────────────────── */
let _seq = 0;
const uid = () => `${Date.now()}_${++_seq}`;

const mkCounter = (name, ci) => ({ id: uid(), name, count: 0, colorIndex: ci % TILE_PAL.length });
const mkGroup   = (name, ci, counters = []) => ({ id: uid(), name, colorIndex: ci % GROUP_PAL.length, counters });

/** Max stored / displayed length for counter names on tiles. */
const COUNTER_NAME_MAX = 20;

const clampCounterName = (name) => String(name ?? "").trim().slice(0, COUNTER_NAME_MAX);

/** Same shape as "Load ↑" — normalize JSON export into app state. */
function parseGroupsArray(arr) {
  return arr.map(g => ({
    id: g.id || uid(),
    name: String(g.name || "Group"),
    colorIndex: Number(g.colorIndex) || 0,
    counters: Array.isArray(g.counters)
      ? g.counters.map(c => ({
          id: c.id || uid(),
          name: clampCounterName(c.name) || "Counter",
          count: Number(c.count) || 0,
          colorIndex: Number(c.colorIndex) || 0,
        }))
      : [],
  }));
}

const DEFAULT_GROUPS =
  Array.isArray(defaultDummyGroups) && defaultDummyGroups.length
    ? parseGroupsArray(defaultDummyGroups)
    : [mkGroup("Main", 0, [mkCounter("Alpha", 0), mkCounter("Beta", 1)])];

const updateCounter = (groups, cid, fn) =>
  groups.map(g => ({ ...g, counters: g.counters.map(c => c.id === cid ? fn(c) : c) }));

const MAX_HISTORY = 60;
const HOLD_MS     = 520;
/** Cancel long-press if finger moved farther (px); avoids clash with vertical scroll / swipe */
const HOLD_MOVE_MAX_PX = 16;
const GROUPS_KEY = "counter.groups.v1";
const SETTINGS_KEY = "counter.settings.v1";
const WEB_FILES_KEY = "counter.files.v1";
const APP_FILE_DIR = "counter-json";
const GRID_MAX_CAP = 16;
/** Min touch target width per tile (columns upper bound). */
const GRID_TILE_MIN_PX = 66;
/** Target max tile width — drives minimum column count on wide viewports (matches ~150px column heuristic in layout). */
const GRID_TILE_MAX_PX = 150;
/** Horizontal padding subtracted from viewport width (approx .app gutters). */
const GRID_VIEWPORT_INSET = 28;
const TILE_NAME_MAX_CHARS_PER_LINE = 8;
const TILE_NAME_MIN_SCALE = 0.6;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Min / max column counts from current viewport width (tile size bounds). */
const getGridBounds = () => {
  const width = typeof window === "undefined" ? 480 : window.innerWidth;
  const w = Math.max(1, width - GRID_VIEWPORT_INSET);
  let maxGrid = Math.floor(w / GRID_TILE_MIN_PX);
  let minGrid = Math.ceil(w / GRID_TILE_MAX_PX);
  maxGrid = clamp(maxGrid, 1, GRID_MAX_CAP);
  minGrid = clamp(minGrid, 1, GRID_MAX_CAP);
  if (minGrid > maxGrid) minGrid = maxGrid;
  return { minGrid, maxGrid };
};
const sanitizeJsonFileName = (name) => {
  const base = String(name || "").trim().replace(/\.json$/i, "").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "");
  return `${base || "counters"}.json`;
};
const defaultJsonFileName = () => {
  const stamp = new Date().toISOString().slice(0, 10);
  return `counters-${stamp}.json`;
};
const readSettings = () => {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch (_) {
    return {};
  }
};
const readSavedGroups = () => {
  try {
    const raw = localStorage.getItem(GROUPS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parseGroupsArray(parsed);
  } catch (_) {
    return null;
  }
};
const readWebFiles = () => {
  try {
    const raw = localStorage.getItem(WEB_FILES_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch (_) {
    return {};
  }
};
const writeWebFiles = (files) => localStorage.setItem(WEB_FILES_KEY, JSON.stringify(files));
const hexToRgba = (hex, alpha) => {
  const clean = String(hex).replace("#", "");
  if (clean.length !== 6) return hex;
  const value = Number.parseInt(clean, 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgba(${r},${g},${b},${alpha})`;
};

/** Approx. uppercase condensed chars that fit one tile row at base name size. */
const maxCharsPerNameLine = () => TILE_NAME_MAX_CHARS_PER_LINE;

const getTileNameFitScale = (lines, maxPL) => {
  const longest = Math.max(...lines.map(line => line.length), 1);
  return longest <= maxPL ? 1 : clamp(maxPL / longest, TILE_NAME_MIN_SCALE, 1);
};

/**
 * Two lines max: prefer break at space; keep long words whole and scale them down if needed.
 * Returns display text (newline between lines) and --tile-name-scale (name only; never inherited by .tcount).
 */
function layoutCounterNameForTile(name, gridSize) {
  const s = clampCounterName(name);
  const maxPL = maxCharsPerNameLine(gridSize);
  if (s.length <= maxPL) {
    return { text: s, "--tile-name-scale": 1 };
  }
  if (!/\s/.test(s)) {
    return { text: s, "--tile-name-scale": getTileNameFitScale([s], maxPL) };
  }
  let bestK = 1;
  let bestScore = Infinity;
  let bestBal = Infinity;
  for (let k = 1; k < s.length; k++) {
    if (!/\s/.test(s[k - 1])) continue;
    const line1 = s.slice(0, k).trimEnd();
    const line2 = s.slice(k).replace(/^\s+/, "");
    if (!line2) continue;
    const score = Math.max(line1.length, line2.length);
    const bal = Math.abs(k - s.length / 2);
    if (
      score < bestScore ||
      (score === bestScore && bal < bestBal)
    ) {
      bestScore = score;
      bestBal = bal;
      bestK = k;
    }
  }
  const l1 = s.slice(0, bestK).trimEnd();
  const l2 = s.slice(bestK).replace(/^\s+/, "");
  const fit = getTileNameFitScale([l1, l2], maxPL);
  return { text: `${l1}\n${l2}`, "--tile-name-scale": fit };
}

function getCounterNameTileDisplay(name, gridSize) {
  const lay = layoutCounterNameForTile(name, gridSize);
  return {
    text: lay.text,
    style: { whiteSpace: "pre-line", "--tile-name-scale": lay["--tile-name-scale"] },
  };
}

/* ─────────────────────────────────────────────────────────────
   HoldRing
───────────────────────────────────────────────────────────── */
const R = 44, CIRC = 2 * Math.PI * R;
function HoldRing({ active, color = "rgba(255,255,255,0.3)" }) {
  return (
    <svg viewBox="0 0 100 100"
      style={{ position:"absolute",inset:0,width:"100%",height:"100%",pointerEvents:"none",overflow:"visible" }}>
      <circle cx="50" cy="50" r={R} fill="none" stroke={color} strokeWidth="5"
        strokeDasharray={CIRC} strokeDashoffset={active ? 0 : CIRC}
        strokeLinecap="round" transform="rotate(-90 50 50)"
        style={{ transition: active ? `stroke-dashoffset ${HOLD_MS}ms linear` : "none" }} />
    </svg>
  );
}

/* ─────────────────────────────────────────────────────────────
   Report (print in browser, share sheet in native app)
───────────────────────────────────────────────────────────── */
function escapeXmlText(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Pie chart for print: slice angle ∝ count within group; label = name + count on slice (or outside if tiny). */
function buildPrintGroupPieSvg(sorted, pickPal) {
  const r = 102;
  const rLabel = 62;
  const rrOut = r + 52;
  const total = sorted.reduce((sum, c) => sum + c.count, 0);
  if (!sorted.length || total <= 0) {
    const W0 = 228;
    const H0 = 248;
    const cx0 = W0 / 2;
    const cy0 = H0 / 2;
    const pieW = 232;
    return `<div class="pie-wrap"><svg viewBox="0 0 ${W0} ${H0}" width="${pieW}" height="${Math.round((pieW * H0) / W0)}" xmlns="http://www.w3.org/2000/svg" overflow="visible"><circle cx="${cx0}" cy="${cy0}" r="${r}" fill="#f0f0f0" stroke="#e2e2e2"/><text x="${cx0}" y="${cy0}" text-anchor="middle" dominant-baseline="middle" fill="#aaa" font-size="15" font-family="Barlow Condensed,sans-serif">No counts</text></svg></div>`;
  }

  const n = sorted.length;
  const fsNameRaw = n > 10 ? 8 : n > 7 ? 9 : n > 5 ? 10 : 11;
  const fsCountRaw = fsNameRaw + 4;
  const fsName = Math.round(fsNameRaw * 1.5);
  const fsCount = Math.round(fsCountRaw * 1.5);
  const minLabelSlice = 0.085 * 2 * Math.PI;
  const textPadY = Math.ceil(fsName * 0.55 + fsCount * 1.35) + 6;
  const padTop = 14;
  const padBot = 18;

  let angle = -Math.PI / 2;
  const smallMids = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const slice = (c.count / total) * 2 * Math.PI;
    const a0 = angle;
    const a1 = angle + slice;
    const mid = (a0 + a1) / 2;
    if (slice < minLabelSlice) smallMids.push(mid);
    angle = a1;
  }

  let W = 380;
  let H = 430;
  let cx;
  let cy;
  if (!smallMids.length) {
    const vPad = Math.ceil(fsName * 0.7 + fsCount * 1.25 + 14);
    H = Math.max(236, 2 * r + 2 * vPad);
    W = Math.max(220, 2 * r + 36);
    cx = W / 2;
    cy = H / 2;
  } else {
    cx = W / 2;
    const baseCy = H * 0.52;
    let cyShift = 0;
    for (const mid of smallMids) {
      const ly = baseCy + rrOut * Math.sin(mid);
      const top = ly - textPadY;
      if (top < padTop) cyShift = Math.max(cyShift, padTop - top);
    }
    cy = baseCy + cyShift;
    let maxBot = 0;
    for (const mid of smallMids) {
      const ly = cy + rrOut * Math.sin(mid);
      maxBot = Math.max(maxBot, ly + textPadY * 0.85);
    }
    if (maxBot > H - padBot) H = Math.ceil(maxBot + padBot + 8);
  }

  angle = -Math.PI / 2;
  const paths = [];
  const insideTexts = [];
  const outsideItems = [];

  sorted.forEach((c) => {
    const slice = (c.count / total) * 2 * Math.PI;
    const tp = pickPal(c);
    const a0 = angle;
    const a1 = angle + slice;
    const x1 = cx + r * Math.cos(a0);
    const y1 = cy + r * Math.sin(a0);
    const x2 = cx + r * Math.cos(a1);
    const y2 = cy + r * Math.sin(a1);
    const largeArc = slice > Math.PI ? 1 : 0;
    paths.push(
      `<path d="M${cx} ${cy}L${x1.toFixed(3)} ${y1.toFixed(3)}A${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(3)} ${y2.toFixed(3)}Z" fill="${tp.bg}" stroke="#ffffff" stroke-width="2"/>`,
    );

    const mid = (a0 + a1) / 2;
    const tx = String(tp.tx || "").toLowerCase();
    const fillTxt = tx === "#fff" || tx === "#ffffff" ? "#ffffff" : "#1a1a2e";
    const nameEsc = escapeXmlText(c.name);

    if (slice >= minLabelSlice) {
      const lx = cx + rLabel * Math.cos(mid);
      const ly = cy + rLabel * Math.sin(mid);
      insideTexts.push(
        `<text x="${lx.toFixed(2)}" y="${ly.toFixed(2)}" text-anchor="middle" fill="${fillTxt}" font-family="Barlow Condensed,sans-serif">` +
          `<tspan x="${lx.toFixed(2)}" dy="-0.5em" font-weight="600" font-size="${fsName}px">${nameEsc}</tspan>` +
          `<tspan x="${lx.toFixed(2)}" dy="1.15em" font-weight="700" font-size="${fsCount}px">${c.count}</tspan></text>`,
      );
    } else {
      const lx0 = cx + rrOut * Math.cos(mid);
      const ly0 = cy + rrOut * Math.sin(mid);
      const wEst = Math.min(168, 10 + String(c.name || "").length * fsName * 0.52 + String(c.count).length * fsCount * 0.55);
      outsideItems.push({ mid, c, nameEsc, lx: lx0, ly: ly0, w: wEst, h: textPadY });
    }
    angle = a1;
  });

  const gap = 7;
  const margin = 10;
  const clampBox = (p) => {
    p.lx = Math.min(W - margin - p.w / 2, Math.max(margin + p.w / 2, p.lx));
    p.ly = Math.min(H - margin - p.h / 2, Math.max(margin + p.h / 2, p.ly));
  };
  for (let iter = 0; iter < 72; iter++) {
    let any = false;
    for (let i = 0; i < outsideItems.length; i++) {
      for (let j = i + 1; j < outsideItems.length; j++) {
        const a = outsideItems[i];
        const b = outsideItems[j];
        const dx = b.lx - a.lx;
        const dy = b.ly - a.ly;
        const minDx = (a.w + b.w) / 2 + gap;
        const minDy = (a.h + b.h) / 2 + gap;
        const overlapX = minDx - Math.abs(dx);
        const overlapY = minDy - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          any = true;
          if (overlapX <= overlapY) {
            const s = (Math.sign(dx) || (i % 2 === 0 ? 1 : -1)) * (overlapX / 2 + 0.5);
            a.lx -= s;
            b.lx += s;
          } else {
            const s = (Math.sign(dy) || 1) * (overlapY / 2 + 0.5);
            a.ly -= s;
            b.ly += s;
          }
        }
      }
    }
    outsideItems.forEach((p) => {
      const d = Math.hypot(p.lx - cx, p.ly - cy);
      const minD = r + 20;
      if (d < minD && d > 1e-3) {
        const s = ((minD - d) / d) * 0.45;
        p.lx += (p.lx - cx) * s;
        p.ly += (p.ly - cy) * s;
        any = true;
      }
      clampBox(p);
    });
    if (!any && iter > 12) break;
  }
  outsideItems.forEach(clampBox);

  const leaderLines = outsideItems.map((p) => {
    const px1 = cx + (r + 4) * Math.cos(p.mid);
    const py1 = cy + (r + 4) * Math.sin(p.mid);
    const dL = Math.hypot(p.lx - cx, p.ly - cy) || 1;
    const vx = (cx - p.lx) / dL;
    const vy = (cy - p.ly) / dL;
    const inward = Math.min(p.h * 0.55 + 12, Math.max(8, dL - r - 6));
    const tx2 = p.lx + vx * inward;
    const ty2 = p.ly + vy * inward;
    return `<line x1="${px1.toFixed(2)}" y1="${py1.toFixed(2)}" x2="${tx2.toFixed(2)}" y2="${ty2.toFixed(2)}" stroke="#a0a0b0" stroke-width="1.35" stroke-linecap="round" opacity="0.92"/>`;
  });

  const outFill = "#1a1a2e";
  const outsideTexts = outsideItems.map(
    (p) =>
      `<text x="${p.lx.toFixed(2)}" y="${p.ly.toFixed(2)}" text-anchor="middle" fill="${outFill}" font-family="Barlow Condensed,sans-serif">` +
        `<tspan x="${p.lx.toFixed(2)}" dy="-0.5em" font-weight="600" font-size="${fsName}px">${p.nameEsc}</tspan>` +
        `<tspan x="${p.lx.toFixed(2)}" dy="1.15em" font-weight="700" font-size="${fsCount}px">${p.c.count}</tspan></text>`,
  );

  const texts = [...insideTexts, ...outsideTexts];

  const pieW = 232;
  const svgH = Math.round((pieW * H) / W);
  return `<div class="pie-wrap"><svg class="pie-svg" viewBox="0 0 ${W} ${H}" width="${pieW}" height="${svgH}" xmlns="http://www.w3.org/2000/svg" overflow="visible" aria-label="Group distribution">${paths.join("")}${leaderLines.join("")}${texts.join("")}</svg></div>`;
}

async function copyText(text) {
  try {
    if (Capacitor.isNativePlatform()) {
      await Clipboard.write({ string: text });
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    }
  } catch (_) {
    /* clipboard unavailable */
  }
}

function buildReportHtml(groups) {
  const now = new Date().toLocaleString();
  const grandTotal = groups.reduce((s, g) => s + g.counters.reduce((a, c) => a + c.count, 0), 0);

  const sections = groups.map(g => {
    const gp = GROUP_PAL[g.colorIndex % GROUP_PAL.length];
    const gTotal = g.counters.reduce((s, c) => s + c.count, 0);
    const sorted = [...g.counters].filter(c => (Number(c.count) || 0) > 0).sort((a, b) => b.count - a.count);
    const rows = sorted.map((c, i) => {
      const tp = TILE_PAL[c.colorIndex % TILE_PAL.length];
      const pct = grandTotal > 0 ? ((c.count / grandTotal) * 100).toFixed(1) : "0.0";
      return `<tr>
        <td>${i + 1}</td>
        <td><span class="dot" style="background:${tp.bg}"></span>${escapeXmlText(c.name)}</td>
        <td><b>${c.count}</b></td><td>${pct}%</td>
      </tr>`;
    }).join("");
    const pieBlock = sorted.length
      ? buildPrintGroupPieSvg(sorted, (c) => TILE_PAL[c.colorIndex % TILE_PAL.length])
      : "";
    return `
      <div class="gsec">
        <div class="ghdr" style="border-left-color:${gp.accent};color:${gp.accent}">
          ${escapeXmlText(g.name)} <span style="color:#999;font-weight:400;font-size:.85rem">— ${gTotal} counts</span>
        </div>
        ${sorted.length ? `<div class="tbl-pie"><table><thead><tr><th>#</th><th>Counter</th><th>Count</th><th>Share</th></tr></thead><tbody>${rows}</tbody></table>${pieBlock}</div>` : `<p class="empty">No counters</p>`}
      </div>`;
  }).join("");

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/>
  <title>Counter Report — ${now}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;600;700&display=swap');
    *{box-sizing:border-box;margin:0;padding:0}body{font-family:'Barlow Condensed',sans-serif;padding:18px 20px;color:#1a1a2e;background:#f8f8fa}
    .report-head{display:grid;grid-template-columns:1fr 1fr;gap:10px 20px;margin-bottom:16px;padding:12px 16px;background:#fff;border:1px solid #e2e2ea;border-radius:10px;box-shadow:0 1px 3px rgba(0,0,0,0.05);align-items:start}
    .report-head-col{display:flex;flex-direction:column;gap:6px;min-width:0}
    .report-head-col.r{align-items:flex-end;text-align:right}
    .report-head .title{font-size:1.25rem;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#1a1a2e;line-height:1.15}
    .report-head .meta{font-size:.92rem;color:#6a6a78;font-weight:500;line-height:1.25}
    .report-head .grand{font-size:.95rem;font-weight:600;color:#4a4a5c;letter-spacing:0.5px;line-height:1.2}
    .report-head .grand b{font-size:1.35rem;font-weight:700;color:#1a1a2e;margin-left:6px;letter-spacing:0}
    @media(max-width:520px){.report-head{grid-template-columns:1fr}.report-head-col.r{align-items:flex-start;text-align:left}}
    @media print{.report-head{grid-template-columns:1fr 1fr;break-inside:avoid}.report-head-col.r{align-items:flex-end;text-align:right}}
    .gsec{margin-bottom:12px;background:#fff;border-radius:8px;overflow:visible;box-shadow:0 2px 8px rgba(0,0,0,0.06)}
    .ghdr{padding:5px 10px;font-size:1.02rem;font-weight:700;letter-spacing:3px;text-transform:uppercase;border-left:4px solid #999;background:#fafafa;line-height:1.2}
    table{width:auto;border-collapse:collapse;flex:0 0 auto;max-width:100%}
    th{text-align:left;font-size:.65rem;letter-spacing:2px;text-transform:uppercase;color:#bbb;padding:5px 10px 6px;border-bottom:2px solid #f0f0f0}
    td{padding:5px 10px;border-bottom:1px solid #f4f4f4;font-size:.98rem;vertical-align:middle}
    .dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:8px;vertical-align:middle}
    .tbl-pie{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-start;justify-content:flex-start;padding:2px 8px 4px}
    .tbl-pie table{min-width:0}
    .pie-wrap{flex:0 0 auto;margin:0;align-self:flex-start;overflow:visible}
    .pie-svg{display:block;overflow:visible;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .empty{padding:10px;color:#ccc;font-size:.85rem;text-align:center}
  </style></head><body>
  <header class="report-head">
    <div class="report-head-col l">
      <span class="title">Counter Report</span>
      <span class="meta">Generated ${escapeXmlText(now)}</span>
    </div>
    <div class="report-head-col r">
      <span class="grand">Grand Total:<b>${grandTotal}</b></span>
    </div>
  </header>
  ${sections}
  </body></html>`;
  return html;
}

/** WebView-friendly print: Android/iOS often block or mishandle `window.open`; iframe uses the system print sheet. */
function printReportFromHtml(html) {
  const runInPopup = () => {
    const w = window.open("", "_blank");
    if (!w) return false;
    w.document.write(html);
    w.document.close();
    const printNow = () => {
      try {
        w.focus();
        w.print();
      } catch (_) {
        /* noop */
      }
    };
    if (w.document.readyState === "complete") printNow();
    else w.onload = printNow;
    return true;
  };

  if (!Capacitor.isNativePlatform() && runInPopup()) return;

  const iframe = document.createElement("iframe");
  iframe.setAttribute("title", "Print preview");
  iframe.style.cssText =
    "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none;z-index:-1";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  doc.open();
  doc.write(html);
  doc.close();
  const win = iframe.contentWindow;
  const cleanup = () => {
    iframe.remove();
  };
  const printNow = () => {
    try {
      win.focus();
      win.print();
    } catch (_) {
      /* noop */
    }
    setTimeout(cleanup, 2500);
  };
  if (doc.readyState === "complete") requestAnimationFrame(printNow);
  else win.onload = () => requestAnimationFrame(printNow);
}

function printFormattedReport(groups) {
  printReportFromHtml(buildReportHtml(groups));
}

async function shareReportAsText(groups) {
  const now = new Date().toLocaleString();
  const grandTotal = groups.reduce((s, g) => s + g.counters.reduce((a, c) => a + c.count, 0), 0);
  const lines = [`Counter Report`, `Generated ${now}`, `Grand Total: ${grandTotal}`, ``];
  for (const g of groups) {
    const gTotal = g.counters.reduce((s, c) => s + c.count, 0);
    lines.push(`── ${g.name} (${gTotal}) ──`);
    const sorted = [...g.counters].filter(c => (Number(c.count) || 0) > 0).sort((a, b) => b.count - a.count);
    sorted.forEach((c, i) => {
      const pct = grandTotal > 0 ? ((c.count / grandTotal) * 100).toFixed(1) : "0.0";
      lines.push(`${i + 1}. ${c.name}: ${c.count} (${pct}%)`);
    });
    lines.push("");
  }
  try {
    await Share.share({
      title: "Counter Report",
      text: lines.join("\n"),
      dialogTitle: "Share report",
    });
  } catch (_) {
    /* dismissed or unavailable */
  }
}

/* ─────────────────────────────────────────────────────────────
   Main
───────────────────────────────────────────────────────────── */
export default function App() {
  const savedSettings = useRef(readSettings()).current;
  const [groups, setGroups] = useState(() => readSavedGroups() || DEFAULT_GROUPS);
  const [history, setHistory] = useState([]);
  const [theme, setTheme] = useState(() => savedSettings.theme === "light" ? "light" : "dark");
  const [minGrid, setMinGrid] = useState(() => getGridBounds().minGrid);
  const [maxGrid, setMaxGrid] = useState(() => getGridBounds().maxGrid);
  const [gridSize, setGridSize] = useState(() => {
    const { minGrid: mn, maxGrid: mx } = getGridBounds();
    const raw = Number(savedSettings.gridSize);
    const saved = Number.isFinite(raw) ? raw : mn;
    return clamp(saved, mn, mx);
  });

  /* tile states */
  const [flashId,       setFlashId]       = useState(null);
  const [holdingTile,   setHoldingTile]   = useState(null);
  const [editingCounter, setEditingCounter] = useState(null); // { id, name }

  /* group states */
  const [holdingGroup,  setHoldingGroup]  = useState(null);

  /* modals */
  const [addingTo,      setAddingTo]      = useState(null); // groupId
  const [addingGroup,   setAddingGroup]   = useState(false);
  const [renaming,      setRenaming]      = useState(null); // { id, name }
  const [newName,       setNewName]       = useState("");

  /* json */
  const [jsonText,  setJsonText]  = useState("");
  const [jsonError, setJsonError] = useState("");
  const [undoFlash, setUndoFlash] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savedFiles, setSavedFiles] = useState([]);
  const [fileStatus, setFileStatus] = useState("");
  const [filesSheetOpen, setFilesSheetOpen] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  /** Measured counter tile width (px) — drives .tcount size to match tile, not column count alone. */
  const [tilePx, setTilePx] = useState(null);
  const appShellRef = useRef(null);

  const tileTimer  = useRef(null);
  const groupTimer = useRef(null);
  const holdGestureOrigin = useRef(null);
  const addInputRef    = useRef(null);
  const renameInputRef = useRef(null);
  const counterEditInputRef = useRef(null);

  /* ── JSON sync ── */
  useEffect(() => {
    setJsonText(JSON.stringify(groups, null, 2));
    localStorage.setItem(GROUPS_KEY, JSON.stringify(groups));
  }, [groups]);

  const measureTilePx = useCallback(() => {
    const root = appShellRef.current;
    if (!root) return;
    const tile = root.querySelector(".ggrid .tile");
    if (!tile) return;
    const w = tile.getBoundingClientRect().width;
    if (w > 0 && Number.isFinite(w)) setTilePx(Math.round(w * 10) / 10);
  }, []);

  useLayoutEffect(() => {
    let raf = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => measureTilePx());
    };
    schedule();
    const root = appShellRef.current;
    let ro;
    if (root && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(schedule);
      ro.observe(root);
    }
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [measureTilePx, groups, gridSize]);

  useEffect(() => {
    document.body.dataset.theme = theme;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ theme, gridSize }));
  }, [theme, gridSize]);

  useEffect(() => {
    const sync = () => {
      const { minGrid: mn, maxGrid: mx } = getGridBounds();
      setMinGrid(mn);
      setMaxGrid(mx);
      setGridSize(sz => clamp(sz, mn, mx));
    };
    const onViewportChange = () => {
      requestAnimationFrame(() => sync());
    };
    sync();
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("orientationchange", onViewportChange);
    return () => {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("orientationchange", onViewportChange);
    };
  }, []);

  /* ── Focus inputs ── */
  useEffect(() => { if ((addingTo || addingGroup) && addInputRef.current) addInputRef.current.focus(); }, [addingTo, addingGroup]);
  useEffect(() => {
    if (!renaming?.id || !renameInputRef.current) return;
    renameInputRef.current.focus();
    renameInputRef.current.select();
  }, [renaming?.id]);
  useEffect(() => {
    if (!editingCounter?.id || !counterEditInputRef.current) return;
    counterEditInputRef.current.focus();
    counterEditInputRef.current.select();
  }, [editingCounter?.id]);

  /* ── History ── */
  const push = useCallback((snap) => {
    setHistory(h => [...h.slice(-MAX_HISTORY + 1), snap]);
  }, []);

  const undo = useCallback(() => {
    setHistory(h => {
      if (!h.length) return h;
      const prev = h[h.length - 1];
      setGroups(prev);
      setUndoFlash(true);
      setTimeout(() => setUndoFlash(false), 300);
      return h.slice(0, -1);
    });
  }, []);

  /* ── Tile hold ── */
  const cancelTileHold = useCallback(() => {
    clearTimeout(tileTimer.current);
    setHoldingTile(null);
    holdGestureOrigin.current = null;
  }, []);
  const cancelGroupHold = useCallback(() => {
    clearTimeout(groupTimer.current);
    setHoldingGroup(null);
    holdGestureOrigin.current = null;
  }, []);

  const onHoldPointerMove = useCallback((e) => {
    const o = holdGestureOrigin.current;
    if (!o) return;
    const dx = e.clientX - o.x;
    const dy = e.clientY - o.y;
    if (dx * dx + dy * dy <= HOLD_MOVE_MAX_PX * HOLD_MOVE_MAX_PX) return;
    cancelTileHold();
    cancelGroupHold();
  }, [cancelTileHold, cancelGroupHold]);

  const startTileHold = useCallback((id) => {
    clearTimeout(tileTimer.current);
    setHoldingTile(id);
    tileTimer.current = setTimeout(() => {
      holdGestureOrigin.current = null;
      setHoldingTile(null);
      const counter = groups.flatMap(g => g.counters).find(c => c.id === id);
      if (counter) {
        setEditingCounter({ id: counter.id, name: clampCounterName(counter.name) });
      }
    }, HOLD_MS);
  }, [groups]);

  const deleteTile = useCallback((cid) => {
    setGroups(prev => { push(prev); return prev.map(g => ({ ...g, counters: g.counters.filter(c => c.id !== cid) })); });
    setEditingCounter(ec => (ec?.id === cid ? null : ec));
  }, [push]);

  const saveCounterRename = useCallback(() => {
    if (!editingCounter) return;
    const id = editingCounter.id;
    const name = clampCounterName(editingCounter.name) || "Counter";
    setGroups(prev => { push(prev); return updateCounter(prev, id, c => ({ ...c, name })); });
    setEditingCounter(null);
  }, [editingCounter, push]);

  const cancelCounterEdit = useCallback(() => setEditingCounter(null), []);

  /* ── Group hold ── */
  const startGroupHold = useCallback((id) => {
    clearTimeout(groupTimer.current);
    setHoldingGroup(id);
    groupTimer.current = setTimeout(() => {
      holdGestureOrigin.current = null;
      setHoldingGroup(null);
      const group = groups.find(g => g.id === id);
      if (group) setRenaming({ id: group.id, name: group.name });
    }, HOLD_MS);
  }, [groups]);

  /* ── Increment ── */
  const increment = useCallback((cid) => {
    setGroups(prev => { push(prev); return updateCounter(prev, cid, c => ({ ...c, count: c.count + 1 })); });
    setFlashId(cid);
    setTimeout(() => setFlashId(null), 180);
  }, [push]);

  /* ── Add counter ── */
  const addCounter = useCallback(() => {
    if (!addingTo) return;
    const name = clampCounterName(newName) || "Counter";
    setGroups(prev => {
      push(prev);
      return prev.map(g => g.id !== addingTo ? g : {
        ...g,
        counters: [...g.counters, mkCounter(name, g.counters.length)],
      });
    });
    setNewName(""); setAddingTo(null);
  }, [addingTo, newName, push]);

  /* ── Add group ── */
  const addGroup = useCallback(() => {
    const name = newName.trim() || "Group";
    setGroups(prev => { push(prev); return [...prev, mkGroup(name, prev.length)]; });
    setNewName(""); setAddingGroup(false);
  }, [newName, push]);

  /* ── Rename group ── */
  const saveRename = useCallback(() => {
    if (!renaming) return;
    const name = renaming.name.trim() || "Group";
    setGroups(prev => { push(prev); return prev.map(g => g.id !== renaming.id ? g : { ...g, name }); });
    setRenaming(null);
  }, [renaming, push]);

  /* ── Delete group ── */
  const deleteGroup = useCallback((gid) => {
    setGroups(prev => { push(prev); return prev.filter(g => g.id !== gid); });
    setRenaming(null);
    setEditingCounter(ec => {
      if (!ec) return null;
      const victim = groups.find(g => g.id === gid);
      return victim?.counters.some(c => c.id === ec.id) ? null : ec;
    });
  }, [groups, push]);

  /* ── JSON load ── */
  const loadJson = useCallback(() => {
    try {
      const parsed = JSON.parse(jsonText);
      if (!Array.isArray(parsed)) throw new Error("Expected array");
      const valid = parseGroupsArray(parsed);
      push(groups);
      setGroups(valid);
      setJsonError("");
    } catch (e) { setJsonError("Invalid JSON: " + e.message); }
  }, [jsonText, groups, push]);

  const ensureNativeFileDir = useCallback(async () => {
    try {
      await Filesystem.mkdir({ path: APP_FILE_DIR, directory: Directory.Data, recursive: true });
    } catch (_) {
      /* directory already exists */
    }
  }, []);

  const refreshSavedFiles = useCallback(async () => {
    if (Capacitor.isNativePlatform()) {
      try {
        await ensureNativeFileDir();
        const result = await Filesystem.readdir({ path: APP_FILE_DIR, directory: Directory.Data });
        const names = (result.files || [])
          .map(file => typeof file === "string" ? file : file.name)
          .filter(name => /\.json$/i.test(name))
          .sort((a, b) => a.localeCompare(b));
        setSavedFiles(names);
      } catch (e) {
        setFileStatus(`Could not read app files: ${e.message}`);
      }
      return;
    }

    setSavedFiles(Object.keys(readWebFiles()).filter(name => /\.json$/i.test(name)).sort((a, b) => a.localeCompare(b)));
  }, [ensureNativeFileDir]);

  useEffect(() => {
    if (filesSheetOpen) void refreshSavedFiles();
  }, [filesSheetOpen, refreshSavedFiles]);

  const saveGroupsToFile = useCallback(async () => {
    const entered = window.prompt("Save counters as JSON file", defaultJsonFileName());
    if (entered === null) return;
    const fileName = sanitizeJsonFileName(entered);
    const data = JSON.stringify(groups, null, 2);

    try {
      if (Capacitor.isNativePlatform()) {
        await ensureNativeFileDir();
        await Filesystem.writeFile({
          path: `${APP_FILE_DIR}/${fileName}`,
          data,
          directory: Directory.Data,
          encoding: Encoding.UTF8,
        });
      } else {
        const files = readWebFiles();
        files[fileName] = data;
        writeWebFiles(files);
      }
      setFileStatus(`Saved ${fileName}`);
      await refreshSavedFiles();
    } catch (e) {
      setFileStatus(`Save failed: ${e.message}`);
    }
  }, [ensureNativeFileDir, groups, refreshSavedFiles]);

  const loadGroupsFromFile = useCallback(async (fileName) => {
    try {
      let data;
      if (Capacitor.isNativePlatform()) {
        const result = await Filesystem.readFile({
          path: `${APP_FILE_DIR}/${fileName}`,
          directory: Directory.Data,
          encoding: Encoding.UTF8,
        });
        data = result.data;
      } else {
        data = readWebFiles()[fileName];
      }

      const parsed = JSON.parse(data);
      if (!Array.isArray(parsed)) throw new Error("Expected array");
      const valid = parseGroupsArray(parsed);
      push(groups);
      setGroups(valid);
      setJsonError("");
      setFileStatus(`Loaded ${fileName}`);
      setSettingsOpen(false);
      setFilesSheetOpen(false);
    } catch (e) {
      setFileStatus(`Load failed: ${e.message}`);
    }
  }, [groups, push]);

  const clearAll = useCallback(() => {
    setGroups(prev => {
      push(prev);
      return [];
    });
    setEditingCounter(null);
    setRenaming(null);
    setAddingTo(null);
    setAddingGroup(false);
    setFilesSheetOpen(false);
    setSettingsOpen(false);
    setClearConfirmOpen(false);
  }, [push]);

  const grandTotal = groups.reduce((s, g) => s + g.counters.reduce((a, c) => a + c.count, 0), 0);
  const canUndo = history.length > 0;

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;600;700;900&family=IBM+Plex+Mono:wght@400;600&display=swap');
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: #0a0a14; min-height: 100vh; font-family: 'Barlow Condensed', sans-serif; }
        body[data-theme="light"] { background: #f4f1ea; }
        .app { max-width: var(--app-max-width, 480px); margin: 0 auto; padding: env(safe-area-inset-top, 0) env(safe-area-inset-right, 0) calc(56px + env(safe-area-inset-bottom, 0)) env(safe-area-inset-left, 0); min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; color: #fff; }
        body[data-theme="light"] .app { color: #171725; }

        /* ── Header ── */
        .hdr { padding: 20px 16px 12px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(255,255,255,0.05); position: relative; }
        .hdr-title { font-size: 1.05rem; font-weight: 700; letter-spacing: 4px; text-transform: uppercase; color: #fff; }
        body[data-theme="light"] .hdr-title { color: #171725; }
        .hdr-total { font-size: 0.75rem; letter-spacing: 2px; color: rgba(255,255,255,0.3); text-transform: uppercase; }
        .hdr-total b { color: #fff; font-size: 1rem; }
        body[data-theme="light"] .hdr { border-bottom-color: rgba(0,0,0,0.08); }
        body[data-theme="light"] .hdr-total { color: rgba(0,0,0,0.42); }
        body[data-theme="light"] .hdr-total b { color: #171725; }
        .hdr-right { display: flex; align-items: center; gap: 10px; }
        .settings-wrap { position: relative; }
        .settings-btn { width: 36px; height: 36px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.09); background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.7); display: flex; align-items: center; justify-content: center; cursor: pointer; }
        .settings-btn svg { width: 19px; height: 19px; }
        body[data-theme="light"] .settings-btn { background: rgba(0,0,0,0.04); border-color: rgba(0,0,0,0.08); color: rgba(0,0,0,0.65); }
        .settings-menu { position: absolute; right: 0; top: 44px; width: min(310px, calc(100vw - 28px)); background: #151525; border: 1px solid rgba(255,255,255,0.1); border-radius: 14px; box-shadow: 0 16px 40px rgba(0,0,0,0.35); padding: 12px; z-index: 100; animation: fadeUp 0.16s ease; }
        body[data-theme="light"] .settings-menu { background: #fffaf2; border-color: rgba(0,0,0,0.09); box-shadow: 0 16px 40px rgba(63,48,28,0.18); }
        .settings-section { padding: 10px 0; border-bottom: 1px solid rgba(255,255,255,0.07); }
        .settings-section:first-child { padding-top: 0; }
        .settings-section:last-child { border-bottom: none; padding-bottom: 0; }
        body[data-theme="light"] .settings-section { border-bottom-color: rgba(0,0,0,0.08); }
        .settings-label { font-size: 0.58rem; font-weight: 700; letter-spacing: 2.3px; text-transform: uppercase; color: rgba(255,255,255,0.33); margin-bottom: 8px; }
        body[data-theme="light"] .settings-label { color: rgba(0,0,0,0.42); }
        .settings-row { display: flex; align-items: center; justify-content: space-between; gap: 9px; }
        .settings-pill { flex: 1; border: 1px solid rgba(255,255,255,0.09); background: rgba(255,255,255,0.05); color: rgba(255,255,255,0.68); border-radius: 9px; padding: 8px; font-family: 'Barlow Condensed', sans-serif; font-size: 0.72rem; font-weight: 700; letter-spacing: 1.6px; text-transform: uppercase; cursor: pointer; }
        .settings-pill.active { background: #fff; color: #0a0a14; }
        body[data-theme="light"] .settings-pill { background: rgba(0,0,0,0.04); border-color: rgba(0,0,0,0.08); color: rgba(0,0,0,0.62); }
        body[data-theme="light"] .settings-pill.active { background: #171725; color: #fff; }
        .grid-step { width: 34px; height: 34px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.09); background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.82); font-size: 1.2rem; cursor: pointer; }
        .grid-step:disabled { opacity: 0.28; cursor: default; }
        .grid-value { min-width: 88px; text-align: center; color: #fff; font-size: 0.76rem; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; }
        .grid-bounds { font-weight: 600; letter-spacing: 0.5px; opacity: 0.45; text-transform: none; }
        body[data-theme="light"] .grid-step { background: rgba(0,0,0,0.04); border-color: rgba(0,0,0,0.08); color: rgba(0,0,0,0.72); }
        body[data-theme="light"] .grid-value { color: #171725; }
        body[data-theme="light"] .grid-bounds { opacity: 0.5; }
        .file-list { display: flex; flex-direction: column; gap: 6px; max-height: 150px; overflow: auto; margin-top: 8px; }
        .file-sheet-list { display: flex; flex-direction: column; gap: 8px; max-height: min(44vh, 300px); overflow-y: auto; margin-bottom: 14px; -webkit-overflow-scrolling: touch; }
        .file-btn { width: 100%; text-align: left; border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.04); color: rgba(255,255,255,0.68); border-radius: 8px; padding: 8px 9px; font-family: 'IBM Plex Mono', monospace; font-size: 0.66rem; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .file-empty, .file-status { font-size: 0.66rem; letter-spacing: 1px; color: rgba(255,255,255,0.35); margin-top: 8px; }
        body[data-theme="light"] .file-btn { background: rgba(0,0,0,0.035); border-color: rgba(0,0,0,0.08); color: rgba(0,0,0,0.64); }
        body[data-theme="light"] .file-empty, body[data-theme="light"] .file-status { color: rgba(0,0,0,0.45); }

        /* ── Toolbar ── */
        .toolbar { display: flex; gap: 8px; padding: 12px 16px 0; }
        .btn { flex: 1; padding: 9px 0; border: none; border-radius: 8px; font-family: 'Barlow Condensed', sans-serif; font-size: 0.82rem; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; cursor: pointer; transition: transform 0.1s, background 0.15s; }
        .btn:active { transform: scale(0.95); }
        .btn-undo { background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.6); border: 1px solid rgba(255,255,255,0.09); }
        .btn-undo:disabled { opacity: 0.28; cursor: default; }
        .btn-undo.flash { background: rgba(255,255,255,0.15); }
        .btn-print, .btn-share, .btn-clear { background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.6); border: 1px solid rgba(255,255,255,0.09); }
        .btn-clear { color: #FF6B6B; border-color: rgba(255,107,107,0.22); }
        body[data-theme="light"] .btn-undo, body[data-theme="light"] .btn-print, body[data-theme="light"] .btn-share, body[data-theme="light"] .btn-clear { background: rgba(0,0,0,0.04); color: rgba(0,0,0,0.58); border-color: rgba(0,0,0,0.08); }
        body[data-theme="light"] .btn-clear { color: #B83434; border-color: rgba(184,52,52,0.22); }

        /* ── Edit hint ── */
        .edit-hint { margin: 10px 16px 0; padding: 7px 14px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; font-size: 0.7rem; letter-spacing: 1.5px; text-transform: uppercase; color: rgba(255,255,255,0.48); text-align: center; animation: fadeUp 0.18s ease; }
        body[data-theme="light"] .edit-hint { background: rgba(0,0,0,0.04); border-color: rgba(0,0,0,0.08); color: rgba(0,0,0,0.48); }
        @keyframes fadeUp { from{opacity:0;transform:translateY(-4px)} to{opacity:1;transform:translateY(0)} }

        /* ── Groups list ── */
        .groups { display: flex; flex-direction: column; gap: 14px; padding: 14px 14px 0; }

        /* ── Group section ── */
        .gsec { border-radius: 14px; overflow: hidden; border: 1px solid rgba(255,255,255,0.07); }

        .ghdr {
          padding: 11px 14px;
          display: flex; align-items: center; justify-content: space-between;
          cursor: pointer; user-select: none;
          position: relative; overflow: hidden;
          -webkit-tap-highlight-color: transparent;
          touch-action: pan-y;
          transition: filter 0.15s;
        }
        .ghdr.holding { filter: brightness(0.75); }

        .ghdr-left { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; margin-right: 10px; }
        .ghdr-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
        .ghdr-title { min-width: 0; flex: 1; }
        .ghdr-name { font-size: 0.78rem; font-weight: 700; letter-spacing: 3px; text-transform: uppercase; }
        .ghdr-hint { font-size: 0.58rem; letter-spacing: 1px; text-transform: uppercase; opacity: 0.35; margin-top: 2px; }
        .ghdr-count { font-size: 0.75rem; font-weight: 700; letter-spacing: 2px; opacity: 0.55; }
        .ghdr-edit-input { width: 100%; min-width: 0; background: rgba(255,255,255,0.08); border: 1px solid currentColor; border-radius: 8px; padding: 7px 9px; font-family: 'Barlow Condensed', sans-serif; font-size: 0.78rem; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; outline: none; color: inherit; }
        .ghdr-edit-actions { display: flex; gap: 7px; flex-shrink: 0; }
        .ghdr-edit-btn { width: 34px; height: 34px; border: none; border-radius: 8px; display: flex; align-items: center; justify-content: center; cursor: pointer; }
        .ghdr-edit-btn:active { transform: scale(0.92); }
        .ghdr-edit-btn svg { width: 18px; height: 18px; }
        .ghdr-save { background: #fff; color: #0a0a14; }
        .ghdr-delete { background: rgba(255,107,107,0.16); color: #FF6B6B; border: 1px solid rgba(255,107,107,0.35); }

        /* group hold ring */
        .ghdr-ring { position: absolute; inset: 0; pointer-events: none; }
        .ghdr-ring svg { width: 100%; height: 100%; }

        /* ── Counter grid inside group ── */
        .ggrid { display: grid; grid-template-columns: repeat(var(--grid-size, 2), 1fr); gap: clamp(5px, calc(20px / var(--grid-size, 2)), 10px); padding: 10px; }

        /* ── Add counter tile ── */
        .gadd-tile { aspect-ratio: 1; border-radius: clamp(8px, calc(26px / var(--grid-size, 2)), 13px); border: 2px dashed currentColor; background: transparent; display: flex; align-items: center; justify-content: center; cursor: pointer; color: rgba(255,255,255,0.28); transition: color 0.2s, background 0.2s, transform 0.1s; -webkit-tap-highlight-color: transparent; }
        .gadd-tile:hover { color: rgba(255,255,255,0.55); background: rgba(255,255,255,0.025); }
        .gadd-tile:active { transform: scale(0.94); }
        .gadd-plus { width: 30%; max-width: 100%; height: auto; aspect-ratio: 1; flex-shrink: 0; display: block; color: inherit; }
        body[data-theme="light"] .gadd-tile { color: rgba(0,0,0,0.28); }
        body[data-theme="light"] .gadd-tile:hover { color: rgba(0,0,0,0.5); background: rgba(0,0,0,0.025); }

        /* ── Tiles: typography falls back to --grid-size until tile width is measured ── */
        .tile {
          border-radius: clamp(8px, calc(26px / var(--grid-size, 2)), 13px); aspect-ratio: 1;
          display: flex; flex-direction: column; align-items: center; justify-content: center;
          cursor: pointer; user-select: none; position: relative; overflow: hidden;
          transition: transform 0.1s, filter 0.18s;
          -webkit-tap-highlight-color: transparent; touch-action: pan-y;
        }
        .tile:not(.tile-edit):active { transform: scale(0.93); }
        .tile.flash::after { content:''; position:absolute; inset:0; border-radius:inherit; background:rgba(255,255,255,0.28); animation:fp 0.18s ease-out forwards; }
        @keyframes fp { 0%{opacity:1} 100%{opacity:0} }
        .tile.holding { filter: brightness(0.78); }
        .tile.tile-edit { filter: brightness(0.92); transform: scale(0.97); }
        .tname { font-size: clamp(1.5rem, calc((6.15rem / var(--grid-size, 2)) * var(--tile-name-scale, 1)), 3rem); font-weight: 900; letter-spacing: clamp(0.9px, calc((9.6px / var(--grid-size, 2)) * var(--tile-name-scale, 1)), 4.8px); line-height: 1.08; text-transform: uppercase; opacity: 0.78; margin: 0 7% 2px; max-width: 86%; max-height: calc(2.2em); overflow: hidden; white-space: pre-line; text-align: center; overflow-wrap: normal; word-break: normal; flex: 0 1 auto; min-height: 0; transition: opacity 0.18s; }
        .app.app--tile-measured .tname { font-size: clamp(0.5rem, calc(var(--tile-px) * 0.2 * var(--tile-name-scale, 1) * 1px), 3rem); letter-spacing: clamp(0.24px, calc(var(--tile-px) * 0.0192 * var(--tile-name-scale, 1) * 1px), 4.8px); }
        .tcount { font-size: clamp(0.85rem, calc(7rem / var(--grid-size, 2)), 3.75rem); font-weight: 900; line-height: 1; flex-shrink: 0; flex-grow: 0; transition: opacity 0.18s; }
        .app.app--tile-measured .tcount { font-size: clamp(0.88rem, calc(var(--tile-px) * 0.26 * 1px), 4.25rem); }
        .tname-edit-input {
          width: 86%; min-width: 0; margin: 0 7% 5px; padding: 5px 7px; border-radius: clamp(5px, calc(14px / var(--grid-size, 2)), 10px);
          border: 1px solid currentColor; background: rgba(255,255,255,0.14); outline: none; text-align: center; text-transform: uppercase;
          font-family: 'Barlow Condensed', sans-serif; font-weight: 900; letter-spacing: clamp(0.9px, calc((9.6px / var(--grid-size, 2)) * var(--tile-name-scale, 1)), 4.8px); line-height: 1.05; color: inherit;
          font-size: clamp(1.5rem, calc((6.15rem / var(--grid-size, 2)) * var(--tile-name-scale, 1)), 3rem);
          box-shadow: 0 0 0 999px rgba(0,0,0,0.08);
          -webkit-tap-highlight-color: transparent;
        }
        .app.app--tile-measured .tname-edit-input { font-size: clamp(0.5rem, calc(var(--tile-px) * 0.2 * var(--tile-name-scale, 1) * 1px), 3rem); letter-spacing: clamp(0.24px, calc(var(--tile-px) * 0.0192 * var(--tile-name-scale, 1) * 1px), 4.8px); }
        .tname-edit-input:focus { background: rgba(255,255,255,0.2); }
        body[data-theme="light"] .tname-edit-input { background: rgba(255,255,255,0.78); }
        body[data-theme="light"] .tname-edit-input:focus { background: #fff; }

        /* ── Long-press tile: inline edit + group-style actions ── */
        .tile.tile-edit .tcount { display: none; }
        .tile-edit-actions { display: flex; gap: clamp(5px, calc(14px / var(--grid-size, 2)), 7px); margin-top: 8px; z-index: 2; }
        .tile-edit-btn { width: clamp(47px, calc(122.4px / var(--grid-size, 2)), 61px); height: clamp(43px, calc(122.4px / var(--grid-size, 2)), 61px); border: none; border-radius: clamp(11px, calc(28.8px / var(--grid-size, 2)), 14px); display: flex; align-items: center; justify-content: center; cursor: pointer; -webkit-tap-highlight-color: transparent; }
        .tile-edit-btn:active { transform: scale(0.94); }
        .tile-edit-btn svg { width: clamp(25px, calc(64.8px / var(--grid-size, 2)), 32px); height: clamp(25px, calc(64.8px / var(--grid-size, 2)), 32px); }
        .tile-edit-save { background: #fff; color: #0a0a14; }
        .tile-edit-delete { background: rgba(255,107,107,0.18); color: #fff; border: 1px solid rgba(255,255,255,0.22); }
        body[data-theme="light"] .tile-edit-delete { color: #B83434; border-color: rgba(184,52,52,0.24); }

        /* ── Add group button ── */
        .add-group-btn { margin: 14px 14px 0; padding: 14px; border-radius: 12px; border: 2px dashed rgba(255,255,255,0.1); background: rgba(255,255,255,0.02); color: rgba(255,255,255,0.28); display: flex; align-items: center; justify-content: center; gap: 9px; cursor: pointer; font-family: 'Barlow Condensed', sans-serif; font-size: 0.72rem; font-weight: 700; letter-spacing: 3px; text-transform: uppercase; transition: background 0.2s, border-color 0.2s, color 0.2s; -webkit-tap-highlight-color: transparent; }
        .add-group-btn:hover { background: rgba(255,255,255,0.05); border-color: rgba(255,255,255,0.22); color: rgba(255,255,255,0.55); }
        .add-group-btn svg { width: clamp(14px, calc(2.8rem / var(--grid-size, 2)), 24px); height: clamp(14px, calc(2.8rem / var(--grid-size, 2)), 24px); flex-shrink: 0; }
        body[data-theme="light"] .add-group-btn { border-color: rgba(0,0,0,0.18); background: rgba(0,0,0,0.03); color: rgba(0,0,0,0.48); }
        body[data-theme="light"] .add-group-btn:hover { border-color: rgba(0,0,0,0.28); background: rgba(0,0,0,0.06); color: rgba(0,0,0,0.72); }

        /* ── JSON ── */
        .json-sec { padding: 14px 14px 0; }
        .json-label { font-size: 0.62rem; letter-spacing: 3px; text-transform: uppercase; color: rgba(255,255,255,0.22); margin-bottom: 7px; }
        .json-box { background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 9px; }
        .json-ta { font-family: 'IBM Plex Mono', monospace; font-size: 0.68rem; line-height: 1.5; color: rgba(255,255,255,0.45); background: transparent; border: none; outline: none; resize: vertical; min-height: 100px; width: 100%; }
        .json-row { display: flex; gap: 8px; }
        .btn-j { flex: 1; padding: 9px; border-radius: 8px; font-family: 'Barlow Condensed', sans-serif; font-size: 0.73rem; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; cursor: pointer; border: 1px solid rgba(255,255,255,0.09); background: rgba(255,255,255,0.05); color: rgba(255,255,255,0.55); }
        .btn-jl { background: rgba(255,255,255,0.09); color: rgba(255,255,255,0.82); border-color: rgba(255,255,255,0.18); }
        .json-err { font-size: 0.7rem; color: #FF6B6B; font-family: 'IBM Plex Mono', monospace; }
        body[data-theme="light"] .json-label { color: rgba(0,0,0,0.36); }
        body[data-theme="light"] .json-box { background: rgba(255,255,255,0.48); border-color: rgba(0,0,0,0.08); }
        body[data-theme="light"] .json-ta { color: rgba(0,0,0,0.58); }
        body[data-theme="light"] .btn-j { background: rgba(0,0,0,0.04); border-color: rgba(0,0,0,0.08); color: rgba(0,0,0,0.56); }
        body[data-theme="light"] .btn-jl { background: #171725; color: #fff; }

        /* ── Bottom sheet / Modal ── */
        .overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.65); display: flex; align-items: flex-end; justify-content: center; z-index: 200; backdrop-filter: blur(2px); }
        .overlay.overlay-files { z-index: 220; }
        .sheet { background: #151525; border-radius: 20px 20px 0 0; padding: 24px 18px 36px; width: 100%; max-width: 480px; border-top: 1px solid rgba(255,255,255,0.08); animation: slideUp 0.22s cubic-bezier(0.32,0.72,0,1) forwards; }
        @keyframes slideUp { from{transform:translateY(100%)} to{transform:translateY(0)} }
        .sheet-title { font-size: 0.78rem; font-weight: 700; letter-spacing: 3px; text-transform: uppercase; color: rgba(255,255,255,0.38); margin-bottom: 16px; }
        .sheet-input { width: 100%; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 10px; padding: 13px 15px; font-family: 'Barlow Condensed', sans-serif; font-size: 1.15rem; font-weight: 600; color: #fff; letter-spacing: 1px; outline: none; margin-bottom: 13px; }
        .sheet-input:focus { border-color: rgba(255,255,255,0.32); }
        .sheet-row { display: flex; gap: 10px; }
        .btn-save { flex: 2; background: #fff; color: #0a0a14; border-radius: 10px; padding: 13px; font-family: 'Barlow Condensed', sans-serif; font-size: 0.95rem; font-weight: 700; letter-spacing: 3px; text-transform: uppercase; cursor: pointer; border: none; }
        .btn-save:active { opacity: 0.82; }
        .btn-cancel { flex: 1; background: rgba(255,255,255,0.05); color: rgba(255,255,255,0.38); border-radius: 10px; padding: 13px; font-family: 'Barlow Condensed', sans-serif; font-size: 0.8rem; font-weight: 600; letter-spacing: 2px; text-transform: uppercase; cursor: pointer; border: 1px solid rgba(255,255,255,0.08); }
        .sheet-copy { font-size: 0.9rem; line-height: 1.35; letter-spacing: 0.7px; color: rgba(255,255,255,0.62); margin: -4px 0 18px; }
        .btn-yes { flex: 1; background: #1DD1A1; color: #06251d; border-radius: 10px; padding: 13px; font-family: 'Barlow Condensed', sans-serif; font-size: 0.95rem; font-weight: 800; letter-spacing: 3px; text-transform: uppercase; cursor: pointer; border: none; }
        .btn-no { flex: 1; background: #FF6B6B; color: #fff; border-radius: 10px; padding: 13px; font-family: 'Barlow Condensed', sans-serif; font-size: 0.95rem; font-weight: 800; letter-spacing: 3px; text-transform: uppercase; cursor: pointer; border: none; }
        .btn-yes:active, .btn-no:active { opacity: 0.84; transform: scale(0.98); }

        body[data-theme="light"] .sheet { background: #fffaf2; border-top-color: rgba(0,0,0,0.09); box-shadow: 0 -12px 40px rgba(63,48,28,0.14); }
        body[data-theme="light"] .sheet-title { color: rgba(0,0,0,0.42); }
        body[data-theme="light"] .sheet-input { background: #fff; border-color: rgba(0,0,0,0.12); color: #171725; }
        body[data-theme="light"] .sheet-input:focus { border-color: rgba(0,0,0,0.32); }
        body[data-theme="light"] .sheet-input::placeholder { color: rgba(0,0,0,0.38); }
        body[data-theme="light"] .btn-save { background: #171725; color: #fff; }
        body[data-theme="light"] .btn-save:active { opacity: 0.88; }
        body[data-theme="light"] .btn-cancel { background: rgba(0,0,0,0.04); border-color: rgba(0,0,0,0.1); color: rgba(0,0,0,0.52); }
        body[data-theme="light"] .sheet-copy { color: rgba(0,0,0,0.62); }

      `}</style>

      <div
        ref={appShellRef}
        className={["app", tilePx != null ? "app--tile-measured" : ""].filter(Boolean).join(" ")}
        style={{
          "--grid-size": gridSize,
          "--app-max-width": `${gridSize * 150 + 28}px`,
          ...(tilePx != null ? { "--tile-px": String(tilePx) } : {}),
        }}
        onClick={() => {
          if (editingCounter) cancelCounterEdit();
          if (filesSheetOpen) setFilesSheetOpen(false);
          else if (settingsOpen) setSettingsOpen(false);
        }}
      >

        {/* Header */}
        <div className="hdr">
          <div className="hdr-title">Counters</div>
          <div className="hdr-right">
            <div className="hdr-total">Total <b>{grandTotal}</b></div>
            <div className="settings-wrap">
              <button
                className="settings-btn"
                aria-label="Open settings"
                onClick={e => {
                  e.stopPropagation();
                  setSettingsOpen(open => !open);
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="3"/>
                  <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 005 15.08a1.65 1.65 0 00-1.51-1H3.4a2 2 0 010-4h.09A1.65 1.65 0 005 8.57a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009.32 4.6a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82 1.65 1.65 0 001.51 1h.09a2 2 0 010 4h-.09A1.65 1.65 0 0019.4 15z"/>
                </svg>
              </button>

              {settingsOpen && (
                <div className="settings-menu" onClick={e => e.stopPropagation()}>
                  <div className="settings-section">
                    <div className="settings-label">Theme</div>
                    <div className="settings-row">
                      <button className={`settings-pill${theme === "dark" ? " active" : ""}`} onClick={() => setTheme("dark")}>Dark</button>
                      <button className={`settings-pill${theme === "light" ? " active" : ""}`} onClick={() => setTheme("light")}>Light</button>
                    </div>
                  </div>

                  <div className="settings-section">
                    <div className="settings-label">Grid Size</div>
                    <div className="settings-row">
                      <button className="grid-step" disabled={gridSize <= minGrid} onClick={() => setGridSize(size => clamp(size - 1, minGrid, maxGrid))}>-</button>
                      <div className="grid-value">{gridSize} <span className="grid-bounds">({minGrid}–{maxGrid})</span></div>
                      <button className="grid-step" disabled={gridSize >= maxGrid} onClick={() => setGridSize(size => clamp(size + 1, minGrid, maxGrid))}>+</button>
                    </div>
                  </div>

                  <div className="settings-section">
                    <div className="settings-label">Files</div>
                    <div className="settings-row">
                      <button
                        type="button"
                        className="settings-pill active"
                        onClick={e => {
                          e.stopPropagation();
                          void saveGroupsToFile();
                        }}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="settings-pill"
                        onClick={e => {
                          e.stopPropagation();
                          setSettingsOpen(false);
                          setFileStatus("");
                          setFilesSheetOpen(true);
                        }}
                      >
                        Load
                      </button>
                    </div>
                    {fileStatus && <div className="file-status">{fileStatus}</div>}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Toolbar */}
        <div className="toolbar">
          <button className={`btn btn-undo${undoFlash ? " flash" : ""}`} onClick={undo} disabled={!canUndo}>↩ Undo</button>
          <button type="button" className="btn btn-clear" onClick={() => setClearConfirmOpen(true)}>Clear</button>
          <button type="button" className="btn btn-print" onClick={() => printFormattedReport(groups)}>⎙ Print</button>
          {Capacitor.isNativePlatform() && (
            <button type="button" className="btn btn-share" onClick={() => void shareReportAsText(groups)}>Share</button>
          )}
        </div>

        {/* Edit hint */}
        {editingCounter && <div className="edit-hint">Edit tile name · Save or delete</div>}

        {/* Groups */}
        <div className="groups">
          {groups.map(g => {
            const gp = GROUP_PAL[g.colorIndex % GROUP_PAL.length];
            const gTotal = g.counters.reduce((s, c) => s + c.count, 0);
            const isHoldingG = holdingGroup === g.id;
            const isEditingG = renaming?.id === g.id;
            const groupBg = theme === "light" ? hexToRgba(gp.accent, 0.16) : gp.section;

            return (
              <div key={g.id} className="gsec" style={{ background: groupBg, borderColor: theme === "light" ? hexToRgba(gp.accent, 0.28) : `${gp.accent}22` }}>

                {/* Group header — long press to edit */}
                <div
                  className={`ghdr${isHoldingG ? " holding" : ""}`}
                  style={{ background: `${gp.accent}12` }}
                  onPointerDown={e => {
                    if (isEditingG) return;
                    holdGestureOrigin.current = { x: e.clientX, y: e.clientY };
                    startGroupHold(g.id);
                  }}
                  onPointerMove={onHoldPointerMove}
                  onPointerUp={cancelGroupHold}
                  onPointerLeave={cancelGroupHold}
                  onPointerCancel={cancelGroupHold}
                  onContextMenu={e => e.preventDefault()}
                  onClick={e => e.stopPropagation()}
                >
                  <div className="ghdr-left">
                    <div className="ghdr-dot" style={{ background: gp.accent }} />
                    <div className="ghdr-title">
                      {isEditingG ? (
                        <input
                          ref={renameInputRef}
                          className="ghdr-edit-input"
                          style={{ color: gp.accent }}
                          value={renaming.name}
                          onChange={e => setRenaming(r => r ? { ...r, name: e.target.value } : r)}
                          maxLength={32}
                          onClick={e => e.stopPropagation()}
                          onPointerDown={e => e.stopPropagation()}
                          onKeyDown={e => { if (e.key==="Enter") saveRename(); if (e.key==="Escape") setRenaming(null); }}
                        />
                      ) : (
                        <>
                          <div className="ghdr-name" style={{ color: gp.accent }}>{g.name}</div>
                          <div className="ghdr-hint">Hold to edit group</div>
                        </>
                      )}
                    </div>
                  </div>
                  {isEditingG ? (
                    <div className="ghdr-edit-actions">
                      <button className="ghdr-edit-btn ghdr-save" aria-label="Save group name" onClick={e => { e.stopPropagation(); saveRename(); }}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/>
                          <path d="M17 21v-8H7v8"/>
                          <path d="M7 3v5h8"/>
                        </svg>
                      </button>
                      <button className="ghdr-edit-btn ghdr-delete" aria-label="Delete group" onClick={e => { e.stopPropagation(); deleteGroup(g.id); }}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/>
                          <path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2"/>
                        </svg>
                      </button>
                    </div>
                  ) : (
                    <div className="ghdr-count" style={{ color: gp.accent }}>{gTotal}</div>
                  )}

                  {/* Hold ring across header */}
                  {isHoldingG && (
                    <div className="ghdr-ring">
                      <svg viewBox="0 0 200 46" preserveAspectRatio="none">
                        <rect x="1" y="1" width="198" height="44" rx="5" ry="5"
                          fill="none" stroke={gp.accent} strokeWidth="2.5" strokeOpacity="0.5"
                          strokeDasharray="700" strokeDashoffset="700"
                          style={{ animation: `strokeFill ${HOLD_MS}ms linear forwards` }} />
                      </svg>
                      <style>{`@keyframes strokeFill { to { stroke-dashoffset: 0; } }`}</style>
                    </div>
                  )}
                </div>

                {/* Counter grid */}
                <div className="ggrid">
                  {g.counters.map(c => {
                    const tp = TILE_PAL[c.colorIndex % TILE_PAL.length];
                    const isHoldT   = holdingTile === c.id;
                    const isEditT   = editingCounter?.id === c.id;
                    const tileBg = theme === "light" ? hexToRgba(tp.bg, 0.5) : tp.bg;
                    const tileTx = theme === "light" ? "#171725" : tp.tx;
                    const nameDisp = getCounterNameTileDisplay(c.name, gridSize);
                    return (
                      <div key={c.id}
                        className={["tile", flashId===c.id?"flash":"", isHoldT?"holding":"", isEditT?"tile-edit":""].filter(Boolean).join(" ")}
                        style={{ background: tileBg, color: tileTx }}
                        onClick={e => {
                          e.stopPropagation();
                          if (isEditT) return;
                          if (editingCounter) {
                            cancelCounterEdit();
                            return;
                          }
                          increment(c.id);
                        }}
                        onPointerDown={e => {
                          if (editingCounter || isEditT) return;
                          holdGestureOrigin.current = { x: e.clientX, y: e.clientY };
                          startTileHold(c.id);
                        }}
                        onPointerMove={onHoldPointerMove}
                        onPointerUp={cancelTileHold}
                        onPointerLeave={cancelTileHold}
                        onPointerCancel={cancelTileHold}
                        onContextMenu={e => e.preventDefault()}
                      >
                        <HoldRing active={isHoldT} />
                        {isEditT ? (
                          <input
                            ref={counterEditInputRef}
                            className="tname-edit-input"
                            style={(() => {
                              const lay = layoutCounterNameForTile(editingCounter.name, gridSize);
                              return { "--tile-name-scale": lay["--tile-name-scale"] };
                            })()}
                            value={editingCounter.name}
                            maxLength={COUNTER_NAME_MAX}
                            aria-label="Counter name"
                            onClick={e => e.stopPropagation()}
                            onPointerDown={e => e.stopPropagation()}
                            onChange={e => setEditingCounter(ec => ec ? { ...ec, name: e.target.value.slice(0, COUNTER_NAME_MAX) } : ec)}
                            onKeyDown={e => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                saveCounterRename();
                              }
                              if (e.key === "Escape") {
                                e.preventDefault();
                                cancelCounterEdit();
                              }
                            }}
                          />
                        ) : (
                          <div className="tname" style={nameDisp.style}>{nameDisp.text}</div>
                        )}
                        <div className="tcount">{c.count}</div>
                        {isEditT && (
                          <div className="tile-edit-actions">
                            <button
                              type="button"
                              className="tile-edit-btn tile-edit-save"
                              aria-label="Save counter name"
                              onClick={e => {
                                e.stopPropagation();
                                saveCounterRename();
                              }}
                            >
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/>
                                <path d="M17 21v-8H7v8"/>
                                <path d="M7 3v5h8"/>
                              </svg>
                            </button>
                            <button
                              type="button"
                              className="tile-edit-btn tile-edit-delete"
                              aria-label="Delete counter"
                              onClick={e => { e.stopPropagation(); deleteTile(c.id); }}
                            >
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/>
                                <path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2"/>
                              </svg>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <button
                    className="gadd-tile"
                    aria-label={`Add counter to ${g.name}`}
                    style={{ color: gp.accent }}
                    onClick={e => { e.stopPropagation(); if (editingCounter) { cancelCounterEdit(); return; } setNewName(""); setAddingTo(g.id); }}
                  >
                    <svg className="gadd-plus" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <line x1="12" y1="5" x2="12" y2="19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                      <line x1="5" y1="12" x2="19" y2="12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                  </button>
                </div>
              </div>
            );
          })}

          {/* Add group */}
          <button className="add-group-btn" onClick={e => { e.stopPropagation(); if (editingCounter) { cancelCounterEdit(); return; } setNewName(""); setAddingGroup(true); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            Add Group
          </button>
        </div>

        {/* JSON — web only (mobile app uses Save / Load files) */}
        {!Capacitor.isNativePlatform() && (
          <div className="json-sec">
            <div className="json-label">Data / Import · Export</div>
            <div className="json-box">
              <textarea className="json-ta" value={jsonText}
                onChange={e => { setJsonText(e.target.value); setJsonError(""); }} spellCheck={false} />
              {jsonError && <div className="json-err">{jsonError}</div>}
              <div className="json-row">
                <button className="btn-j" onClick={() => void copyText(jsonText)}>Copy</button>
                <button className="btn-j btn-jl" onClick={loadJson}>Load ↑</button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Add counter sheet ── */}
      {addingTo && (
        <div className="overlay" onClick={() => setAddingTo(null)}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <div className="sheet-title">New Counter</div>
            <input ref={addInputRef} className="sheet-input" placeholder={`Name (max ${COUNTER_NAME_MAX} chars)…`}
              value={newName} onChange={e => setNewName(e.target.value)} maxLength={COUNTER_NAME_MAX}
              onKeyDown={e => { if (e.key==="Enter") addCounter(); if (e.key==="Escape") setAddingTo(null); }} />
            <div className="sheet-row">
              <button className="btn-cancel" onClick={() => setAddingTo(null)}>Cancel</button>
              <button className="btn-save" onClick={addCounter}>Save</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Add group sheet ── */}
      {addingGroup && (
        <div className="overlay" onClick={() => setAddingGroup(false)}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <div className="sheet-title">New Group</div>
            <input ref={addInputRef} className="sheet-input" placeholder="Group name…"
              value={newName} onChange={e => setNewName(e.target.value)} maxLength={32}
              onKeyDown={e => { if (e.key==="Enter") addGroup(); if (e.key==="Escape") setAddingGroup(false); }} />
            <div className="sheet-row">
              <button className="btn-cancel" onClick={() => setAddingGroup(false)}>Cancel</button>
              <button className="btn-save" onClick={addGroup}>Save</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Load saved JSON sheet (opened from Settings → Load) ── */}
      {filesSheetOpen && (
        <div className="overlay overlay-files" onClick={() => { setFilesSheetOpen(false); setFileStatus(""); }}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <div className="sheet-title">Load saved file</div>
            <div style={{ fontSize: "0.72rem", color: "rgba(255,255,255,0.38)", marginBottom: 12, letterSpacing: "0.5px", lineHeight: 1.35 }}>
              Tap a file to load. Current counters are replaced (you can Undo).
            </div>
            <div className="file-sheet-list">
              {savedFiles.map(file => (
                <button key={file} type="button" className="file-btn" onClick={() => void loadGroupsFromFile(file)}>{file}</button>
              ))}
            </div>
            {!savedFiles.length && <div className="file-empty" style={{ marginTop: 0 }}>No saved JSON files yet. Use Save in settings first.</div>}
            {fileStatus && <div className="file-status">{fileStatus}</div>}
            <button type="button" className="btn-cancel" style={{ width: "100%", marginTop: 4 }} onClick={() => { setFilesSheetOpen(false); setFileStatus(""); }}>Close</button>
          </div>
        </div>
      )}

      {/* ── Clear all confirmation ── */}
      {clearConfirmOpen && (
        <div className="overlay" onClick={() => setClearConfirmOpen(false)}>
          <div className="sheet" onClick={e => e.stopPropagation()}>
            <div className="sheet-title">Clear all data?</div>
            <div className="sheet-copy">Are you sure you want to delete all information: all groups and tiles?</div>
            <div className="sheet-row">
              <button type="button" className="btn-yes" onClick={clearAll}>Yes</button>
              <button type="button" className="btn-no" onClick={() => setClearConfirmOpen(false)}>No</button>
            </div>
          </div>
        </div>
      )}

    </>
  );
}
