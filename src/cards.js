/*
 * cards.js — parameter cards Noisemaker draws over the host's knob grid.
 *
 * The generated editor draws eight named graphics (envelope, filter, LFO, EQ,
 * waveform, fader, switch, sample). A value outside that vocabulary has nowhere
 * to put a picture, and `wave` is the clearest case: it is a single 0..100 knob
 * that crossfades between ten named oscillator configurations, so the number
 * alone says nothing. Declaring `card_script` on the parameter gets this drawn
 * over the page while the knob is held or turned, and gone when you stop.
 *
 * ⚠ THIS FILE IS DELIBERATELY SMALL AND SEPARATE FROM canvas.js.
 *
 * The host loads a card script by evaluating it, once, on the first touch of a
 * declaring knob. canvas.js is 163 KB of bank editor; evaluating that on a
 * gesture to reach one drawing function would be absurd. So the card drawers
 * live here, self-contained, with the few helpers they need copied rather than
 * shared — the two files are loaded by different mechanisms into different
 * lifetimes, and an import between them would tie those together.
 *
 * THE CONTRACT (see the host's param_card.mjs):
 *
 *   globalThis.<export>(ctx, { w, h, name, value, raw })
 *
 * ⭑ THE CARD IS NOT THE SCREEN, AND THERE IS NO WAY TO SAY OTHERWISE. The host
 * has already cleared the card and drawn its border, and hands the drawer a
 * context scoped to the inside of it: (0,0) is the card's own top-left, w/h are
 * that inside, and no coordinate reaches the page. Anything drawn outside is
 * clipped away and counted. So SIZE EVERYTHING AGAINST w/h — a fixed offset
 * that happens to fit this card is wrong on a card of another size, and the
 * size is declared per parameter.
 *
 * `value` is the same formatted reading the header would show. `raw` is the
 * wire value and MAY BE NULL when the module has not answered — a read that did
 * not answer must never become a picture, so that case draws a word and stops
 * rather than guessing a position.
 *
 * ⚠ ctx carries fillRect / print / textWidth only. NOTHING ELSE IS ASSUMED — a
 * single pixel is a 1x1 fillRect, and nmLine below draws its own Bresenham on
 * fillRect (which the frame clips correctly) rather than expecting a native
 * primitive. An earlier draft reached for ctx.setPixel, which the offline
 * harness does not provide: the drawer threw at the caret, the frame was left
 * as an empty card by the host, and the two captions below it simply never
 * drew. Caught by rendering it, invisible by reading it.
 */

/* ---------------------------------------------------------------- helpers */

function nmLine(ctx, x0, y0, x1, y1, c) {
    /* The frame context exposes no `line`; the probe stays so this file also
     * works under a ctx that has one (the offline preview harness does). */
    if (typeof ctx.line === "function") { ctx.line(x0, y0, x1, y1, c); return; }
    /* Bresenham, for a ctx without the native primitive. */
    let dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    let sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1, err = dx + dy;
    for (;;) {
        ctx.fillRect(x0, y0, 1, 1, c);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
    }
}

function nmFit(ctx, text, maxW) {
    let t = String(text);
    while (t.length > 1 && ctx.textWidth(t) > maxW) t = t.slice(0, -1);
    return t;
}

/* One cycle of a named shape at phase t. Mirrors the bank editor's waveSample;
 * the four basic shapes are inlined rather than reaching for the kit. */
function nmWaveSample(kind, t) {
    const ph = t - Math.floor(t);
    if (kind === "pulse")  return ph < 0.18 ? 1 : -1;
    if (kind === "fm")     return Math.sin(2 * Math.PI * t + 2.6 * Math.sin(2 * Math.PI * t * 2));
    if (kind === "ring")   return Math.sin(2 * Math.PI * t) * Math.sin(2 * Math.PI * t * 5);
    if (kind === "sub")    return ph < 0.5 ? 1 : -1;
    if (kind === "sine")   return Math.sin(2 * Math.PI * t);
    if (kind === "tri")    return ph < 0.5 ? (4 * ph - 1) : (3 - 4 * ph);
    if (kind === "square") return ph < 0.5 ? 1 : -1;
    return 1 - 2 * ph;                                   /* saw */
}

