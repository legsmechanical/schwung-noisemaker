// THE DECLARATION IS THE EDITOR NOW — and for this module it was also rebuilt.
//
// Noisemaker's canvas had fourteen banks. The C-served hierarchy that replaced it
// did NOT match them: Osc 1, Osc 2 and most of Master were merged into one
// 19-param level the planner split across three pages, `bitcrush` sat with the
// oscillators instead of the effects, and `highpass` with the filter instead of
// Master. Josh's ask for the whole arc was to keep the canvas's ORGANISATION, so
// the levels here are one-per-bank with the bank's own contents.
//
// Two things it also fixed, both invisible in a diff:
//   - the `macros` level's knobs were byte-identical to root's, and the planner
//     dedupes on a level's whole authored knob signature — so Macros produced NO
//     PAGE AT ALL. Root IS the macros page; the duplicate level is gone.
//   - the preset browser was on root, and a level's own browser is emitted before
//     its children, so Presets came before the Banks that scope them.
//
// Reads the hierarchy out of the C source: the .so is aarch64 and cannot run
// here, and module.json's copy is generated FROM this literal by
// tools/gen_module_json.mjs, so the literal is the thing to pin.
//
// Run: node tests/hierarchy.test.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cpp = readFileSync(join(root, "src", "dsp", "noisemaker_plugin.cpp"), "utf8");
const buildSh = readFileSync(join(root, "scripts", "build.sh"), "utf8");
const installSh = readFileSync(join(root, "scripts", "install.sh"), "utf8");
const moduleJson = JSON.parse(readFileSync(join(root, "src", "module.json"), "utf8"));
const canvasCfg = readFileSync(join(root, "src", "canvas.config.js"), "utf8");

let failures = 0;
const ok = (c, m) => { if (!c) { failures++; console.error("FAIL " + m); } else console.log("ok   " + m); };

/* ---------------------------------------------------------------- helpers */

/* Return "" rather than throwing when a marker is absent: a test that faults
 * exits non-zero while reporting no failures, which reads as "it does not
 * fire" when you positive-control it. */
function between(src, from, to) {
  const i = src.indexOf(from);
  if (i < 0) return "";
  const j = src.indexOf(to, i + from.length);
  return j < 0 ? "" : src.slice(i + from.length, j);
}

function hierarchyFromC() {
  const lit = between(cpp, "static const char *kUiHierarchy =", '"}}";') + '"}}"';
  const parts = lit.match(/"(?:[^"\\]|\\.)*"/g) || [];
  const joined = parts.map((p) => p.slice(1, -1)).join("").replace(/\\"/g, '"');
  try { return JSON.parse(joined); } catch { return null; }
}

const hierarchy = hierarchyFromC();
const levels = (hierarchy && hierarchy.levels) || {};
const paramsOf = (l) => (l.params || []).filter((p) => typeof p === "string");
const linksOf = (l) => (l.params || []).filter((p) => p && typeof p === "object" && p.level)
                                       .map((p) => p.level);

/* The canvas's own bank contents, read from the config that drew them, so the
 * expectation is the source rather than a list retyped into this file. */