function nmWaveTrace(ctx, x, y, w, h, kind) {
    const baseY = y + Math.round(h / 2);
    const amp = Math.max(2, Math.round(h / 2) - 1);
    const cyc = kind === "sub" ? 1 : 2;   /* sub shows one cycle where others show two */
    let px = x, py = Math.round(baseY - nmWaveSample(kind, 0) * amp);
    for (let i = 1; i <= w; i++) {
        const yy = Math.round(baseY - nmWaveSample(kind, (i / w) * cyc) * amp);
        nmLine(ctx, px, py, x + i, yy, 1);
        px = x + i; py = yy;
    }
}

/* One anchor's icon: a single trace, or two stacked half-height traces for the
 * combo anchors (dual saw, pulse+saw, saw+sub). */
function nmWaveGlyph(ctx, cx, cy, w, h, glyph) {
    const x = Math.round(cx - w / 2);
    if (glyph.length === 1) {
        nmWaveTrace(ctx, x, Math.round(cy - h / 2), w, h, glyph[0]);
        return;
    }
    const hh = Math.floor((h - 2) / 2);
    nmWaveTrace(ctx, x, Math.round(cy - h / 2), w, hh, glyph[0]);
    nmWaveTrace(ctx, x, Math.round(cy - h / 2) + hh + 2, w, hh, glyph[1]);
}

/* The device face is 7px tall including its descender row. */
var TEXT_H = 7;
/* Tallest a waveform icon is allowed to get. See the note where it is used. */
var GLYPH_H = 12;

function nmCaret(ctx, cx, baseY) {
    ctx.fillRect(cx - 2, baseY, 5, 1, 1);
    ctx.fillRect(cx - 1, baseY + 1, 3, 1, 1);
    ctx.fillRect(cx, baseY + 2, 1, 1, 1);
}

/*
 * The wave knob's anchor table. MUST match WAVE_ANCHOR_POS in canvas.config.js,
 * which is generated from the DSP — the positions are where the wrapper's
 * crossfade actually lands, not a drawing choice.
 */
var NM_WAVE_ANCHORS = [
    { at: 1,   name: "Sine",      glyph: ["sine"] },
    { at: 12,  name: "FM",        glyph: ["fm"] },
    { at: 23,  name: "Triangle",  glyph: ["tri"] },
    { at: 34,  name: "Saw",       glyph: ["saw"] },
    { at: 45,  name: "Dual Saw",  glyph: ["saw", "saw"] },
    { at: 56,  name: "Square",    glyph: ["square"] },
    { at: 67,  name: "Thin Pls",  glyph: ["pulse"] },
    { at: 78,  name: "Pulse+Saw", glyph: ["pulse", "saw"] },
    { at: 89,  name: "Ring",      glyph: ["ring"] },
    { at: 100, name: "Sub Bass",  glyph: ["saw", "sub"] },
];

/* ------------------------------------------------------------- wave card */

globalThis.wave_card = function (ctx, o) {
    /* The origin IS the inside of the card — see the contract above. Kept as
     * named locals because every position below is written as an offset from
     * them, which is what makes the whole drawer size-relative. */
    const x = 0, y = 0, w = o.w;

    /* Title row and its rule, inside the frame the host drew. */
    ctx.print(x + 1, y, "WAVE", 1);
    const vtxt = String(o.value === null || o.value === undefined ? "--" : o.value);
    ctx.print(x + w - 1 - ctx.textWidth(vtxt), y, vtxt, 1);
    ctx.fillRect(x, y + 8, w, 1, 1);

    /*
     * A READ THAT DID NOT ANSWER MUST NOT BECOME A PICTURE. Null is the module
     * not answering; it is not position zero, and drawing an anchor for it
     * would be a confident lie about which oscillator is loaded.
     */
    if (o.raw === null || o.raw === undefined || o.raw === "") {
        const t = "NO READING";
        ctx.print(x + Math.round((w - ctx.textWidth(t)) / 2),
                  y + Math.round((o.h + 8 - TEXT_H) / 2), t, 1);
        return;
    }

    const raw = Number(o.raw);
    if (!isFinite(raw)) return;

    /* Below the first anchor the wrapper leaves the oscillators as the preset
     * set them up, so there is no crossfade to draw and saying so is the
     * honest picture. */
    if (raw <= 0) {
        const t = "PRESET OSC SETUP";
        ctx.print(x + Math.round((w - ctx.textWidth(t)) / 2),
                  y + Math.round((o.h + 8 - TEXT_H) / 2), t, 1);
        return;
    }

    let i = 0;
    while (i < NM_WAVE_ANCHORS.length - 2 && raw > NM_WAVE_ANCHORS[i + 1].at) i++;
    const a = NM_WAVE_ANCHORS[i], b = NM_WAVE_ANCHORS[i + 1];
    const span = b.at - a.at;
    const f = span > 0 ? (raw - a.at) / span : 0;

    /*
     * ⚠ ROWS ARE DERIVED FROM THE HEIGHT WE WERE GIVEN, not hardcoded.
     *
     * The first version put the captions at a fixed y+37 with a 7px face, which
     * at card_h 48 (a 42px content box) ended at 43 and bled through the
     * bottom border. Hardcoded offsets only ever fit ONE declared size, and the
     * size is per parameter — so the next card to pick a different height would
     * have broken the same way.
     */
    /*
     * ⭑ THE GLYPHS ARE DELIBERATELY SHORT. Two cycles of a waveform read at a
     * glance from about ten rows; the extra height a taller trace buys is
     * amplitude nobody is reading off this card, and it pushed the whole thing
     * to 48 rows for no gain. Width is what makes a shape legible here, not
     * height — which is why GW stays 34 while GH caps at GLYPH_H.
     */
    const GW = 34;
    const top = y + 10;                       /* under the title rule */
    const bottom = y + o.h - TEXT_H;          /* caption baseline, inside the box */
    const nameY = bottom;
    const GH = Math.max(7, Math.min(GLYPH_H, bottom - top - 3));
    /* Centred in the space between the rule and the captions, so shrinking the
     * card closes the gaps evenly instead of stranding the icons at the top. */
    const cy = Math.round((top + bottom - 2) / 2);

    /* Sitting ON an anchor: one icon, centred, named. Two icons and a caret
     * hard against one end would say "between" when you are not. */
    if (f < 0.02 || f > 0.98) {
        const an = f < 0.02 ? a : b;
        nmWaveGlyph(ctx, x + Math.round(w / 2), cy, GW + 14, GH, an.glyph);
        ctx.print(x + Math.round((w - ctx.textWidth(an.name)) / 2), nameY, an.name, 1);
        return;
    }

    /* Between: both icons, and a bounded track with a caret showing how far. */
    const lcx = x + 3 + GW / 2, rcx = x + w - 3 - GW / 2;
    nmWaveGlyph(ctx, lcx, cy, GW, GH, a.glyph);
    nmWaveGlyph(ctx, rcx, cy, GW, GH, b.glyph);

    const t0 = Math.round(lcx + GW / 2 + 4), t1 = Math.round(rcx - GW / 2 - 4);
    if (t1 > t0) {
        nmLine(ctx, t0, cy, t1, cy, 1);
        /* End stops: a bare line reads as a stray rule rather than a span. */
        ctx.fillRect(t0, cy - 2, 1, 5, 1);
        ctx.fillRect(t1, cy - 2, 1, 5, 1);
        nmCaret(ctx, Math.round(t0 + f * (t1 - t0)), cy - 7);
    }

    /* Captions take the full half-width: "Pulse+Saw" is nine characters and is
     * silently clipped to eight at anything tighter. */
    const capW = Math.floor(w / 2) - 4;
    ctx.print(x + 1, nameY, nmFit(ctx, a.name, capW), 1);
    const bn = nmFit(ctx, b.name, capW);
    ctx.print(x + w - 1 - ctx.textWidth(bn), nameY, bn, 1);
};