function canvasBanks() {
  const seg0 = between(canvasCfg, "banks:", "\n  ],");
  const clean = seg0.replace(/\/\*[\s\S]*?\*\//g, " ");
  const out = [];
  for (const m of clean.matchAll(/label:\s*"([^"]+)",\s*(?:env:\s*true,\s*)?knobs:\s*\[([\s\S]*?)\]\s*[,}]/g))
    out.push({ label: m[1], keys: [...m[2].matchAll(/\(\s*"([a-z0-9_]+)"/g)].map((x) => x[1]) });
  return out;
}

/* ============================================================== 1 ==
 * THE CANVAS IS SUPPRESSED, in every place it was declared.
 */
{
  ok(!/"type\\":\\"canvas/.test(cpp) && !/canvas_script\\"/.test(cpp),
     "chain_params declares no canvas and names no canvas script");
  ok(moduleJson.capabilities === undefined
     || moduleJson.capabilities.host_canvas_ui === undefined,
     "module.json declares no host_canvas_ui — the flag dAVEBOx reads");

  const copies = buildSh.split("\n").filter(
    (l) => /canvas\.js/.test(l) && !/^\s*#/.test(l) && !/^\s*rm\s/.test(l));
  ok(copies.length === 0, "build.sh copies no canvas.js, got " + JSON.stringify(copies));
  ok(/^\s*rm -rf ["']?"?dist/m.test(buildSh), "and wipes dist before packaging");
  ok(/rm -f [^\n]*canvas\.js/.test(installSh),
     "install.sh removes any canvas.js an older install left on the device");

  /* cards.js is NOT canvas.js — it is the WAVE crossfade card, and it ships. */
  ok(/cards\.js/.test(buildSh), "cards.js is still packaged (the wave card)");
}

/* ============================================================== 2 ==
 * ONE LEVEL PER CANVAS BANK, WITH THAT BANK'S CONTENTS.
 *
 * The merged `osc` level is what this replaces: 19 params the planner split over
 * three pages, against the canvas's Osc 1 / Osc 2 / Master. Compared against
 * canvas.config.js itself so the expectation cannot drift from what was drawn.
 */
{
  ok(hierarchy !== null, "the C hierarchy literal parses as JSON");
  ok(!levels.osc, "the merged `osc` level is gone");
  ok(!!levels.osc1 && !!levels.osc2 && !!levels.master,
     "and is replaced by osc1 / osc2 / master");

  const banks = canvasBanks();
  ok(banks.length >= 12, `read ${banks.length} banks out of canvas.config.js`);

  /* Bank label -> level id. Macros is root; the rest map one to one. */
  const MAP = { "Osc 1": "osc1", "Osc 2": "osc2", "Master": "master", "Filter": "filter",
                "Filter Env": "fenv", "Amp Env": "aenv", "Env 3 (Free)": "env3",
                "LFO 1": "lfo1", "LFO 2": "lfo2", "Voice / Vel": "voice",
                "Chorus / Reverb": "fx", "Delay": "delay", "Env Draw": "envd" };
  for (const b of banks) {
    const id = MAP[b.label];
    if (!id) continue;                      /* Macros — asserted against root below */
    const lvl = levels[id];
    if (!lvl) { ok(false, `level ${id} exists for canvas bank "${b.label}"`); continue; }
    const missing = b.keys.filter((k) => !paramsOf(lvl).includes(k));
    ok(missing.length === 0,
       `${id} carries every key canvas bank "${b.label}" had, missing ` + JSON.stringify(missing));
  }

  /* The two params the merged levels had misfiled. */
  ok(paramsOf(levels.fx || {}).includes("bitcrush"),
     "bitcrush is with the effects, as the canvas had it");
  ok(paramsOf(levels.master || {}).includes("highpass"),
     "highpass is on Master, as the canvas had it");
}

/* ============================================================== 3 ==
 * ROOT IS THE MACROS PAGE, AND THERE IS NO SECOND COPY OF IT.
 *
 * ⚠⚠ `macros` used to exist with knobs byte-identical to root's. The planner
 * dedupes on a level's whole authored knob SIGNATURE and root is visited first,
 * so the Macros page rendered NOTHING — a menu row opening an empty page, with
 * nothing logged. Root already was the macros page; the duplicate is deleted.
 */
{
  ok(!levels.macros, "there is no duplicate `macros` level");
  const rootKnobs = (levels.root || {}).knobs || [];
  ok(rootKnobs.length === 8, `root names ${rootKnobs.length} knobs (8 encoders)`);
  for (const k of ["wave", "tune2", "fenv_time", "aenv_time"])
    ok(rootKnobs.includes(k), `root keeps the macro param ${k}`);

  /* An aliased key must be in knobs[] on BOTH levels — the planner filters only
   * the overflow it derives from params[], so a key left in a detail level's
   * params[] alone is silently dropped from that page. */
  const aliases = { cutoff: "filter", resonance: "filter", filter_env: "filter",
                    volume: "master", fenv_time: "fenv", aenv_time: "aenv" };
  for (const [key, lvl] of Object.entries(aliases)) {
    ok(rootKnobs.includes(key), `${key} is a root knob`);
    ok(((levels[lvl] || {}).knobs || []).includes(key),
       `and also a knob on ${lvl} — an alias must be in knobs[] on both`);
  }
}

/* ============================================================== 4 ==
 * THE PRESET BROWSER IS PAGE ONE; ONLY THE BANK PICKER SITS AT THE END.
 *
 * Josh, 2026-09-04, on the shipped 0.3.0 build: "the preset bank is no longer
 * the first page of the module editor. it's moved to the back after preset
 * banks. only preset banks was supposed [to] live there."
 *
 * ⚠ THE PLACEMENT IS THE ORDERING. A level's own browser is emitted BEFORE that
 * level's children, so `list_param` on root is the only way the preset list
 * comes first — no declaration reorders it. The 2026-09-03 rebuild moved the
 * browser off root to put Banks ahead of Presets, and moved Presets to the tail
 * as a side effect. That side effect is the bug.
 */
{
  ok(!!(levels.root || {}).list_param,
     "the preset browser is ON root — that is what makes it page one");
  ok((levels.root || {}).count_param === "preset_count"
     && (levels.root || {}).name_param === "preset_name",
     "with its count and name params");
  ok(!levels.presets,
     "and there is no separate `presets` level left behind");

  ok((levels.banks || {}).navigate_to === "root",
     "choosing a bank lands on root, which resolves to the BROWSER (the obxd "
     + "shape) rather than the knobs, got "
     + JSON.stringify((levels.banks || {}).navigate_to));

  const links = linksOf(levels.root || {});
  const b = links.indexOf("banks");
  ok(b === links.length - 1,
     "the bank picker is the LAST link, ahead of the host's My Presets — got "
     + JSON.stringify(links.slice(-3)));
  ok(!links.includes("presets"),
     "and nothing links to a presets level any more");
}

/* ============================================================== 5 ==
 * EVERY PARAM IS STILL REACHABLE, EXACTLY ONCE.
 */
{
  const seen = [];
  for (const [name, l] of Object.entries(levels)) {
    if (name === "root") continue;          /* root is deliberately all aliases */
    seen.push(...paramsOf(l));
  }
  const dupes = [...new Set(seen.filter((k, i) => seen.indexOf(k) !== i))];
  ok(dupes.length === 0, "no param is on two detail levels, got " + JSON.stringify(dupes));

  const all = new Set([...seen, ...((levels.root || {}).knobs || [])]);
  ok(all.size === 83, `83 distinct keys are reachable, got ${all.size}`);

  for (const [name, l] of Object.entries(levels)) {
    const kn = l.knobs || [];
    if (!kn.length) continue;
    ok(kn.length <= 8, `${name}: ${kn.length} knobs (max 8)`);
  }
}

/* ============================================================== 6 ==
 * THE GRAPHICS CAN ACTUALLY BE DRAWN.
 *
 * ⚠⚠ A viz group must fit ONE ROW OF FOUR (viz.mjs ROW_WIDTH = 4): its members
 * have to be the first four knobs of their level or the group spans two rows,
 * fails the adjacency check and draws NOTHING — plain dials plus one
 * `viz-declared-not-adjacent` warning nobody sees.
 *
 * ⭑ These are not cosmetic pins. The name detector finds NO envelope here —
 * `fenv_a` does not read as "attack" — so without the declaration the two
 * envelopes were never drawn at all.
 */
{
  const viz = {};
  const re = /strcmp\(key, "([a-z0-9_]+)"\)\s*==\s*0\)\s*return\s*"\\"viz\\":\{\\"group\\":\\"([a-z]+)\\",\\"role\\":\\"([a-z]+)\\"\}/g;
  let m;
  while ((m = re.exec(cpp))) viz[m[1]] = { group: m[2], role: m[3] };
  ok(Object.keys(viz).length === 11,
     `11 viz declarations, got ${Object.keys(viz).length}`);

  const groups = {};
  for (const [k, v] of Object.entries(viz)) (groups[v.group] ||= []).push(k);
  for (const [g, keys] of Object.entries(groups)) {
    ok(keys.length <= 4, `group "${g}" has ${keys.length} roles (a row is 4)`);
    /* All of a group's members must be on one level, in its first four knobs. */
    const owner = Object.entries(levels).find(([, l]) => (l.knobs || []).includes(keys[0]));
    ok(!!owner, `group "${g}" has a level`);
    if (!owner) continue;
    const kn = owner[1].knobs || [];
    const slots = keys.map((k) => kn.indexOf(k));
    ok(slots.every((s) => s >= 0 && s < 4),
       `group "${g}" sits in the first row of ${owner[0]}, slots ` + JSON.stringify(slots));
  }
}

console.log(failures === 0
  ? `\nALL CHECKS PASSED (${Object.keys(levels).length} levels)`
  : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
