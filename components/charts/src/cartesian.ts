/**
 * <Chart /> cartesian renderers — everything drawn on the shared
 * category/value axis frame: bars/stacked/line/combo (and the histogram
 * + streamgraph variants inside bars()), waterfall, candlestick/ohlc,
 * boxplot, arearange/columnrange/dumbbell, lollipop.
 */
import { css, html, type View } from 'lemonadejs';
import { PALETTES, axisFontSpec, fillVar, fontPx, isStrokeMarker, markerStroke, outline, showLabels, type Model, type NormKind, type NormPoint, type NormSeries, type RenderCtx } from './model';
import { DEFAULT_CHART_FONT, boxHits, fixedScale, lerpColor, measureMaxWidth, measureTextWidth, niceExtent, niceScale, parseX, polyPath, smoothControls, smoothPath, stepPath, textOn, thinTickMask, timeTicks, tryPlaceBox, type ObsBox } from './helpers';
import { fit } from './trend';

const DEFAULT_LEFT_GUTTER = 44;
const DEFAULT_RIGHT_GUTTER = 40;
const DEFAULT_PAD_R = 10;
const TICK_PAD = 12;

export interface GutterLayout {
    vars: Record<string, string>;
    left: number;
    right: number;
}

export interface YAxesLayout {
    leftMask: boolean[];
    rightMask: boolean[];
    gutters: GutterLayout;
}

/** Thin left/right value-axis ticks to fit `plotH` and compute measured gutter
 *  widths + CSS vars (--lm-chart-gutter / -r) in one pass. Leaves the default
 *  44px/40px CSS tokens untouched when ticks already fit. */
export const measureYAxes = (
    m: Model,
    ctx: RenderCtx,
    leftShown: boolean,
    leftTicks: number[],
    fmtLeft: (t: number) => string,
    rightShown = false,
    rightTicks: number[] = [],
    fmtRight: (t: number) => string = fmtLeft,
): YAxesLayout => {
    const box = ctx.metrics.value;
    const rootSize = box ? box.fontSize : 16;
    const rootFamily = box ? box.fontFamily : DEFAULT_CHART_FONT;
    const plotH = box ? box.plotH : 0;
    const zIdx = (ts: number[]): number => ts.findIndex((t) => Math.abs(t) < 1e-9);
    const lSpec = axisFontSpec(m.fonts, 'ylabels', rootSize, rootFamily);
    const rSpec = axisFontSpec(m.fonts, 'y2labels', rootSize, rootFamily, 'ylabels');
    const leftMask = leftShown ? thinTickMask(leftTicks.map(() => Math.ceil(lSpec.px * 1.25)), plotH, 4, zIdx(leftTicks)) : [];
    const rightMask = rightShown ? thinTickMask(rightTicks.map(() => Math.ceil(rSpec.px * 1.25)), plotH, 4, zIdx(rightTicks)) : [];
    const vars: Record<string, string> = {};
    let left = leftShown ? DEFAULT_LEFT_GUTTER : DEFAULT_PAD_R;
    let right = rightShown ? DEFAULT_RIGHT_GUTTER : DEFAULT_PAD_R;
    if (!leftShown) {
        vars['--lm-chart-gutter'] = 'var(--lm-chart-pad-r)';
    } else if (leftTicks.length) {
        const labels = leftTicks.filter((_, i) => leftMask[i]).map(fmtLeft);
        if (labels.length) {
            const needed = Math.ceil(measureMaxWidth(labels, lSpec.font, lSpec.px)) + TICK_PAD;
            left = Math.max(DEFAULT_LEFT_GUTTER, needed);
            if (needed > DEFAULT_LEFT_GUTTER || fontPx(m.fonts, 'ylabels', 0) > 0) {
                vars['--lm-chart-gutter'] = left + 'px';
            }
        }
    }
    if (rightShown && rightTicks.length) {
        const labels = rightTicks.filter((_, i) => rightMask[i]).map(fmtRight);
        if (labels.length) {
            const needed = Math.ceil(measureMaxWidth(labels, rSpec.font, rSpec.px)) + TICK_PAD;
            right = Math.max(DEFAULT_RIGHT_GUTTER, needed);
            if (needed > DEFAULT_RIGHT_GUTTER || fontPx(m.fonts, 'y2labels', 0) > 0) {
                vars['--lm-chart-gutter-r'] = right + 'px';
            }
        }
    }
    return { leftMask, rightMask, gutters: { vars, left, right } };
};

interface CatLayout {
    mode: 'flat' | 'wrap' | 'rotate';
    angle: number;
    mask: boolean[];
    thinned: boolean;
    minHeight: number;
    leftOverhang: number;
    rightOverhang: number;
}

/** Count lines `text` takes wrapped on whitespace within `maxLineW` px.
 *  Returns `Infinity` when a single word exceeds `maxLineW` (unless `breakWords`). */
const wrappedLineCount = (
    text: string,
    maxLineW: number,
    font: string,
    px: number,
    breakWords = false,
): number => {
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return 1;
    if (maxLineW <= 0) return Infinity;
    let lines = 1;
    let cur = '';
    for (const w of words) {
        const ww = measureTextWidth(w, font, px);
        if (ww > maxLineW) {
            if (!breakWords) return Infinity;
            if (cur) { lines++; cur = ''; }
            lines += Math.max(1, Math.ceil(ww / maxLineW)) - 1;
            continue;
        }
        const next = cur ? cur + ' ' + w : w;
        if (measureTextWidth(next, font, px) <= maxLineW) cur = next;
        else { lines++; cur = w; }
    }
    return lines;
};

/**
 * Measure category labels against the plot's inner width (`colsW`) and choose
 * the least-intrusive layout: flat → 2-line word-wrap → angled (-35° / -45°) →
 * angled + thinned (always keeping first and last). Falls back to the
 * count-based rule when `colsW <= 0` (unmeasured jsdom).
 */
const layoutCategoryAxis = (
    labels: string[],
    colsW: number,
    font: string,
    px: number,
    explicitAngle: number | null,
): CatLayout => {
    const n = labels.length;
    const all = labels.map(() => true);
    if (!n) return { mode: 'flat', angle: 0, mask: all, thinned: false, minHeight: 0, leftOverhang: 0, rightOverhang: 0 };
    const widths = labels.map((s) => measureTextWidth(s, font, px));
    const maxW = Math.max(0, ...widths);
    const lineH = Math.ceil(px * 1.25);

    if (colsW <= 0) {
        const step = Math.ceil(n / 18) || 1;
        const mask = step <= 1 ? all : thinTickMask(labels.map(() => step), n, 0, -1, 'slot');
        const angle = explicitAngle != null ? Math.abs(explicitAngle) : (n > 8 ? 35 : 0);
        const estW = Math.min(maxW + 6, 130 * (px / 12.8));
        const minHeight = angle !== 0 ? Math.ceil(estW * Math.sin((angle * Math.PI) / 180)) + 12 : 0;
        return { mode: angle !== 0 ? 'rotate' : 'flat', angle, mask, thinned: step > 1, minHeight, leftOverhang: 0, rightOverhang: 0 };
    }

    const slotW = colsW / n;
    const rotated = (rawAngle: number, mask: boolean[]): CatLayout => {
        const angle = Math.abs(rawAngle);
        const rad = (angle * Math.PI) / 180;
        const sinA = Math.sin(rad);
        const cosA = Math.cos(rad);
        let shownMaxW = 0;
        let leftOverhang = 0;
        let rightOverhang = 0;
        for (let i = 0; i < n; i++) {
            if (!mask[i]) continue;
            const w = widths[i];
            if (w > shownMaxW) shownMaxW = w;
            const anchorX = (i + 0.5) * slotW;
            leftOverhang = Math.max(leftOverhang, Math.ceil(w * cosA - anchorX) + 4);
            rightOverhang = Math.max(rightOverhang, Math.ceil(anchorX + lineH * sinA - colsW) + 4);
        }
        return { mode: 'rotate', angle, mask, thinned: mask.some((v) => !v), minHeight: Math.ceil(shownMaxW * sinA + lineH * cosA) + 8, leftOverhang, rightOverhang };
    };

    const fitWidth = slotW - 4;
    if (explicitAngle != null && explicitAngle !== 0) {
        const sinA = Math.sin((Math.abs(explicitAngle) * Math.PI) / 180);
        return rotated(explicitAngle, thinTickMask(labels.map(() => lineH), colsW * sinA, 4, -1, 'slot'));
    }
    if (maxW <= fitWidth) return { mode: 'flat', angle: 0, mask: all, thinned: false, minHeight: 0, leftOverhang: 0, rightOverhang: 0 };
    if (fitWidth > 0 && labels.every((s, i) => widths[i] <= fitWidth || wrappedLineCount(s, fitWidth, font, px) <= 2)) {
        return { mode: 'wrap', angle: 0, mask: all, thinned: false, minHeight: 0, leftOverhang: 0, rightOverhang: 0 };
    }
    if (explicitAngle === 0) {
        const mask = thinTickMask(widths, colsW, 6, -1, 'slot');
        return {
            mode: 'flat', angle: 0, mask, thinned: mask.some((v) => !v), minHeight: 0,
            leftOverhang: Math.max(0, Math.ceil(widths[0] / 2 - 0.5 * slotW) + 2),
            rightOverhang: Math.max(0, Math.ceil(widths[n - 1] / 2 - 0.5 * slotW) + 2),
        };
    }
    if (slotW * Math.sin((35 * Math.PI) / 180) >= lineH + 4) return rotated(35, all);
    if (slotW * Math.sin((45 * Math.PI) / 180) >= lineH + 4) return rotated(45, all);
    return rotated(45, thinTickMask(labels.map(() => lineH), colsW * Math.sin((45 * Math.PI) / 180), 4, -1, 'slot'));
};

/** Render a measured category x-axis view and apply any rotated-label overhang
 *  to `gutters` so no shown label crosses the chart bounds. */
const buildCatAxis = (
    m: Model,
    ctx: RenderCtx,
    labels: string[],
    gutters: GutterLayout,
    rightShown: boolean,
): View => {
    const box = ctx.metrics.value;
    const rootSize = box ? box.fontSize : 16;
    const rootFamily = box ? box.fontFamily : DEFAULT_CHART_FONT;
    const xSpec = axisFontSpec(m.fonts, 'xlabels', rootSize, rootFamily);
    const maxOverhang = box && box.plotW > 0 ? Math.floor(box.plotW * 0.4) : 0;
    const compute = (): CatLayout => {
        const colsW = box && box.plotW > 0 ? Math.max(0, box.plotW - gutters.left - gutters.right) : 0;
        return layoutCategoryAxis(labels, colsW, xSpec.font, xSpec.px, m.labelrotation);
    };
    const applyOverhang = (l: CatLayout): boolean => {
        let changed = false;
        const left = maxOverhang > 0 ? Math.min(l.leftOverhang, maxOverhang) : l.leftOverhang;
        if (left > gutters.left) {
            gutters.left = left;
            gutters.vars['--lm-chart-gutter'] = left + 'px';
            changed = true;
        }
        const right = maxOverhang > 0 ? Math.min(l.rightOverhang, maxOverhang) : l.rightOverhang;
        if (!rightShown && right > gutters.right) {
            gutters.right = right;
            gutters.vars['--lm-chart-pad-r'] = right + 'px';
            if (gutters.vars['--lm-chart-gutter'] === 'var(--lm-chart-pad-r)') gutters.left = right;
            changed = true;
        }
        return changed;
    };
    let lay = compute();
    if (applyOverhang(lay)) {
        lay = compute();
        applyOverhang(lay);
    }
    const cats = labels.map((lbl, i) =>
        html`<div class="lm-chart-cat"><span class="lm-chart-cat-label">${lay.mask[i] ? lbl : ''}</span></div>`);
    const rotate = lay.mode === 'rotate';
    const xaxisStyle = rotate
        ? css({ '--lm-cat-angle': -lay.angle + 'deg', minHeight: lay.minHeight })
        : false;
    return html`<div class="lm-chart-xaxis"
        data-rotate="${rotate ? 'true' : false}"
        data-wrap="${lay.mode === 'wrap' ? 'true' : false}"
        data-step="${lay.mode === 'flat' && lay.thinned ? 'true' : false}"
        style="${xaxisStyle}">${cats}</div>`;
};

interface ObsBar extends ObsBox { col: number; slot: number; neg: boolean; color: string; }
interface ObsSeg { x0: number; y0: number; x1: number; y1: number; pad: number; }
export interface LabelScene {
    horizontal: boolean;
    segs: ObsSeg[];
    boxes: ObsBox[];
    bars: ObsBar[];
    placedLabels: ObsBox[];
    lineLabels?: ObsBox[];
    bounds: ObsBox;
    valFont: string;
    valPx: number;
}

/** Thin box along a bar's value-showing edge (top/bottom for vertical, right/left for horizontal). */
const barEnd = (bar: ObsBar, horizontal: boolean): ObsBox => (
    horizontal
        ? (bar.neg ? { l: bar.l - 1.5, t: bar.t, r: bar.l + 1.5, b: bar.b } : { l: bar.r - 1.5, t: bar.t, r: bar.r + 1.5, b: bar.b })
        : (bar.neg ? { l: bar.l, t: bar.b - 1.5, r: bar.r, b: bar.b + 1.5 } : { l: bar.l, t: bar.t - 1.5, r: bar.r, b: bar.t + 1.5 })
);

/** True when `box` lies over another bar's dark body (needing surface backing for readable contrast). */
const hitsDarkBody = (scene: LabelScene, box: ObsBox, col: number, slot: number): boolean =>
    scene.bars.some((bar) => (bar.col !== col || bar.slot !== slot) && boxHits(box, bar, 0) && textOn(bar.color) === '#ffffff');

/** Liang-Barsky test: does segment (x0,y0)-(x1,y1) intersect box expanded by `pad`? */
const segHitsBox = (s: ObsSeg, b: ObsBox): boolean => {
    const l = b.l - s.pad;
    const t = b.t - s.pad;
    const r = b.r + s.pad;
    const bt = b.b + s.pad;
    const dx = s.x1 - s.x0;
    const dy = s.y1 - s.y0;
    let t0 = 0;
    let t1 = 1;
    const clip = (p: number, q: number): boolean => {
        if (p === 0) return q >= 0;
        const u = q / p;
        if (p < 0) { if (u > t1) return false; if (u > t0) t0 = u; }
        else { if (u < t0) return false; if (u < t1) t1 = u; }
        return true;
    };
    return clip(-dx, s.x0 - l) && clip(dx, r - s.x0) && clip(-dy, s.y0 - t) && clip(dy, bt - s.y0);
};

const hitsScene = (
    scene: LabelScene,
    box: ObsBox,
    col: number,
    slot: number,
    checkSegs = true,
    ownMarker?: ObsBox | null,
): boolean => {
    for (const bar of scene.bars) {
        if ((bar.col !== col || bar.slot !== slot) && boxHits(box, barEnd(bar, scene.horizontal), 0)) return true;
    }
    for (const lbl of scene.placedLabels) if (boxHits(box, lbl, 1.5)) return true;
    for (const b of scene.boxes) if (b !== ownMarker && boxHits(box, b)) return true;
    if (checkSegs) for (const s of scene.segs) if (segHitsBox(s, box)) return true;
    return false;
};

interface BarLabelPlacement {
    hidden?: boolean;
    inside?: boolean;
    backed?: boolean;
    reloc?: boolean;
    style?: Record<string, string | number>;
}

/**
 * Place one bar's value label strictly attached to its own bar:
 *   1. Default outside edge touching the bar's end (clear of everything).
 *   2. Inside the bar (near its end or centred) when measured text fits both
 *      width and height, with contrasting colour via `textOn()`.
 *   3. Same attached outside edge with opaque backing over a crossing line
 *      path only (never covering a marker, another bar, or another label).
 *   4. Otherwise hide — a value label never leaves its mark to search away.
 */
const placeBarLabel = (
    scene: LabelScene,
    bar: ObsBar,
    neg: boolean,
    labelText: string,
    barColor: string,
): BarLabelPlacement | null => {
    const lw = measureTextWidth(labelText, scene.valFont, scene.valPx);
    const lh = Math.ceil(scene.valPx * 1.25);
    const bw = bar.r - bar.l;
    const bh = bar.b - bar.t;
    const tryPut = (b: ObsBox, checkSegs: boolean): boolean =>
        !hitsScene(scene, b, bar.col, bar.slot, checkSegs) && tryPlaceBox(scene.placedLabels, b, scene.bounds, 1.5);

    if (scene.horizontal) {
        const yT = (bar.t + bar.b - lh) / 2;
        const defBox: ObsBox = neg ? { l: bar.l - 4 - lw, t: yT, r: bar.l - 4, b: yT + lh } : { l: bar.r + 4, t: yT, r: bar.r + 4 + lw, b: yT + lh };
        if (tryPut(defBox, true)) return hitsDarkBody(scene, defBox, bar.col, bar.slot) ? { backed: true } : null;
        if (bh >= lh + 2 && bw >= lw + 10) {
            const inBox: ObsBox = neg ? { l: bar.l + 5, t: yT, r: bar.l + 5 + lw, b: yT + lh } : { l: bar.r - 5 - lw, t: yT, r: bar.r - 5, b: yT + lh };
            if (tryPut(inBox, true)) return { inside: true, style: { color: textOn(barColor) } };
        }
        return { hidden: true };
    }

    const cx = (bar.l + bar.r) / 2;
    const wraps = labelText.includes(' ') && lw > bw + 20 && wrappedLineCount(labelText, bw + 24, scene.valFont, scene.valPx) <= 2;
    const ew = wraps ? Math.min(lw, bw + 24) : lw;
    const eh = wraps ? lh * 2 : lh;
    const defT = neg ? bar.b + 3 : bar.t - 3 - eh;
    const defBox: ObsBox = { l: cx - ew / 2, t: defT, r: cx + ew / 2, b: defT + eh };
    if (tryPut(defBox, true)) {
        if (hitsDarkBody(scene, defBox, bar.col, bar.slot)) return { backed: true };
        return !wraps && lw > bw + 20 ? { reloc: true } : null;
    }
    if (bh >= lh + 6 && lw + 4 <= bw) {
        const endY = neg ? bar.b - 4 - lh : bar.t + 4;
        const midY = bar.t + (bh - lh) / 2;
        for (const y of Math.abs(midY - endY) >= 2 ? [endY, midY] : [endY]) {
            if (tryPut({ l: cx - lw / 2, t: y, r: cx + lw / 2, b: y + lh }, true)) {
                return { inside: true, style: { top: Math.round(y - bar.t) + 'px', color: textOn(barColor) } };
            }
        }
    }
    if (scene.boxes.length || scene.segs.length) {
        for (let lift = 2; lift <= 36; lift += 2) {
            const t = neg ? bar.b + 3 + lift : bar.t - 3 - lh - lift;
            const cand: ObsBox = { l: cx - lw / 2, t, r: cx + lw / 2, b: t + lh };
            const band: ObsBox = neg ? { l: cand.l, t: bar.b, r: cand.r, b: cand.b } : { l: cand.l, t: cand.t, r: cand.r, b: bar.t };
            if (scene.placedLabels.some((lbl) => boxHits(band, lbl, 1.5))
                || (scene.lineLabels && scene.lineLabels.some((lbl) => boxHits(band, lbl, 1.5)))) break;
            if (tryPut(cand, true)) {
                return {
                    reloc: true,
                    backed: hitsDarkBody(scene, cand, bar.col, bar.slot),
                    style: neg ? { marginTop: (3 + lift) + 'px' } : { marginBottom: (3 + lift) + 'px' },
                };
            }
        }
    }
    const bT = neg ? bar.b + 3 : bar.t - 3 - lh;
    if (scene.segs.length && tryPut({ l: cx - lw / 2, t: bT, r: cx + lw / 2, b: bT + lh }, false)) return { backed: true };
    return { hidden: true };
};

/** Place a point value label attached directly above or below its point (line,
 *  area, stackedarea, scatter). Adds surface halo over dark bar bodies and
 *  hides when neither attached spot is clear of labels, markers, or bar ends. */
export const placePointLabel = (
    scene: LabelScene,
    px: number,
    py: number,
    text: string,
    ownMarker?: ObsBox | null,
): { pos: 'above' | 'below'; backed: boolean } | null => {
    const lw = measureTextWidth(text, scene.valFont, scene.valPx);
    const lh = Math.ceil(scene.valPx * 1.25);
    const trySide = (t: number): { backed: boolean } | null => {
        const b: ObsBox = { l: px - lw / 2, t, r: px + lw / 2, b: t + lh };
        return !hitsScene(scene, b, -1, -1, false, ownMarker) && tryPlaceBox(scene.placedLabels, b, scene.bounds, 1.5)
            ? { backed: hitsDarkBody(scene, b, -1, -1) } : null;
    };
    const above = trySide(py - 7 - lh);
    if (above) return { pos: 'above', backed: above.backed };
    const below = trySide(py + 7);
    return below ? { pos: 'below', backed: below.backed } : null;
};

/** A value label pinned above (or below) one point, placed in % like the markers
 *  (line/area/stacked area/scatter; independent of the markers). */
export const pointLabel = (x: number, y: number, text: string, dim: string | false, below = false, backed = false): View =>
    html`<span class="lm-chart-point-label" data-dim="${dim}" data-below="${below ? 'true' : false}" data-backed="${backed ? 'true' : false}"
        style="${css({ left: x.toFixed(2) + '%', top: y.toFixed(2) + '%' })}">${text}</span>`;

/** The line of a series: `bordercolor` when set (as on bars, the outline
 *  colour), else its `color`. `color` stays the fill (markers, areas). */
export const lineColor = (s: NormSeries): string => s.bordercolor || s.color;

/** Per-series stroke overrides on top of the stylesheet (width in px). */
export const strokeStyle = (s: NormSeries): string =>
    css(s.width ? { stroke: lineColor(s), 'stroke-width': s.width } : { stroke: lineColor(s) });

/** A marker: filled with `color`; with `bordercolor` its ring takes that
 *  colour (`borderwidth` px) instead of the surface; the stylesheet draws a
 *  9px dot (radius 4.5) unless `markersize` overrides it. */
export const markerStyle = (s: NormSeries, extra: Record<string, string | number>): string => {
    const size = s.markersize != null ? { width: s.markersize * 2, height: s.markersize * 2 } : {};
    // stroked shapes (x/plus/dash/star): no fill, the stylesheet draws the
    // lines from these two variables
    if (isStrokeMarker(s.marker)) {
        const st = markerStroke(s);
        return css({ ...extra, '--lm-mk-c': st.color, '--lm-mk-w': st.width + 'px', ...size });
    }
    const ring = s.bordercolor ? { borderColor: s.bordercolor, borderWidth: s.borderwidth } : {};
    return css({ ...extra, background: s.color, ...ring, ...size });
};

/**
 * The trendline of a series as a path in the 0..100 plot space. `pts` are
 * the data points in value space and `toXY` maps a value pair to the plot.
 */
export const trendPath = (s: NormSeries, pts: Array<{ x: number; y: number }>, toXY: (x: number, y: number) => [number, number], dim: string | false): View | false => {
    const t = s.trendline;
    const line = t ? fit(pts, t) : null;
    if (!t || !line) return false;
    return html`<path class="lm-chart-line lm-chart-trend" d="${polyPath(line.map(([x, y]) => toXY(x, y)))}"
        style="${css({ stroke: t.color || lineColor(s), 'stroke-width': t.width || 1.5 })}"
        data-dashed="${t.dashed === false ? false : 'dashed'}" data-dim="${dim}" />`;
};

/* ----- bar / stacked / line / combo (shared axis; HTML + CSS) ----- */
interface Scale {
    lo: number; hi: number; range: number; baseV: number; basePct: number;
    ticks: number[];
    /** value → 0..1 fraction up the axis (handles log). */
    frac: (v: number) => number;
    /** the axis is reversed (frac and ticks already carry it) */
    rev: boolean;
    /** true when ticks represent 0..100% shares */
    percent: boolean;
}

export const bars = (mFull: Model, ctx0: RenderCtx): View => {
    // zoom: slice the data to the active category window (bar/line only).
    // Either drag-select (zoom) or the navigator strip can drive the window.
    const rangeType = ['bar', 'stackedbar', 'line', 'stackedarea', 'streamgraph', 'histogram'].includes(mFull.type);
    const zoomable = ctx0.zoom() && rangeType; // drag-select on the plot
    const zr = (zoomable || (ctx0.navigator() && rangeType)) ? ctx0.zoomRange.value : null;
    const fullN = mFull.categories.length || (mFull.series[0] ? mFull.series[0].points.length : 0);
    const mz: Model = zr
        ? { ...mFull, categories: mFull.categories.slice(zr[0], zr[1] + 1), series: mFull.series.map((s) => ({ ...s, points: s.points.slice(zr[0], zr[1] + 1) })) }
        : mFull;
    // events report the index in the full data, not in the zoom window
    const ctx: RenderCtx = zr ? { ...ctx0, fire: (p, si, i) => ctx0.fire(p, si, zr[0] + i) } : ctx0;

    // population pyramid (`mirror`, horizontal only): series[0] grows
    // leftward — negate its values here and read ABSOLUTE numbers in every
    // tick/label/tooltip via the local fmt below (the Highcharts recipe,
    // minus making the user supply negative data themselves)
    const mirror = mz.mirror && mz.horizontal && mz.series.length >= 2;
    const m: Model = mirror
        ? { ...mz, series: mz.series.map((s, si) => (si === 0
            ? { ...s, points: s.points.map((p) => (p.gap ? p : { ...p, value: -p.value })) } : s)) }
        : mz;
    const fmt = mirror ? (v: number): string => ctx.fmt(Math.abs(v)) : ctx.fmt;

    const stacked = m.type === 'stackedbar';
    // streamgraph = stacked area with a centred (silhouette) baseline
    const stream = m.type === 'streamgraph';
    const stackedArea = m.type === 'stackedarea' || stream;
    const percent = (stacked || stackedArea) && !stream && m.stackmode === 'percent';
    const n = m.categories.length || (m.series[0] ? m.series[0].points.length : 0);

    // Series are keyed by name; hidden ones drop out and the scale rescales
    const vis = m.series.filter((s) => !ctx.isHidden(s.name));
    const sIndex = (s: NormSeries): number => m.series.indexOf(s);

    // zoom drag handlers (operate on the .lm-chart-cols box)
    const fracOf = (e: MouseEvent): number => {
        const r = (e.currentTarget as Element).getBoundingClientRect();
        return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    };
    const startDrag = (e: MouseEvent): void => { ctx.zsel.value = { a: fracOf(e), b: fracOf(e) }; };
    const moveDrag = (e: MouseEvent): void => { if (ctx.zsel.value) ctx.zsel.value = { a: ctx.zsel.value.a, b: fracOf(e) }; };
    const endDrag = (): void => {
        const sel = ctx.zsel.value;
        ctx.zsel.value = null;
        if (!sel) return;
        const lo = Math.min(sel.a, sel.b);
        const hi = Math.max(sel.a, sel.b);
        if (hi - lo < 0.04) return; // ignore a click/tiny drag
        const curStart = zr ? zr[0] : 0;
        const viewN = (zr ? zr[1] : fullN - 1) - curStart + 1;
        const i0 = Math.max(0, Math.min(curStart + Math.floor(lo * viewN), fullN - 1));
        const i1 = Math.max(i0, Math.min(curStart + Math.ceil(hi * viewN) - 1, fullN - 1));
        if (i1 > i0) ctx.zoomRange.value = [i0, i1];
    };

    // Combo split: only bar series stack on stackedbar; line/area series overlay
    const barSeries = vis.filter((s) => s.type === 'bar');
    const lineSeries = vis.filter((s) => s.type !== 'bar');
    const anyRight = vis.some((s) => s.axis === 'right');
    const anyLeft = vis.some((s) => s.axis !== 'right');
    // pure line/area chart → a thin vertical crosshair instead of a column band
    const crosshair = lineSeries.length > 0 && barSeries.length === 0;
    // horizontal bars: only for pure bar/stacked (categories move to the y-axis)
    const horizontal = m.horizontal && lineSeries.length === 0;
    // the secondary (axis: 'right') series: vertical → the right axis;
    // horizontal → the TOP axis (x2axis). Horizontal stacks and pyramids
    // stay on one axis (a pyramid shares one centred at zero, and an
    // all-secondary stack draws the top axis alone).
    // two value axes (one scale each): vertical left + right, horizontal
    // bottom + top; one-sided secondary series (stacked too) use their own
    // side alone — the other axis is not drawn
    const hasRight = !horizontal && anyRight && anyLeft;
    const rightOnly = !horizontal && anyRight && !anyLeft;
    const topOnly = horizontal && !mirror && anyRight && !anyLeft;
    const dualH = horizontal && !stacked && !mirror && anyRight && anyLeft;
    const leftBars = barSeries.filter((s) => s.axis !== 'right');
    const rightBars = barSeries.filter((s) => s.axis === 'right');
    const dualStackedBars = stacked && hasRight && leftBars.length > 0 && rightBars.length > 0;
    // the right gutter is reserved only while its tick labels show (the scale stays)
    const rightGap = (hasRight || rightOnly) && m.y2labels;
    // reversed axes are physical: vertical → yreverse flips the values;
    // horizontal → the values are on x (xreverse), while yreverse flips the
    // category order in CSS. A reversed category x arrives as reversed data
    // (index.ts), a continuous x flips its positions here.
    const valueReverse = horizontal ? (topOnly ? m.x2reverse : m.xreverse) : (rightOnly ? m.y2reverse : m.yreverse);

    // continuous x (datetime/linear): line/area points sit at their x VALUE,
    // not evenly by index; ticks are smart date/number boundaries
    const continuousX = (m.xtype === 'datetime' || m.xtype === 'linear') && lineSeries.length > 0 && barSeries.length === 0;
    const xvals = continuousX
        ? Array.from({ length: n }, (_, i) => {
            const p = m.series[0] && m.series[0].points[i];
            return p && p.x !== i ? p.x : parseX(m.categories[i], m.xtype);
        })
        : [];
    const xFinite = xvals.filter((v) => Number.isFinite(v));
    const xmin = xFinite.length ? Math.min(...xFinite) : 0;
    const xmax = xFinite.length ? Math.max(...xFinite) : 1;
    const xspan = xmax - xmin || 1;

    // Columns + x-labels are evenly distributed (no percentage gap — that
    // breaks past ~25 columns); continuous x positions by value instead.
    // continuous x position (0..100), mirrored by xaxis.reverse
    const xAt = (v: number): number => {
        const p = ((v - xmin) / xspan) * 100;
        return m.xreverse ? 100 - p : p;
    };
    const colCenter = (i: number): number =>
        continuousX ? xAt(xvals[i]) : ((i + 0.5) / n) * 100;
    // the data of a reversed category x is reversed (index.ts): i → original
    const catFlip = m.xreverse && !horizontal && !continuousX;

    // continuous x has no evenly-spaced columns → per-marker tooltips, not shared
    const shared = m.tooltip && m.sharedtooltip && !continuousX;

    // Live container metrics & font defaults (null in unstubbed jsdom)
    const box = ctx.metrics.value;
    const rootSize = box ? box.fontSize : 16;
    const rootFamily = box ? box.fontFamily : DEFAULT_CHART_FONT;
    const plotH = box ? box.plotH : 0;

    // Horizontal category gutter width depends only on categories + plotW
    const hYSpec = horizontal ? axisFontSpec(m.fonts, 'ylabels', rootSize, rootFamily) : null;
    const ycatsW = horizontal && m.ylabels && hYSpec
        ? Math.min(
            box && box.plotW > 0 ? Math.max(48, Math.floor(box.plotW * 0.42)) : 150 * (hYSpec.px / 12.8),
            Math.max(48, Math.ceil(measureMaxWidth(
                Array.from({ length: n }, (_, i) => (m.categories[i] != null ? String(m.categories[i]) : '')),
                hYSpec.font, hYSpec.px,
            )) + 12),
        )
        : 0;

    // Build a scale for a set of series (one per y-axis); fixedK aligns the
    // secondary axis to the primary's interval count so gridlines line up.
    const buildScale = (sset: NormSeries[], useY: boolean, fixedK: number | null, rev: boolean): Scale => {
        let dmin = 0;
        let dmax = 0;
        const setBars = stacked ? sset.filter((s) => s.type === 'bar') : [];
        const setStacked = stackedArea || setBars.length > 0;
        const setPercent = percent && setStacked;
        if (setPercent) { dmax = 100; }
        else if (setStacked) {
            const stackSrc = stackedArea ? sset : setBars;
            for (let i = 0; i < n; i++) {
                let pos = 0;
                let neg = 0;
                for (const s of stackSrc) {
                    const p = s.points[i];
                    const v = p && !p.gap ? p.value : 0;
                    if (v >= 0) pos += v; else neg += v;
                }
                dmax = Math.max(dmax, pos);
                dmin = Math.min(dmin, neg);
            }
            // unstacked line/area series sharing an axis with stacked bars
            // extend the scale on their own values instead of summing with bars
            if (!stackedArea) {
                for (const s of sset) {
                    if (s.type === 'bar') continue;
                    for (const p of s.points) {
                        if (p.gap) continue;
                        dmax = Math.max(dmax, p.value);
                        dmin = Math.min(dmin, p.value);
                    }
                }
            }
            // streamgraph: bands hang half above / half below the midline
            if (stream) { const half = (dmax - dmin) / 2; dmax = half; dmin = -half; }
        } else {
            dmin = Infinity;
            dmax = -Infinity;
            for (const s of sset) for (const p of s.points) {
                if (p.gap) continue;
                dmax = Math.max(dmax, p.value);
                dmin = Math.min(dmin, p.value);
            }
            if (!Number.isFinite(dmin)) { dmin = 0; dmax = 0; }
            // bars (and area fills) anchor at zero; a pure LINE set floats
            // on its data range instead (Highcharts startOnTick behaviour),
            // so a 30–60 series fills the plot with no dead band below it
            if (!(sset.length && sset.every((s) => s.type === 'line'))) {
                dmin = Math.min(dmin, 0);
                dmax = Math.max(dmax, 0);
            }
        }
        let lo: number;
        let hi: number;
        let ticks: number[];
        // logarithmic axis (positive data only; bars/lines, not stacked/percent)
        const useLog = m.ylog && !setPercent && !setStacked && dmax > 0;
        if (setPercent) {
            lo = 0; hi = 100;
            const k = fixedK || 4;
            ticks = Array.from({ length: k + 1 }, (_, i) => Math.round(((k - i) / k) * 100 * 1e9) / 1e9);
        } else if (useLog) {
            const loExp = Math.floor(Math.log10(dmin > 0 ? dmin : dmax / 100));
            const hiExp = Math.ceil(Math.log10(dmax));
            lo = Math.pow(10, loExp);
            hi = Math.pow(10, Math.max(hiExp, loExp + 1));
            ticks = [];
            for (let e = Math.log10(hi); e >= Math.log10(lo) - 1e-9; e--) ticks.push(Math.pow(10, e));
        } else if (useY && (m.ymin != null || m.ymax != null || m.ystep != null)) {
            const auto = niceScale(dmin, dmax);
            lo = m.ymin != null ? m.ymin : auto.lo;
            hi = m.ymax != null ? m.ymax : auto.hi;
            if (!(hi > lo)) hi = lo + 1;
            // a fixed tick distance walks up from the lower bound (at most 50 ticks)
            const step = m.ystep != null && (hi - lo) / m.ystep <= 50 ? m.ystep : (hi - lo) / 4;
            ticks = [];
            for (let v = lo; v <= hi + step * 1e-6; v += step) ticks.unshift(Math.round(v * 1e9) / 1e9);
        } else if (fixedK != null) {
            const sc = fixedScale(dmin, dmax, fixedK);
            lo = sc.lo; hi = sc.hi; ticks = sc.ticks;
        } else if (sset.length && sset.every((s) => s.type === 'line')) {
            // pure line set: a zero-free extent (niceScale would re-anchor
            // the axis at zero); ticks come back ascending → flip for the
            // top-down gridline rows
            const sc = niceExtent(dmin, dmax, 4);
            lo = sc.lo; hi = sc.hi; ticks = [...sc.ticks].reverse();
        } else {
            const sc = niceScale(dmin, dmax);
            lo = sc.lo; hi = sc.hi; ticks = sc.ticks;
            // Horizontal unstacked bars place value labels past the bar end:
            // expand auto bounds when measured label text would reach past the plot edge.
            if (horizontal && !stacked && box && box.plotW > 0) {
                const hPlotW = Math.max(40, box.plotW - ycatsW - 10);
                const valSpec = axisFontSpec(m.fonts, null, rootSize, rootFamily, undefined, 0.7, true);
                const autoBase = Math.max(lo, Math.min(hi, 0));
                const curRange = hi - lo || 1;
                let reqLo = dmin;
                let reqHi = dmax;
                for (const s of sset) {
                    if (!showLabels(s, m)) continue;
                    for (const p of s.points) {
                        if (p.gap || p.value === 0) continue;
                        const lw = Math.min(hPlotW * 0.45, Math.ceil(measureTextWidth(fmt(p.value), valSpec.font, valSpec.px)) + 8);
                        const upF = (p.value - lo) / curRange;
                        const posF = rev ? 1 - upF : upF;
                        const growsRight = (p.value >= autoBase) !== rev;
                        if (growsRight && posF * hPlotW + lw > hPlotW) {
                            if (!rev) reqHi = Math.max(reqHi, lo + ((p.value - lo) * hPlotW) / (hPlotW - lw));
                            else reqLo = Math.min(reqLo, hi - ((hi - p.value) * hPlotW) / (hPlotW - lw));
                        } else if (!growsRight && posF * hPlotW - lw < 0) {
                            if (!rev) reqLo = Math.min(reqLo, hi - ((hi - p.value) * hPlotW) / (hPlotW - lw));
                            else reqHi = Math.max(reqHi, lo + ((p.value - lo) * hPlotW) / (hPlotW - lw));
                        }
                    }
                }
                if (reqHi > hi || reqLo < lo) {
                    const adj = niceScale(reqLo, reqHi);
                    lo = adj.lo; hi = adj.hi; ticks = adj.ticks;
                }
            }
        }
        const range = hi - lo || 1;
        const baseV = useLog ? lo : Math.max(lo, Math.min(hi, 0));
        const logLo = useLog ? Math.log10(lo) : 0;
        const logSpan = useLog ? Math.log10(hi) - logLo || 1 : 1;
        const up = useLog
            ? (v: number): number => (Math.log10(Math.max(lo, Math.min(hi, v))) - logLo) / logSpan
            : (v: number): number => (v - lo) / range;
        // a reversed axis grows downwards: the fraction flips, the ticks too
        const frac = rev ? (v: number): number => 1 - up(v) : up;
        if (rev) ticks = [...ticks].reverse();
        return { lo, hi, range, baseV, basePct: frac(baseV) * 100, ticks, frac, rev, percent: setPercent };
    };

    const primarySet = dualH || (hasRight && !stackedArea) ? vis.filter((s) => s.axis !== 'right') : vis;
    const primary = buildScale(primarySet, true, null, valueReverse);
    const secondary = hasRight || dualH
        ? buildScale(vis.filter((s) => s.axis === 'right'), false, primary.ticks.length - 1, horizontal ? m.x2reverse : m.y2reverse)
        : null;
    const scaleOf = (s: NormSeries): Scale => (s.axis === 'right' && secondary ? secondary : primary);
    const ticks = primary.ticks;
    const baseV = primary.baseV;
    const fmtTick = (t: number, sc: Scale): string => (sc.percent ? Math.round(t) + '%' : fmt(t));

    const zeroIdxOf = (ts: number[]): number => ts.findIndex((t) => Math.abs(t) < 1e-9);
    const rightScale = rightOnly ? primary : secondary;
    const leftLabels = m.ylabels && !rightOnly;
    const { leftMask: leftTickMask, rightMask: rightTickMask, gutters } = !horizontal
        ? measureYAxes(
            m, ctx, leftLabels, ticks, (t) => fmtTick(t, primary),
            !!(rightScale && rightGap), rightScale ? rightScale.ticks : [], (t) => fmtTick(t, rightScale!),
        )
        : { leftMask: [], rightMask: [], gutters: { vars: {}, left: DEFAULT_PAD_R, right: DEFAULT_PAD_R } };

    // Settle category axis (and any rotated-label overhang on gutters / pad-r)
    // BEFORE projecting combo line/bar collision geometry.
    const catLabels = Array.from({ length: n }, (_, i) => (m.categories[i] != null ? String(m.categories[i]) : ''));
    const catAxisView = !horizontal && m.xlabels && !continuousX
        ? buildCatAxis(m, ctx, catLabels, gutters, rightGap) : false;

    // Horizontal value-axis ticks & right pad settle before LabelScene so
    // horizontal bar geometry uses the exact rendered plot width.
    const hTopScale = horizontal ? (topOnly ? primary : dualH ? secondary : null) : null;
    const hShowBottom = horizontal && !topOnly;
    let hBottomRow: { labels: string[]; widths: number[]; mask: boolean[] } | null = null;
    let hTopRow: { labels: string[]; widths: number[]; mask: boolean[] } | null = null;
    let hPadR = DEFAULT_PAD_R;
    if (horizontal) {
        const xSpec = axisFontSpec(m.fonts, 'xlabels', rootSize, rootFamily);
        const x2Spec = axisFontSpec(m.fonts, 'x2labels', rootSize, rootFamily, 'xlabels');
        const hAvail = box && box.plotW > 0 ? Math.max(0, box.plotW - ycatsW - DEFAULT_PAD_R) : 0;
        const hRowData = (sc: Scale, spec: { font: string; px: number }): { labels: string[]; widths: number[]; mask: boolean[] } => {
            const ordered = [...sc.ticks].reverse();
            const labels = ordered.map((t) => fmtTick(t, sc));
            const widths = labels.map((s) => measureTextWidth(s, spec.font, spec.px));
            return { labels, widths, mask: thinTickMask(widths, hAvail, 10, zeroIdxOf(ordered)) };
        };
        hBottomRow = hShowBottom && m.xlabels ? hRowData(primary, xSpec) : null;
        hTopRow = hTopScale && m.x2labels ? hRowData(hTopScale, x2Spec) : null;
        for (const row of [hBottomRow, hTopRow]) {
            if (row && row.widths.length) hPadR = Math.max(hPadR, Math.ceil(row.widths[row.widths.length - 1] / 2) + 2);
        }
    }

    // Shared bar span math (used by both LabelScene and renderBars so bar
    // positions are computed once for stacked, percent, grouped and mirrored bars).
    const barSpans = (i: number, grp: NormSeries[]): Array<{ s: NormSeries; pt: NormPoint; sc: Scale; bottom: number; len: number }> => {
        const colTot = grp.reduce((sum, s) => sum + (s.points[i] && !s.points[i].gap ? s.points[i].value : 0), 0);
        let accPos = 0;
        let accNeg = 0;
        const out: Array<{ s: NormSeries; pt: NormPoint; sc: Scale; bottom: number; len: number }> = [];
        for (const s of grp) {
            const pt = s.points[i];
            if (!pt || pt.gap) continue;
            const sc = scaleOf(s);
            const v = pt.value;
            let len: number;
            let bottom: number;
            if (percent) { len = colTot > 0 ? (v / colTot) * 100 : 0; bottom = accPos; accPos += len; }
            else if (stacked) {
                const base = sc.rev ? 100 - sc.basePct : sc.basePct;
                len = (Math.abs(v) / sc.range) * 100;
                if (v >= 0) { bottom = base + accPos; accPos += len; }
                else { bottom = base - accNeg - len; accNeg += len; }
            } else {
                const cv = Math.max(sc.lo, Math.min(sc.hi, v));
                const a = sc.frac(Math.min(cv, sc.baseV)) * 100;
                const b = sc.frac(Math.max(cv, sc.baseV)) * 100;
                bottom = Math.min(a, b);
                len = Math.abs(b - a);
            }
            if (sc.rev && (percent || stacked)) bottom = 100 - bottom - len;
            out.push({ s, pt, sc, bottom, len });
        }
        return out;
    };

    const markerBoxMap = new Map<string, ObsBox>();
    const barRectMap = new Map<string, ObsBar>();
    const labelScene: LabelScene | null = ((): LabelScene | null => {
        const anyLbl = barSeries.some((s) => showLabels(s, m)) || lineSeries.some((s) => showLabels(s, m));
        if (!anyLbl || !box || box.plotW <= 0 || plotH <= 0 || !n) return null;
        const valSpec = axisFontSpec(m.fonts, null, rootSize, rootFamily, undefined, 0.7, true);
        const segs: ObsSeg[] = [];
        const boxes: ObsBox[] = [];
        const barRects: ObsBar[] = [];
        const lineLabels: ObsBox[] = [];
        const hasTopHeader = !!(m.title || m.subtitle) && m.titleposition !== 'bottom';
        const plotW = horizontal ? Math.max(40, box.plotW - ycatsW - hPadR) : Math.max(40, box.plotW - gutters.left - gutters.right);
        const slotCount = dualStackedBars ? 2 : stacked ? 1 : Math.max(1, barSeries.length);
        const groups = dualStackedBars ? [leftBars, rightBars] : stacked ? [barSeries] : barSeries.map((s) => [s]);
        const slotW = plotW / n;
        const barslotW = Math.max(2, (0.6 * slotW - 3 * (slotCount - 1)) / slotCount);
        const barW = stacked ? Math.min(56, dualStackedBars ? barslotW * 0.8 : 0.8 * slotW) : barslotW * 0.8;
        const rowH = plotH / n;
        const barslotH = rowH / slotCount;
        const hFrac = stacked ? 0.48 : mirror ? 0.68 : (slotCount === 1 ? 0.48 : 0.8);
        const barH = (stacked || mirror ? rowH : barslotH) * hFrac;

        for (let j = 0; j < n; j++) {
            const vi = m.yreverse ? n - 1 - j : j;
            groups.forEach((grp, slot) => {
                for (const { s, pt, sc, bottom, len } of barSpans(j, grp)) {
                    const neg = (pt.value < sc.baseV) !== sc.rev;
                    let rect: ObsBar;
                    if (horizontal) {
                        const t = stacked || mirror
                            ? vi * rowH + rowH * ((1 - hFrac) / 2)
                            : vi * rowH + slot * barslotH + barslotH * ((1 - hFrac) / 2);
                        rect = { col: j, slot, neg, color: s.color, l: (bottom / 100) * plotW, r: ((bottom + len) / 100) * plotW, t, b: t + barH };
                    } else {
                        const cx = stacked && !dualStackedBars
                            ? (j + 0.5) * slotW
                            : j * slotW + 0.2 * slotW + slot * (barslotW + 3) + barslotW / 2;
                        rect = { col: j, slot, neg, color: s.color, l: cx - barW / 2, r: cx + barW / 2, t: (1 - (bottom + len) / 100) * plotH, b: (1 - bottom / 100) * plotH };
                    }
                    barRects.push(rect);
                    barRectMap.set(`${j}:${sIndex(s)}`, rect);
                }
            });
        }
        const pushRun = (run: Array<[number, number]>, ls: NormSeries, pad: number): void => {
            if (run.length < 2) return;
            if (ls.step) {
                const mid = ls.step === 'mid';
                for (let k = 1; k < run.length; k++) {
                    const [x0, y0] = run[k - 1];
                    const [x1, y1] = run[k];
                    if (mid) {
                        const xm = (x0 + x1) / 2;
                        segs.push({ x0, y0, x1: xm, y1: y0, pad }, { x0: xm, y0, x1: xm, y1, pad }, { x0: xm, y0: y1, x1, y1, pad });
                    } else {
                        segs.push({ x0, y0, x1, y1: y0, pad }, { x0: x1, y0, x1, y1, pad });
                    }
                }
            } else if (ls.smooth && run.length >= 3) {
                const ctrls = smoothControls(run);
                for (let k = 0; k < ctrls.length; k++) {
                    const [c1x, c1y, c2x, c2y, x2, y2] = ctrls[k];
                    const [x1, y1] = run[k];
                    let prevX = x1;
                    let prevY = y1;
                    for (let s = 1; s <= 4; s++) {
                        const u = s / 4;
                        const omt = 1 - u;
                        const bx = omt * omt * omt * x1 + 3 * omt * omt * u * c1x + 3 * omt * u * u * c2x + u * u * u * x2;
                        const by = omt * omt * omt * y1 + 3 * omt * omt * u * c1y + 3 * omt * u * u * c2y + u * u * u * y2;
                        segs.push({ x0: prevX, y0: prevY, x1: bx, y1: by, pad });
                        prevX = bx;
                        prevY = by;
                    }
                }
            } else {
                for (let k = 1; k < run.length; k++) {
                    segs.push({ x0: run[k - 1][0], y0: run[k - 1][1], x1: run[k][0], y1: run[k][1], pad });
                }
            }
        };
        if (!horizontal && !stackedArea) {
            for (const ls of lineSeries) {
                const sc = scaleOf(ls);
                const pad = (ls.width || 2) / 2 + 3;
                const showMk = ls.markers != null ? ls.markers : m.markers;
                const mkR = (ls.markersize != null ? ls.markersize : 4.5) + 1.5;
                let run: Array<[number, number]> = [];
                for (let j = 0; j < n; j++) {
                    const p = ls.points[j];
                    if (!p || p.gap) {
                        if (run.length && !ls.connectgaps) { pushRun(run, ls, pad); run = []; }
                        continue;
                    }
                    const px = (colCenter(j) / 100) * plotW;
                    const py = (1 - sc.frac(p.value)) * plotH;
                    run.push([px, py]);
                    if (showMk) {
                        const mb: ObsBox = { l: px - mkR, t: py - mkR, r: px + mkR, b: py + mkR };
                        boxes.push(mb);
                        markerBoxMap.set(`${sIndex(ls)}:${j}`, mb);
                    }
                    if (showLabels(ls, m)) {
                        const lw = measureTextWidth(fmt(p.value), valSpec.font, valSpec.px);
                        const lh = Math.ceil(valSpec.px * 1.25);
                        lineLabels.push({ l: px - lw / 2, t: py - 7 - lh, r: px + lw / 2, b: py - 7 });
                    }
                }
                if (run.length) pushRun(run, ls, pad);
            }
        }
        const bounds: ObsBox = horizontal
            ? { l: 0, r: plotW + hPadR - 2, t: hasTopHeader || !!(hTopScale && (m.x2title || m.x2labels)) ? -6 : 0, b: plotH }
            : { l: -(gutters.left - 2), r: plotW + gutters.right - 2, t: -(hasTopHeader ? 22 : 16) + 2, b: plotH };
        return { horizontal, segs, boxes, bars: barRects, placedLabels: [], lineLabels, bounds, valFont: valSpec.font, valPx: valSpec.px };
    })();

    const column = (i: number): View => {
        const cat = m.categories[i] != null ? m.categories[i] : '';

        const renderBars = (bars: NormSeries[], slotIdx = 0): Array<View | false> =>
            barSpans(i, bars).map(({ s, pt, sc, bottom, len }) => {
                const v = pt.value;
                const share = percent ? Math.round(len) : null;
                const tipName = cat ? cat + ' · ' + s.name : s.name;
                const tipValue = share != null ? fmt(v) + ' (' + share + '%)' : fmt(v);
                const labelText = share != null ? share + '%' : fmt(v);
                const neg = (v < sc.baseV) !== sc.rev;
                let showLabel = showLabels(s, m) && v !== 0 && (!stacked || labelScene != null || len >= 9);
                let placed: BarLabelPlacement | null = null;
                if (showLabel && labelScene) {
                    const rect = barRectMap.get(`${i}:${sIndex(s)}`);
                    if (rect && stacked) {
                        const lw = measureTextWidth(labelText, labelScene.valFont, labelScene.valPx);
                        const lh = Math.ceil(labelScene.valPx * 1.25);
                        const lbox: ObsBox = { l: (rect.l + rect.r - lw) / 2, t: (rect.t + rect.b - lh) / 2, r: (rect.l + rect.r + lw) / 2, b: (rect.t + rect.b + lh) / 2 };
                        if (!(rect.r - rect.l >= lw + 6 && rect.b - rect.t >= lh + 2 && !hitsScene(labelScene, lbox, i, slotIdx, false) && tryPlaceBox(labelScene.placedLabels, lbox, labelScene.bounds, 1.5))) {
                            showLabel = false;
                        }
                    } else if (rect) {
                        placed = placeBarLabel(labelScene, rect, neg, labelText, s.color);
                        if (placed && placed.hidden) showLabel = false;
                    }
                }
                // bottom/height map to the value axis; horizontal swaps them to left/width
                const barStyle = horizontal
                    ? css({ left: bottom + '%', width: len + '%', background: s.color, boxShadow: outline(s.bordercolor, s.borderwidth) })
                    : css({ bottom: bottom + '%', height: len + '%', background: s.color, boxShadow: outline(s.bordercolor, s.borderwidth) });
                return html`<div class="lm-chart-bar" data-orient="${horizontal ? 'h' : false}"
                    style="${barStyle}"
                    data-neg="${neg ? 'true' : false}"
                    data-dim="${ctx.hover.value && ctx.hover.value !== s.name ? 'true' : false}"
                    onmousemove="${(e: MouseEvent) => {
                        if (!shared) ctx.showTip(e, tipName, [{ name: s.name, value: tipValue, color: s.color, border: s.bordercolor }]);
                    }}"
                    onmouseleave="${() => { if (!shared) ctx.hideTip(); }}"
                    onclick="${() => ctx.fire({ ...pt, color: s.color }, sIndex(s), i)}">${
                    showLabel ? html`<span class="lm-chart-value"
                        data-inside="${placed && placed.inside ? 'true' : false}"
                        data-backed="${placed && placed.backed ? 'true' : false}"
                        data-reloc="${placed && placed.reloc ? 'true' : false}"
                        style="${placed && placed.style && Object.keys(placed.style).length ? css(placed.style) : false}">${labelText}</span>` : false
                }</div>`;
            });

        // Stacked: all bars on one axis share one slot; when bars span both
        // vertical axes, each axis stacks in its own barslot so two scales
        // never sum together. Grouped/combo: one slot per bar series.
        const inner = dualStackedBars
            ? [leftBars, rightBars].map((grp, gi) => html`<div class="lm-chart-barslot">${renderBars(grp, gi)}</div>`)
            : stacked
                ? renderBars(barSeries, 0)
                : barSeries.map((s, bi) => html`<div class="lm-chart-barslot">${renderBars([s], bi)[0]}</div>`);

        const colTip = (e: MouseEvent): void => {
            ctx.hoverCol.value = i;
            ctx.showTip(e, cat || 'Series', vis.filter((s) => s.points[i] && !s.points[i].gap).map((s) => ({
                name: s.name, value: fmt(s.points[i].value), color: s.color,
                border: s.bordercolor,
            })));
        };
        return html`<div class="lm-chart-col"
            onmousemove="${(e: MouseEvent) => { if (shared && !ctx.zsel.value) colTip(e); }}"
            ontouchstart="${(e: MouseEvent) => { if (shared) colTip(e); }}"
            ontouchmove="${(e: MouseEvent) => { if (shared) colTip(e); }}"
            onmouseleave="${() => { if (shared) ctx.hideTip(); }}">
            <div class="lm-chart-band" data-on="${ctx.hoverCol.value === i || ctx.kb.value === i ? 'true' : false}"
                data-kb="${ctx.kb.value === i ? 'true' : false}"
                data-line="${crosshair ? 'true' : false}"></div>
            <div class="lm-chart-stack" data-stacked="${stacked ? 'true' : false}"
                data-dual="${dualStackedBars ? 'true' : false}"
                data-orient="${horizontal ? 'h' : false}"
                data-mirror="${mirror ? 'true' : false}">${inner}</div>
        </div>`;
    };

    // Line/area overlay: SVG paths (non-scaling stroke) + HTML markers. Each
    // series plots against its own axis; gaps (null points) break the line.
    const lineOverlay = ((): View | false => {
        if (lineSeries.length === 0) return false;
        // drawing order: a filled series is drawn whole (its fill, then its
        // stroke) in series order, so a later area covers an earlier one's
        // stroke as in Excel; unfilled lines go on top of every area
        const areas: View[] = [];
        const paths: View[] = [];
        const markers: View[] = [];

        // Stacked area: series accumulate; each band sits on the one below.
        if (stackedArea) {
            const sc = primary;
            const yOf = (val: number): number => (1 - sc.frac(val)) * 100;
            // the value a series draws at i: its point, or — bridging a gap
            // (connectgaps) — the straight line between its neighbours; null
            // breaks the series there and adds nothing to the stack
            const drawn = new Map<NormSeries, Array<number | null>>();
            for (const s of lineSeries) {
                const vals: Array<number | null> = [];
                for (let i = 0; i < n; i++) {
                    const p = s.points[i];
                    if (p && !p.gap) { vals.push(p.value); continue; }
                    if (!s.connectgaps) { vals.push(null); continue; }
                    let a = i - 1; while (a >= 0 && (!s.points[a] || s.points[a].gap)) a--;
                    let b = i + 1; while (b < n && (!s.points[b] || s.points[b].gap)) b++;
                    vals.push(a >= 0 && b < n ? s.points[a].value + ((s.points[b].value - s.points[a].value) * (i - a)) / (b - a) : null);
                }
                drawn.set(s, vals);
            }
            const valAt = (s: NormSeries, i: number): number | null => (drawn.get(s) as Array<number | null>)[i];
            const colTotal = (i: number): number => lineSeries.reduce((sum, sr) => sum + (valAt(sr, i) || 0), 0);
            // streamgraph: each column's stack starts at -total/2 (silhouette)
            const cum = Array.from({ length: n }, (_, i) => (stream ? -colTotal(i) / 2 : 0));
            for (const s of lineSeries) {
                const dim = ctx.hover.value && ctx.hover.value !== s.name ? 'true' : false;
                const topPts: Array<[number, number]> = [];
                // the band splits into runs at the breaks (unbridged gaps)
                const runs: Array<{ top: Array<[number, number]>; bot: Array<[number, number]> }> = [];
                let run: { top: Array<[number, number]>; bot: Array<[number, number]> } | null = null;
                for (let i = 0; i < n; i++) {
                    const v = valAt(s, i);
                    const x = colCenter(i);
                    if (v == null) { topPts.push([x, yOf(cum[i])]); run = null; continue; }
                    const add = percent ? (v / (colTotal(i) || 1)) * 100 : v;
                    if (!run) { run = { top: [], bot: [] }; runs.push(run); }
                    run.bot.push([x, yOf(cum[i])]);
                    cum[i] += add;
                    run.top.push([x, yOf(cum[i])]);
                    topPts.push([x, yOf(cum[i])]);
                }
                // streams smooth both edges when the series asks for it
                const curved = stream && s.smooth;
                for (const r of runs) {
                    if (r.top.length < 2) continue;
                    const topD = curved ? smoothPath(r.top) : polyPath(r.top);
                    let areaD: string;
                    if (curved) {
                        areaD = topD + ' ' + smoothPath([...r.bot].reverse()).replace(/^M/, 'L') + ' Z';
                    } else {
                        areaD = topD;
                        for (let i = r.bot.length - 1; i >= 0; i--) areaD += ' L ' + r.bot[i][0].toFixed(2) + ',' + r.bot[i][1].toFixed(2);
                        areaD += ' Z';
                    }
                    areas.push(html`<path class="lm-chart-areafill" d="${areaD}" data-stacked="true"
                        style="${css({ fill: s.color, ...fillVar(s) })}" data-dim="${dim}" data-stream="${stream ? 'true' : false}" />`);
                    // streams read as soft ribbons: no top stroke, no markers
                    if (!stream) areas.push(html`<path class="lm-chart-line" d="${topD}"
                        style="${css({ stroke: lineColor(s) })}" data-dim="${dim}" />`);
                }
                if ((s.markers != null ? s.markers : m.markers) && !stream) {
                    for (let i = 0; i < n; i++) {
                        const p = s.points[i];
                        if (!p || p.gap) continue;
                        const [x, y] = topPts[i];
                        const cat = m.categories[i] != null ? m.categories[i] : '';
                        const tipName = cat ? cat + ' · ' + s.name : s.name;
                        markers.push(html`<span class="lm-chart-marker" data-shape="${s.marker || false}"
                            style="${markerStyle(s, { left: x.toFixed(2) + '%', top: y.toFixed(2) + '%' })}"
                            data-dim="${dim}" data-hot="${ctx.hoverCol.value === i ? 'true' : false}"
                            onmousemove="${(e: MouseEvent) => { if (!shared) ctx.showTip(e, tipName, [{ name: s.name, value: fmt(p.value), color: s.color, border: s.bordercolor }]); }}"
                            onmouseleave="${() => { if (!shared) ctx.hideTip(); }}"
                            onclick="${() => ctx.fire({ ...p, color: s.color }, sIndex(s), i)}"></span>`);
                    }
                }
                // value labels: one per point on the band's top edge, with or
                // without markers (streams stay unlabelled: soft ribbons);
                // 100%-stacked shows the share like the stacked bars
                if (showLabels(s, m) && !stream) {
                    const saW = box && box.plotW > 0 ? Math.max(40, box.plotW - gutters.left - gutters.right) : 0;
                    for (let i = 0; i < n; i++) {
                        const p = s.points[i];
                        if (!p || p.gap) continue;
                        const [x, y] = topPts[i];
                        const text = percent ? Math.round((p.value / (colTotal(i) || 1)) * 100) + '%' : fmt(p.value);
                        if (labelScene && saW > 0) {
                            const res = placePointLabel(labelScene, (x / 100) * saW, (y / 100) * plotH, text);
                            if (res) markers.push(pointLabel(x, y, text, dim, res.pos === 'below', res.backed));
                        } else markers.push(pointLabel(x, y, text, dim));
                    }
                }
            }
            return html`<div class="lm-chart-lineoverlay" data-interactive="${shared ? false : 'true'}">
                <svg class="lm-chart-linesvg" viewBox="0 0 100 100" preserveAspectRatio="none">${areas}${paths}</svg>
                ${markers}
            </div>`;
        }

        // line-end series labels, nudged apart when two lines end close
        const endLabels: Array<{ x: number; y: number; name: string; color: string; dim: string | false }> = [];

        for (const s of lineSeries) {
            const sc = scaleOf(s);
            const xy = (i: number, v: number): [number, number] =>
                [colCenter(i), (1 - sc.frac(v)) * 100];
            // split into segments on gaps
            const segs: Array<Array<[number, number]>> = [];
            let cur: Array<[number, number]> = [];
            for (let i = 0; i < n; i++) {
                const p = s.points[i];
                // a gap breaks the line, unless the series bridges its gaps
                if (!p || p.gap) { if (cur.length && !s.connectgaps) { segs.push(cur); cur = []; } continue; }
                cur.push(xy(i, p.value));
            }
            if (cur.length) segs.push(cur);
            const dim = ctx.hover.value && ctx.hover.value !== s.name ? 'true' : false;
            const baseY = (1 - sc.frac(sc.baseV)) * 100;
            for (const seg of segs) {
                const d = s.step ? stepPath(seg, s.step === 'mid') : s.smooth ? smoothPath(seg) : polyPath(seg);
                if (s.type === 'area' && seg.length) {
                    const areaD = d + ' L ' + seg[seg.length - 1][0].toFixed(2) + ',' + baseY.toFixed(2) +
                        ' L ' + seg[0][0].toFixed(2) + ',' + baseY.toFixed(2) + ' Z';
                    areas.push(html`<path class="lm-chart-areafill" d="${areaD}"
                        style="${css({ fill: s.color, ...fillVar(s) })}" data-dim="${dim}" />`);
                }
                (s.type === 'area' ? areas : paths).push(html`<path class="lm-chart-line" d="${d}"
                    style="${strokeStyle(s)}" data-dim="${dim}"
                    data-dashed="${s.dashed || false}" />`);
            }
            // series-name label at the line's end (pure-line charts with
            // endlabels; the legend is suppressed for these in layout())
            if (crosshair && m.endlabels) {
                for (let i = n - 1; i >= 0; i--) {
                    const p = s.points[i];
                    if (!p || p.gap) continue;
                    const [ex, ey] = xy(i, p.value);
                    endLabels.push({ x: ex, y: ey, name: s.name, color: lineColor(s), dim });
                    break;
                }
            }
            if (s.markers != null ? s.markers : m.markers) {
                for (let i = 0; i < n; i++) {
                    const p = s.points[i];
                    if (!p || p.gap) continue;
                    const [x, y] = xy(i, p.value);
                    const cat = m.categories[i] != null ? m.categories[i] : '';
                    const tipName = cat ? cat + ' · ' + s.name : s.name;
                    markers.push(html`<span class="lm-chart-marker" data-shape="${s.marker}"
                        style="${markerStyle(s, { left: x.toFixed(2) + '%', top: y.toFixed(2) + '%' })}"
                        data-dim="${dim}"
                        data-hot="${ctx.hoverCol.value === i ? 'true' : false}"
                        onmousemove="${(e: MouseEvent) => {
                            if (!shared) ctx.showTip(e, tipName, [{ name: s.name, value: fmt(p.value), color: s.color, border: s.bordercolor }]);
                        }}"
                        onmouseleave="${() => { if (!shared) ctx.hideTip(); }}"
                        onclick="${() => ctx.fire({ ...p, color: s.color }, sIndex(s), i)}"></span>`);
                }
            }
            if (showLabels(s, m)) {
                const lW = box && box.plotW > 0 ? Math.max(40, box.plotW - gutters.left - gutters.right) : 0;
                for (let i = 0; i < n; i++) {
                    const p = s.points[i];
                    if (!p || p.gap) continue;
                    const [x, y] = xy(i, p.value);
                    const text = fmt(p.value);
                    if (labelScene && lW > 0) {
                        const res = placePointLabel(labelScene, (x / 100) * lW, (y / 100) * plotH, text, markerBoxMap.get(`${sIndex(s)}:${i}`));
                        if (res) markers.push(pointLabel(x, y, text, dim, res.pos === 'below', res.backed));
                    } else markers.push(pointLabel(x, y, text, dim));
                }
            }
        }
        // separate colliding end labels: sort by y and enforce a measured
        // vertical spread within 3..97% so lines ending together stay clear
        endLabels.sort((a, b) => a.y - b.y);
        const endGap = plotH > 0 ? Math.max(7, ((Math.ceil(11 * 1.25) + 2) / plotH) * 100) : 7;
        for (let i = 1; i < endLabels.length; i++) {
            if (endLabels[i].y - endLabels[i - 1].y < endGap) endLabels[i].y = endLabels[i - 1].y + endGap;
        }
        if (endLabels.length && endLabels[endLabels.length - 1].y > 97) {
            endLabels[endLabels.length - 1].y = 97;
            for (let i = endLabels.length - 2; i >= 0; i--) {
                if (endLabels[i].y > endLabels[i + 1].y - endGap) endLabels[i].y = Math.max(3, endLabels[i + 1].y - endGap);
            }
        }
        for (const e of endLabels) {
            markers.push(html`<span class="lm-chart-line-endlabel" data-dim="${e.dim}"
                style="${css({ left: e.x.toFixed(2) + '%', top: Math.min(97, e.y).toFixed(2) + '%', color: e.color })}">${e.name}</span>`);
        }

        return html`<div class="lm-chart-lineoverlay" data-interactive="${shared ? false : 'true'}">
            <svg class="lm-chart-linesvg" viewBox="0 0 100 100" preserveAspectRatio="none">${areas}${paths}</svg>
            ${markers}
        </div>`;
    })();

    // trendlines: fitted on the category index (x = i), one path per series.
    // Horizontal bars swap the axes: the category runs down the rows (the
    // first at the top, or at the bottom with yreverse) and the value along
    // x on the series' value scale (primary, or the top axis for 'right')
    const rowCenter = (i: number): number => (m.yreverse ? 100 - ((i + 0.5) / n) * 100 : ((i + 0.5) / n) * 100);
    const trendOverlay = ((): View | false => {
        const trends = vis.filter((s) => s.trendline).map((s) => {
            const sc = scaleOf(s);
            // reversed x: fit in the data order and mirror the curve (a fit on
            // the reversed index would differ for log/power/moving averages)
            const ix = (i: number): number => (catFlip ? n - 1 - i : i);
            const pts = s.points.map((p, i) => ({ x: ix(i), y: p.value })).filter((_, i) => s.points[i] && !s.points[i].gap);
            const toXY = horizontal
                ? (x: number, y: number): [number, number] => [sc.frac(y) * 100, rowCenter(ix(x))]
                : (x: number, y: number): [number, number] => [colCenter(ix(x)), (1 - sc.frac(y)) * 100];
            return trendPath(s, pts, toXY, ctx.hover.value && ctx.hover.value !== s.name ? 'true' : false);
        }).filter(Boolean);
        return trends.length
            ? html`<div class="lm-chart-lineoverlay">
                <svg class="lm-chart-linesvg" viewBox="0 0 100 100" preserveAspectRatio="none">${trends}</svg>
            </div>`
            : false;
    })();

    // continuous x-axis: smart ticks placed by value, + vertical gridlines + labels
    const xfmtFn = ctx.xformat();
    const xTicks = continuousX
        ? (m.xtype === 'datetime' ? timeTicks(xmin, xmax) : niceExtent(xmin, xmax).ticks.map((v) => ({ v, label: fmt(v) })))
            .filter((tk) => tk.v >= xmin - 1e-6 && tk.v <= xmax + 1e-6)
            .map((tk) => ({ pos: xAt(tk.v), label: typeof xfmtFn === 'function' ? String(xfmtFn(tk.v)) : tk.label }))
        : [];
    let xTimePlotW = box && box.plotW > 0 ? Math.max(40, box.plotW - gutters.left - gutters.right) : 0;
    const xTimeShown = ((): typeof xTicks => {
        if (!continuousX || xTimePlotW <= 0 || xTicks.length < 2) return xTicks;
        const xSp = axisFontSpec(m.fonts, 'xlabels', box!.fontSize, box!.fontFamily);
        const ws = xTicks.map((tk) => measureTextWidth(tk.label, xSp.font, xSp.px));
        if (!rightGap) {
            const last = xTicks[xTicks.length - 1];
            const over = Math.ceil((last.pos / 100) * xTimePlotW + ws[ws.length - 1] / 2 - xTimePlotW + 4);
            if (over > gutters.right) {
                gutters.vars['--lm-chart-pad-r'] = over + 'px';
                xTimePlotW = Math.max(40, box!.plotW - gutters.left - over);
            }
        }
        const fits = (idxs: number[]): boolean => idxs.every((idx, k) => k === 0
            || (xTicks[idxs[k - 1]].pos / 100) * xTimePlotW + ws[idxs[k - 1]] / 2 + 6 <= (xTicks[idx].pos / 100) * xTimePlotW - ws[idx] / 2);
        const lastIdx = xTicks.length - 1;
        for (let d = 1; d <= lastIdx; d++) {
            const count = Math.floor(lastIdx / d) + 1;
            const idxs = Array.from({ length: count }, (_, k) => Math.round((k * lastIdx) / (count - 1)));
            if (fits(idxs)) return idxs.map((i) => xTicks[i]);
        }
        return [xTicks[0], xTicks[lastIdx]];
    })();
    // always rendered: gridlines: false hides it in CSS, where xaxis.grid.show can override
    const xGrid = continuousX
        ? html`<div class="lm-chart-xgrid" data-off="${m.gridlines ? false : 'true'}">${xTicks.map(
            (tk) => html`<div class="lm-chart-vline" style="${css({ left: tk.pos.toFixed(2) + '%' })}"></div>`)}</div>`
        : false;
    const xTimeAxis = continuousX
        ? html`<div class="lm-chart-xtime">${xTimeShown.map(
            (tk) => html`<div class="lm-chart-xtick" style="${css({ left: tk.pos.toFixed(2) + '%' })}"><span>${tk.label}</span></div>`)}</div>`
        : false;

    // The plot box holds ONLY the grid + bars (so they share one coordinate
    // space and bottom:0% lands exactly on the zero line). Category labels
    // live in a separate aligned row below; optional axis titles frame it.
    // reference lines & bands, positioned via the relevant axis scale
    const axScale = (axis?: string): Scale => (axis === 'right' && secondary ? secondary : primary);
    const valuePos = (v: number, sc: Scale): number => {
        const p = horizontal ? sc.frac(v) * 100 : (1 - sc.frac(v)) * 100;
        return Math.round(p * 1000) / 1000;
    };
    // x-axis reference position: continuous value, or a category index
    // (a category index is in the data order, so a reversed x maps it)
    const xPos = (v: number): number => continuousX
        ? Math.round(xAt(v) * 10) / 10
        : colCenter(Math.max(0, Math.min(n - 1, catFlip ? n - 1 - v : v)));
    const bandViews: View[] = (m.plotbands || []).filter((b) => b && b.from != null && b.to != null).map((b) => {
        const isX = b.axis === 'x';
        const sc = axScale(b.axis);
        const a = isX ? xPos(b.from) : valuePos(b.from, sc);
        const c = isX ? xPos(b.to) : valuePos(b.to, sc);
        const start = Math.min(a, c);
        const size = Math.abs(c - a);
        const vert = isX || horizontal; // a vertical strip (width-based)
        const bg = b.color || 'rgba(99,110,130,0.1)';
        const style = vert ? css({ left: start + '%', width: size + '%', background: bg }) : css({ top: start + '%', height: size + '%', background: bg });
        return html`<div class="lm-chart-plotband" data-orient="${vert ? 'h' : false}" style="${style}">${
            b.label ? html`<span class="lm-chart-plotband-label">${b.label}</span>` : false
        }</div>`;
    });
    const lineViews: View[] = (m.plotlines || []).filter((l) => l && l.value != null).map((l) => {
        const isX = l.axis === 'x';
        const p = isX ? xPos(l.value) : valuePos(l.value, axScale(l.axis));
        const stroke = (l.width || 1) + 'px ' + (l.dashed ? 'dashed' : 'solid') + ' ' + (l.color || '#7a828d');
        const vert = isX || horizontal; // a vertical line
        const style = vert ? css({ left: p + '%', borderLeft: stroke }) : css({ top: p + '%', borderTop: stroke });
        return html`<div class="lm-chart-plotline" data-orient="${vert ? 'h' : false}" style="${style}">${
            l.label ? html`<span class="lm-chart-plotline-label" style="${css({ color: l.color || '#7a828d' })}">${l.label}</span>` : false
        }</div>`;
    });
    const refBands = bandViews.length ? html`<div class="lm-chart-refs lm-chart-refbands">${bandViews}</div>` : false;
    const refLines = lineViews.length ? html`<div class="lm-chart-refs lm-chart-reflines">${lineViews}</div>` : false;
    // annotations: text callouts pinned to a data point (x = index/value, y = value)
    const annoViews: View[] = (m.annotations || []).filter((a) => a && a.x != null && a.y != null && a.text != null).map((a) => {
        const col = a.color || '#3f444c';
        return html`<div class="lm-chart-anno" style="${css({ left: xPos(a.x) + '%', top: valuePos(a.y, primary) + '%' })}">
            <span class="lm-chart-anno-dot" style="${css({ background: col })}"></span>
            <span class="lm-chart-anno-text" style="${css({ borderColor: col })}">${a.text}</span>
        </div>`;
    });
    const refAnno = annoViews.length ? html`<div class="lm-chart-refs lm-chart-annos">${annoViews}</div>` : false;

    // ---- keyboard navigation: arrow keys roam columns, Enter activates ----
    // Scoped to discrete columns (not the continuous-x line plot).
    const kbEnabled = !continuousX && n > 0;
    const kbActive = (): number | null => (ctx.kb.value != null && ctx.kb.value < n ? ctx.kb.value : null);
    const kbKey = (e: KeyboardEvent): void => {
        if (!kbEnabled) return;
        const cur = ctx.kb.value;
        let next = cur;
        switch (e.key) {
            case 'ArrowRight': case 'ArrowUp': next = cur == null ? 0 : Math.min(n - 1, cur + 1); break;
            case 'ArrowLeft': case 'ArrowDown': next = cur == null ? n - 1 : Math.max(0, cur - 1); break;
            case 'Home': next = 0; break;
            case 'End': next = n - 1; break;
            case 'Enter': case ' ': {
                const i = kbActive();
                if (i != null) { const s = vis[0]; if (s && s.points[i] && !s.points[i].gap) ctx.fire({ ...s.points[i], color: s.color }, sIndex(s), i); }
                e.preventDefault();
                return;
            }
            case 'Escape': ctx.kb.value = null; return;
            default: return;
        }
        e.preventDefault();
        ctx.kb.value = next;
    };
    // an inline tooltip anchored to the active column (state-driven, survives rebuilds)
    const kbView = ((): View | false => {
        const i = kbActive();
        if (i == null) return false;
        const cat = m.categories[i] != null ? m.categories[i] : '#' + i;
        const rows = vis.filter((s) => s.points[i] && !s.points[i].gap);
        return html`<div class="lm-chart-kbtip" style="${css({ left: colCenter(i) + '%' })}">
            <div class="lm-chart-kbtip-title">${cat}</div>
            ${rows.map((s) => html`<div class="lm-chart-tip-row">
                <span class="lm-chart-tip-swatch" style="${css({ background: s.color })}"></span>
                ${rows.length > 1 ? html`<span class="lm-chart-tip-name">${s.name}</span>` : false}
                <span class="lm-chart-tip-value">${fmt(s.points[i].value)}</span>
            </div>`)}
        </div>`;
    })();
    const kbLabel = ((): string => {
        const i = kbActive();
        if (i == null) return n ? 'Chart, ' + n + ' points. Use arrow keys to explore.' : '';
        const cat = m.categories[i] != null ? m.categories[i] : '#' + i;
        const vals = vis.filter((s) => s.points[i] && !s.points[i].gap).map((s) => s.name + ' ' + fmt(s.points[i].value)).join(', ');
        return cat + ': ' + vals + '. Point ' + (i + 1) + ' of ' + n + '.';
    })();

    // ---- navigator: an overview sparkline with a draggable x-window ----
    // Operates on the FULL series; the window drives the same zoomRange as
    // drag-select. Only for the discrete-column cartesian types.
    const navView = ((): View | false => {
        if (!ctx.navigator() || continuousX || fullN < 2) return false;
        const fvis = mFull.series.filter((s) => !ctx.isHidden(s.name));
        let lo = Infinity; let hi = -Infinity;
        for (const s of fvis) for (const p of s.points) if (p && !p.gap) { lo = Math.min(lo, p.value); hi = Math.max(hi, p.value); }
        if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
        if (hi <= lo) hi = lo + 1;
        const xf = (i: number): number => (i / (fullN - 1)) * 100;
        const yf = (v: number): number => 100 - ((v - lo) / (hi - lo)) * 92 - 4; // 4% padding
        const spark = fvis.map((s) => {
            const pts: string[] = [];
            for (let i = 0; i < fullN; i++) { const p = s.points[i]; if (p && !p.gap) pts.push(xf(i).toFixed(1) + ',' + yf(p.value).toFixed(1)); }
            return html`<polyline class="lm-chart-nav-line" points="${pts.join(' ')}" style="${css({ stroke: s.color })}" />`;
        });
        const a0 = zr ? zr[0] : 0;
        const b0 = zr ? zr[1] : fullN - 1;
        const winL = (a0 / fullN) * 100;
        const winR = ((b0 + 1) / fullN) * 100;
        const fracOf = (e: MouseEvent): number => {
            const strip = (e.currentTarget as Element).closest('.lm-chart-nav-inner');
            if (!strip) return 0;
            const r = strip.getBoundingClientRect();
            return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        };
        const grab = (mode: 'l' | 'r' | 'm') => (e: MouseEvent): void => {
            e.preventDefault(); e.stopPropagation();
            ctx.navDrag.value = { mode, a: a0, b: b0, f0: fracOf(e) };
        };
        const move = (e: MouseEvent): void => {
            const d = ctx.navDrag.value;
            if (!d) return;
            const idx = Math.round(fracOf(e) * fullN);
            let a = d.a; let b = d.b;
            if (d.mode === 'l') { a = Math.max(0, Math.min(idx, d.b)); }
            else if (d.mode === 'r') { b = Math.max(d.a, Math.min(idx - 1, fullN - 1)); }
            else {
                const delta = idx - Math.round(d.f0 * fullN);
                a = d.a + delta; b = d.b + delta;
                if (a < 0) { b -= a; a = 0; }
                if (b > fullN - 1) { a -= b - (fullN - 1); b = fullN - 1; }
                a = Math.max(0, a); b = Math.min(fullN - 1, b);
            }
            if (b < a) return;
            ctx.zoomRange.value = (a === 0 && b === fullN - 1) ? null : [a, b];
        };
        const release = (): void => { if (ctx.navDrag.value) ctx.navDrag.value = null; };
        return html`<div class="lm-chart-nav">
            <div class="lm-chart-nav-inner" data-right="${rightGap ? 'true' : false}"
                onmousemove="${move}" onmouseup="${release}" onmouseleave="${release}">
                <svg class="lm-chart-nav-svg" viewBox="0 0 100 100" preserveAspectRatio="none">${spark}</svg>
                <div class="lm-chart-nav-mask" style="${css({ left: 0, width: winL + '%' })}"></div>
                <div class="lm-chart-nav-mask" style="${css({ left: winR + '%', right: 0 })}"></div>
                <div class="lm-chart-nav-win" style="${css({ left: winL + '%', width: (winR - winL) + '%' })}"
                    onmousedown="${grab('m')}">
                    <span class="lm-chart-nav-handle" data-edge="l" onmousedown="${grab('l')}"></span>
                    <span class="lm-chart-nav-handle" data-edge="r" onmousedown="${grab('r')}"></span>
                </div>
            </div>
        </div>`;
    })();

    // secondary (right) axis tick labels, aligned to the primary gridlines
    // (all series on the right: the one scale is drawn there instead)
    const rightAxis = rightScale && rightGap
        ? html`<div class="lm-chart-grid-right">${rightScale.ticks.map(
            (t, i) => html`<div class="lm-chart-gridline-r">${
                rightTickMask[i] ? html`<span class="lm-chart-tick-r">${fmtTick(t, rightScale)}</span>` : false
            }</div>`,
        )}</div>`
        : false;

    // ---- horizontal orientation: categories on the y-axis, values on x ----
    if (horizontal) {
        const vticks = [...ticks].reverse(); // lo → hi, left to right
        const topScale = hTopScale;
        const showBottom = hShowBottom;
        const bottomRow = hBottomRow;
        const topRow = hTopRow;
        const padR = hPadR;
        const valueRow = (row: { labels: string[]; mask: boolean[] }, top: boolean): View => html`<div class="lm-chart-xvalues"
            data-top="${top ? 'true' : false}">${row.labels.map(
            (lbl, i) => html`<div class="lm-chart-xval">${row.mask[i] ? html`<span>${lbl}</span>` : false}</div>`)}</div>`;
        const ycatLabels = Array.from({ length: n }, (_, i) => (m.categories[i] != null ? String(m.categories[i]) : ''));
        let ycatMask = ycatLabels.map(() => true);
        let ycatThinned = false;
        if (m.ylabels && hYSpec && plotH > 0 && n > 1) {
            const textW = Math.max(20, ycatsW - 8);
            const rowH = plotH / n;
            const heights = ycatLabels.map((s) => (wrappedLineCount(s, textW, hYSpec.font, hYSpec.px, true) - 1) * hYSpec.px * 1.2 + hYSpec.px * 1.1);
            if (!heights.every((h) => h <= rowH + 0.5)) {
                ycatMask = thinTickMask(heights, plotH, 4, -1, 'slot-flush');
                ycatThinned = ycatMask.some((v) => !v);
            }
        }
        const yEdge = (i: number): string | false => (
            !ycatThinned ? false : i === (m.yreverse ? n - 1 : 0) ? 'start' : i === (m.yreverse ? 0 : n - 1) ? 'end' : false
        );
        const hVars: Record<string, string> = { '--lm-ycats-w': ycatsW + 'px' };
        if (padR > 10) hVars['--lm-chart-pad-r'] = padR + 'px';
        return html`<div class="lm-chart-plotblock" data-orient="h" style="${css(hVars)}">
            <div class="lm-chart-area">
                ${m.ytitle ? html`<div class="lm-chart-ytitle"><span>${m.ytitle}</span></div>` : false}
                <div class="lm-chart-plotcol">
                    ${topScale && m.x2title ? html`<div class="lm-chart-xtitle lm-chart-xtitle-h lm-chart-x2title">${m.x2title}</div>` : false}
                    ${topRow ? valueRow(topRow, true) : false}
                    <div class="lm-chart-harea">
                        ${m.ylabels ? html`<div class="lm-chart-ycats" data-reverse="${m.yreverse ? 'true' : false}">${ycatLabels.map((lbl, i) =>
                            html`<div class="lm-chart-ycat" data-edge="${yEdge(i)}">${ycatMask[i] ? lbl : ''}</div>`)}</div>` : false}
                        <div class="lm-chart-plot" data-orient="h">
                            <div class="lm-chart-grid" data-orient="h" data-off="${m.gridlines ? false : 'true'}">${vticks.map(
                                (t) => html`<div class="lm-chart-gridline" data-zero="${Math.abs(t - baseV) < 1e-9 ? 'true' : false}"></div>`,
                            )}</div>
                            ${refBands}
                            <div class="lm-chart-cols" data-orient="h" data-reverse="${m.yreverse ? 'true' : false}">${
                                Array.from({ length: n }, (_, i) => column(i))
                            }${trendOverlay}</div>
                            ${refLines}
                        </div>
                    </div>
                    ${bottomRow ? valueRow(bottomRow, false) : false}
                    ${showBottom && m.xtitle ? html`<div class="lm-chart-xtitle lm-chart-xtitle-h">${m.xtitle}</div>` : false}
                </div>
            </div>
        </div>`;
    }

    return html`<div class="lm-chart-plotblock" style="${Object.keys(gutters.vars).length ? css(gutters.vars) : false}">
        <div class="lm-chart-area">
            ${m.ytitle && !rightOnly ? html`<div class="lm-chart-ytitle"><span>${m.ytitle}</span></div>` : false}
            <div class="lm-chart-plotcol">
                <div class="lm-chart-plot" data-right="${rightGap ? 'true' : false}">
                    <div class="lm-chart-grid" data-off="${m.gridlines ? false : 'true'}">${ticks.map(
                        (t, i) => html`<div class="lm-chart-gridline"
                            data-zero="${Math.abs(t - baseV) < 1e-9 ? 'true' : false}">${
                            leftLabels && leftTickMask[i] ? html`<span class="lm-chart-tick">${fmtTick(t, primary)}</span>` : false
                        }</div>`,
                    )}</div>
                    ${refBands}${xGrid}
                    <div class="lm-chart-cols" data-zoom="${zoomable ? 'true' : false}" data-continuous="${continuousX ? 'true' : false}"
                        tabindex="${kbEnabled ? '0' : false}" role="${kbEnabled ? 'application' : false}"
                        aria-label="${kbEnabled ? kbLabel : false}"
                        onkeydown="${kbKey}"
                        onblur="${() => { if (ctx.kb.value != null) ctx.kb.value = null; }}"
                        onmousedown="${(e: MouseEvent) => { if (zoomable) startDrag(e); }}"
                        onmousemove="${(e: MouseEvent) => { if (ctx.zsel.value) moveDrag(e); }}"
                        onmouseup="${() => { if (zoomable) endDrag(); }}"
                        onmouseleave="${() => { if (ctx.zsel.value) ctx.zsel.value = null; }}">${
                        continuousX ? false : Array.from({ length: n }, (_, i) => column(i))
                    }${lineOverlay}${trendOverlay}${kbView}${
                        ctx.zsel.value ? html`<div class="lm-chart-zoomsel" style="${css({ left: Math.min(ctx.zsel.value.a, ctx.zsel.value.b) * 100 + '%', width: Math.abs(ctx.zsel.value.b - ctx.zsel.value.a) * 100 + '%' })}"></div>` : false
                    }</div>
                    ${refLines}${refAnno}
                    ${zr ? html`<button type="button" class="lm-chart-zoomreset" title="Reset zoom" onclick="${() => { ctx.zoomRange.value = null; }}">⤢</button>` : false}
                    ${rightAxis}
                </div>
                ${!m.xlabels ? false : continuousX ? xTimeAxis : catAxisView}
                ${navView}
            </div>
            ${m.y2title && (hasRight || rightOnly) ? html`<div class="lm-chart-ytitle lm-chart-y2title"><span>${m.y2title}</span></div>` : false}
        </div>
        ${m.xtitle ? html`<div class="lm-chart-xtitle">${m.xtitle}</div>` : false}
    </div>`;
};


/* ----- waterfall (floating bars, running total) ----- */
export const waterfallChart = (m: Model, ctx: RenderCtx): View => {
    const ser = m.series[0];
    const pts = ser ? ser.points : [];
    const n = m.categories.length || pts.length;
    let cum = 0;
    // a total point (series `totals`) is drawn from zero to its own value —
    // the total, as in Excel (null: the running sum so far) — and the
    // running sum continues from it
    const steps = Array.from({ length: n }, (_, i) => {
        const p = pts[i];
        const total = !!ser && ser.totals.includes(i);
        const name = m.categories[i] != null ? m.categories[i] : (p ? p.name : '');
        if (total) {
            if (p && !p.gap) cum = p.value;
            return { base: 0, top: cum, delta: cum, total, name, p };
        }
        const delta = p && !p.gap ? p.value : 0;
        const base = cum;
        cum += delta;
        return { base, top: cum, delta, total, name, p };
    });
    let lo = 0;
    let hi = 0;
    for (const s of steps) { lo = Math.min(lo, s.base, s.top); hi = Math.max(hi, s.base, s.top); }
    const sc = niceScale(lo, hi);
    const range = sc.hi - sc.lo || 1;
    const frac = (v: number): number => (v - sc.lo) / range;
    // the look of a bar: its kind (positive / negative / total — colour,
    // outline, width), a kind's missing fields falling back to the series'
    // own, an unset colour to the up / down / total token; the point's own
    // colour and outline win
    type Step = { delta: number; total: boolean; p?: NormPoint };
    const kindOf = (s: Step): { kind: NormKind; token: string } => !ser
        ? { kind: { name: '', color: '', bordercolor: '', borderwidth: null }, token: 'var(--lm-chart-up)' }
        : s.total ? { kind: ser.total, token: 'var(--lm-chart-total)' }
            : s.delta >= 0 ? { kind: ser.positive, token: 'var(--lm-chart-up)' } : { kind: ser.negative, token: 'var(--lm-chart-down)' };
    const colorOf = (s: Step): string => (s.p && s.p.owncolor) || kindOf(s).kind.color || kindOf(s).token;
    const borderOf = (s: Step): string => (s.p && s.p.bordercolor) || kindOf(s).kind.bordercolor || (ser ? ser.bordercolor : '');
    const widthOf = (s: Step): number => { const w = kindOf(s).kind.borderwidth; return w != null ? w : (ser ? ser.borderwidth : 1); };
    // xaxis.reverse: the running total keeps the data order, only the
    // drawing runs right to left
    const shown = m.xreverse ? [...steps].reverse() : steps;
    const { leftMask: wfMask, gutters: wfGutters } = measureYAxes(m, ctx, m.ylabels, sc.ticks, ctx.fmt);
    const wfCatAxis = m.xlabels ? buildCatAxis(m, ctx, shown.map((s) => s.name || ''), wfGutters, false) : false;
    const wfBox = ctx.metrics.value;
    const wfPlotW = wfBox && wfBox.plotW > 0 ? Math.max(40, wfBox.plotW - wfGutters.left - wfGutters.right) : 0;
    const wfScene: LabelScene | null = m.labels && wfBox && wfPlotW > 0 && wfBox.plotH > 0 && n ? (() => {
        const slotW = wfPlotW / n;
        const barW = Math.max(2, 0.6 * slotW) * 0.8;
        const valSpec = axisFontSpec(m.fonts, null, wfBox.fontSize, wfBox.fontFamily, undefined, 0.7, true);
        const topClr = !!(m.title || m.subtitle) && m.titleposition !== 'bottom' ? 22 : 16;
        return {
            horizontal: false, segs: [], boxes: [], placedLabels: [],
            bars: shown.map((s, i) => ({
                col: i, slot: 0, neg: !s.total && s.delta < 0, color: colorOf(s),
                l: (i + 0.5) * slotW - barW / 2, r: (i + 0.5) * slotW + barW / 2,
                t: (1 - frac(Math.max(s.base, s.top))) * wfBox.plotH, b: (1 - frac(Math.min(s.base, s.top))) * wfBox.plotH,
            })),
            bounds: { l: -(wfGutters.left - 2), r: wfPlotW + wfGutters.right - 2, t: -topClr + 2, b: wfBox.plotH },
            valFont: valSpec.font, valPx: valSpec.px,
        };
    })() : null;
    const cols = shown.map((s, i) => {
        const a = frac(Math.min(s.base, s.top)) * 100;
        const b = frac(Math.max(s.base, s.top)) * 100;
        const color = colorOf(s);
        const bc = borderOf(s);
        const text = s.total ? ctx.fmt(s.top) : (s.delta >= 0 ? '+' : '') + ctx.fmt(s.delta);
        const placed = wfScene ? placeBarLabel(wfScene, wfScene.bars[i], false, text, color) : null;
        return html`<div class="lm-chart-col">
            <div class="lm-chart-stack">
                <div class="lm-chart-barslot"><div class="lm-chart-bar" data-total="${s.total ? 'true' : false}"
                    style="${css({ bottom: a.toFixed(2) + '%', height: (b - a).toFixed(2) + '%', background: color, boxShadow: outline(bc, widthOf(s)) })}"
                    onmousemove="${(e: MouseEvent) => ctx.showTip(e, s.name || '', [{ name: '', value: text, color, border: bc }])}"
                    onmouseleave="${ctx.hideTip}">${
                    m.labels && !(placed && placed.hidden) ? html`<span class="lm-chart-value"
                        data-inside="${placed && placed.inside ? 'true' : false}"
                        data-backed="${placed && placed.backed ? 'true' : false}"
                        data-reloc="${placed && placed.reloc ? 'true' : false}"
                        style="${placed && placed.style && Object.keys(placed.style).length ? css(placed.style) : false}">${text}</span>` : false
                }</div></div>
            </div>
        </div>`;
    });
    const links = steps.slice(0, -1).map((s, i) => html`<div class="lm-chart-wf-link"
        style="${css({
            top: (100 - frac(s.top) * 100).toFixed(2) + '%',
            left: ((((m.xreverse ? n - 2 - i : i) + 0.74) / n) * 100).toFixed(2) + '%',
            width: ((0.52 / n) * 100).toFixed(2) + '%',
        })}"></div>`);
    return html`<div class="lm-chart-plotblock" style="${Object.keys(wfGutters.vars).length ? css(wfGutters.vars) : false}">
        <div class="lm-chart-area">
            ${m.ytitle ? html`<div class="lm-chart-ytitle"><span>${m.ytitle}</span></div>` : false}
            <div class="lm-chart-plotcol">
                <div class="lm-chart-plot">
                    <div class="lm-chart-grid" data-off="${m.gridlines ? false : 'true'}">${sc.ticks.map(
                        (t, i) => html`<div class="lm-chart-gridline" data-zero="${Math.abs(t) < 1e-9 ? 'true' : false}">${
                            m.ylabels && wfMask[i] ? html`<span class="lm-chart-tick">${ctx.fmt(t)}</span>` : false}</div>`,
                    )}</div>
                    <div class="lm-chart-cols">${cols}</div>
                    <div class="lm-chart-refs">${links}</div>
                </div>
                ${wfCatAxis}
            </div>
        </div>
        ${m.xtitle ? html`<div class="lm-chart-xtitle">${m.xtitle}</div>` : false}
    </div>`;
};

/* ----- shared cartesian frame (grid + per-category marks + x-axis) ----- */
const cartesianFrame = (m: Model, ticksDesc: number[], n: number, colMark: (i: number) => View | false, ctx: RenderCtx, overlay?: View | false): View => {
    const { leftMask: fMask, gutters: fGutters } = measureYAxes(m, ctx, m.ylabels, ticksDesc, ctx.fmt);
    const fLabels = Array.from({ length: n }, (_, i) => (m.categories[i] != null ? String(m.categories[i]) : ''));
    const fCatAxis = m.xlabels ? buildCatAxis(m, ctx, fLabels, fGutters, false) : false;
    return html`<div class="lm-chart-plotblock" style="${Object.keys(fGutters.vars).length ? css(fGutters.vars) : false}">
        <div class="lm-chart-area">
            ${m.ytitle ? html`<div class="lm-chart-ytitle"><span>${m.ytitle}</span></div>` : false}
            <div class="lm-chart-plotcol">
                <div class="lm-chart-plot">
                    <div class="lm-chart-grid" data-off="${m.gridlines ? false : 'true'}">${ticksDesc.map(
                        (t, i) => html`<div class="lm-chart-gridline" data-zero="${Math.abs(t) < 1e-9 ? 'true' : false}">${
                            m.ylabels && fMask[i] ? html`<span class="lm-chart-tick">${ctx.fmt(t)}</span>` : false}</div>`,
                    )}</div>
                    <div class="lm-chart-cols">${Array.from({ length: n }, (_, i) =>
                        html`<div class="lm-chart-col">${colMark(i)}</div>`)}${overlay || false}</div>
                </div>
                ${fCatAxis}
            </div>
        </div>
        ${m.xtitle ? html`<div class="lm-chart-xtitle">${m.xtitle}</div>` : false}
    </div>`;
};

/** Shared `tryPlaceBox` label placer for discrete column charts (OHLC, boxplot, range, lollipop). */
const colLabelPlacer = (m: Model, ctx: RenderCtx, n: number, em = 0.65) => {
    const box = ctx.metrics.value;
    const w = box && box.plotW > 0 ? Math.max(40, box.plotW - (m.ylabels ? 54 : 20)) : 0;
    const h = box && box.plotH > 0 ? box.plotH : 0;
    const sp = axisFontSpec(m.fonts, null, box ? box.fontSize : 16, box ? box.fontFamily : DEFAULT_CHART_FONT, undefined, em, true);
    const lh = Math.ceil(sp.px * 1.25);
    const placed: ObsBox[] = [];
    const bounds: ObsBox | null = w > 0 && h > 0 ? { l: -2, t: -lh - 6, r: w + 2, b: h + lh + 6 } : null;
    return (i: number, yPct: number, text: string, pos: 'hi' | 'md' | 'lo'): boolean => {
        if (!bounds || n <= 0) return true;
        const cx = ((i + 0.5) / n) * w;
        const cy = (yPct / 100) * h;
        const lw = measureTextWidth(text, sp.font, sp.px);
        const t = pos === 'hi' ? cy - lh - 3 : pos === 'lo' ? cy + 3 : cy - lh / 2;
        return tryPlaceBox(placed, { l: cx - lw / 2, t, r: cx + lw / 2, b: t + lh }, bounds, 1.5);
    };
};

/* ----- candlestick / OHLC ----- */
export const ohlcChart = (m: Model, ctx: RenderCtx): View => {
    const pts = m.series[0] ? m.series[0].points : [];
    const n = m.categories.length || pts.length;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) { if (p.gap || p.extra.length < 4) continue; lo = Math.min(lo, p.extra[2]); hi = Math.max(hi, p.extra[1]); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    const sc = niceExtent(lo, hi);
    const range = sc.hi - sc.lo || 1;
    const yf = (v: number): number => (1 - (v - sc.lo) / range) * 100;
    // the look of a candle by its kind — positive (close > open) or
    // negative (close <= open, a doji included, as in Excel) — as in the waterfall: body = kind.color (an unset one the
    // up / down token), outline = kind.border.color (unset: the body),
    // outline width = kind.border.width (default 1); the wick takes the
    // series' bordercolor, unset the outline. An ohlc has no fill: its
    // lines are the outline colour.
    const ser = m.series[0];
    const look = (up: boolean): { body: string; edge: string; width: number; wick: string } => {
        const kind = ser ? (up ? ser.positive : ser.negative) : null;
        const body = (kind && kind.color) || (up ? 'var(--lm-chart-up)' : 'var(--lm-chart-down)');
        const edge = (kind && kind.bordercolor) || body;
        return { body, edge, width: kind && kind.borderwidth != null ? kind.borderwidth : 1, wick: (ser && ser.bordercolor) || edge };
    };
    const putVal = colLabelPlacer(m, ctx, n);
    const colMark = (i: number): View | false => {
        const p = pts[i];
        if (!p || p.gap || p.extra.length < 4) return false;
        const [o, h, l, c] = p.extra;
        const { body, edge, width, wick } = look(c > o);
        const color = body;
        const bt = yf(Math.max(o, c));
        const bb = yf(Math.min(o, c));
        const tip = (e: MouseEvent): void => ctx.showTip(e, m.categories[i] != null ? String(m.categories[i]) : '',
            [{ name: 'O', value: ctx.fmt(o), color, border: edge }, { name: 'H', value: ctx.fmt(h), color, border: edge }, { name: 'L', value: ctx.fmt(l), color, border: edge }, { name: 'C', value: ctx.fmt(c), color, border: edge }]);
        const hTxt = ctx.fmt(h);
        const lTxt = ctx.fmt(l);
        return html`<div class="lm-chart-ohlc" onmousemove="${tip}" ontouchstart="${tip}" onmouseleave="${ctx.hideTip}">
            <div class="lm-chart-ohlc-wick" style="${css({ top: yf(h) + '%', height: (yf(l) - yf(h)) + '%', background: wick })}"></div>
            <div class="lm-chart-ohlc-body" style="${css({ top: bt + '%', height: Math.max(0.6, bb - bt) + '%', background: m.type === 'ohlc' ? 'none' : body, borderColor: edge, borderWidth: width })}"></div>
            ${m.labels && putVal(i, yf(h), hTxt, 'hi') ? html`<span class="lm-chart-ohlc-val" data-pos="hi" style="${css({ top: yf(h) + '%' })}">${hTxt}</span>` : false}
            ${m.labels && putVal(i, yf(l), lTxt, 'lo') ? html`<span class="lm-chart-ohlc-val" data-pos="lo" style="${css({ top: yf(l) + '%' })}">${lTxt}</span>` : false}
        </div>`;
    };
    return cartesianFrame(m, [...sc.ticks].reverse(), n, colMark, ctx);
};

/* ----- boxplot ----- */
export const boxplotChart = (m: Model, ctx: RenderCtx): View => {
    const pts = m.series[0] ? m.series[0].points : [];
    const n = m.categories.length || pts.length;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) { if (p.gap || p.extra.length < 5) continue; lo = Math.min(lo, p.extra[0]); hi = Math.max(hi, p.extra[4]); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    const sc = niceExtent(lo, hi);
    const range = sc.hi - sc.lo || 1;
    const yf = (v: number): number => (1 - (v - sc.lo) / range) * 100;
    const color = (m.series[0] && m.series[0].color) || PALETTES.lemonade[0];
    // lerpColor needs hex; non-hex custom colours fall back to the default
    const fillBase = /^#/.test(color) ? color : PALETTES.lemonade[0];
    const putVal = colLabelPlacer(m, ctx, n);
    const colMark = (i: number): View | false => {
        const p = pts[i];
        if (!p || p.gap || p.extra.length < 5) return false;
        const [mn, q1, md, q3, mx] = p.extra;
        const tip = (e: MouseEvent): void => ctx.showTip(e, m.categories[i] != null ? String(m.categories[i]) : '',
            [{ name: 'max', value: ctx.fmt(mx), color }, { name: 'Q3', value: ctx.fmt(q3), color }, { name: 'median', value: ctx.fmt(md), color }, { name: 'Q1', value: ctx.fmt(q1), color }, { name: 'min', value: ctx.fmt(mn), color }]);
        const mxTxt = ctx.fmt(mx);
        const mdTxt = ctx.fmt(md);
        const mnTxt = ctx.fmt(mn);
        return html`<div class="lm-chart-box" onmousemove="${tip}" ontouchstart="${tip}" onmouseleave="${ctx.hideTip}">
            <div class="lm-chart-box-whisker" style="${css({ top: yf(mx) + '%', height: (yf(mn) - yf(mx)) + '%' })}"></div>
            <div class="lm-chart-box-cap" style="${css({ top: yf(mx) + '%' })}"></div>
            <div class="lm-chart-box-cap" style="${css({ top: yf(mn) + '%' })}"></div>
            <div class="lm-chart-box-rect" style="${css({ top: yf(q3) + '%', height: (yf(q1) - yf(q3)) + '%', borderColor: color, background: lerpColor('#ffffff', fillBase, 0.12) })}"></div>
            <div class="lm-chart-box-median" style="${css({ top: yf(md) + '%', background: color })}"></div>
            ${m.labels && putVal(i, yf(mx), mxTxt, 'hi') ? html`<span class="lm-chart-box-val" data-pos="hi" style="${css({ top: yf(mx) + '%' })}">${mxTxt}</span>` : false}
            ${m.labels && putVal(i, yf(md), mdTxt, 'md') ? html`<span class="lm-chart-box-val" data-pos="md" style="${css({ top: yf(md) + '%' })}">${mdTxt}</span>` : false}
            ${m.labels && putVal(i, yf(mn), mnTxt, 'lo') ? html`<span class="lm-chart-box-val" data-pos="lo" style="${css({ top: yf(mn) + '%' })}">${mnTxt}</span>` : false}
        </div>`;
    };
    return cartesianFrame(m, [...sc.ticks].reverse(), n, colMark, ctx);
};

/* ----- range (column-range floating bars; area-range SVG band;
         dumbbell = two dots joined by a thin connector) ----- */
export const rangeChart = (m: Model, ctx: RenderCtx): View => {
    const area = m.type === 'arearange';
    const dumbbell = m.type === 'dumbbell';
    const pts = m.series[0] ? m.series[0].points : [];
    const n = m.categories.length || pts.length;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) { if (p.gap || p.extra.length < 2) continue; lo = Math.min(lo, p.extra[0]); hi = Math.max(hi, p.extra[1]); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    const sc = niceExtent(lo, hi);
    const range = sc.hi - sc.lo || 1;
    const yf = (v: number): number => (1 - (v - sc.lo) / range) * 100;
    const color = (m.series[0] && m.series[0].color) || PALETTES.lemonade[0];

    // each category gets a full-height mark: a floating bar (column-range) or
    // a transparent hit strip (area-range), both carrying tooltip + value labels
    const putVal = colLabelPlacer(m, ctx, n);
    const colMark = (i: number): View | false => {
        const p = pts[i];
        if (!p || p.gap || p.extra.length < 2) return false;
        const low = p.extra[0];
        const high = p.extra[1];
        const yHi = yf(high);
        const yLo = yf(low);
        const cat = m.categories[i] != null ? String(m.categories[i]) : '';
        const tip = (e: MouseEvent): void => ctx.showTip(e, cat, [{ name: '', value: ctx.fmt(low) + ' – ' + ctx.fmt(high), color }]);
        const hiTxt = ctx.fmt(high);
        const loTxt = ctx.fmt(low);
        const mark = dumbbell
            ? html`<div class="lm-chart-dumbbell-link" style="${css({ top: yHi + '%', height: Math.max(0, yLo - yHi) + '%' })}"></div>
                <span class="lm-chart-dumbbell-dot" data-end="lo" style="${css({ top: yLo + '%' })}"></span>
                <span class="lm-chart-dumbbell-dot" data-end="hi" style="${css({ top: yHi + '%', background: color })}"></span>`
            : area ? false : html`<div class="lm-chart-range-bar" style="${css({ top: yHi + '%', bottom: (100 - yLo) + '%', background: color })}"></div>`;
        return html`<div class="lm-chart-range-mark" onmousemove="${tip}" ontouchstart="${tip}" onmouseleave="${ctx.hideTip}">
            ${mark}
            ${m.labels && putVal(i, yHi, hiTxt, 'hi') ? html`<span class="lm-chart-range-val" data-pos="hi" style="${css({ top: yHi + '%' })}">${hiTxt}</span>` : false}
            ${m.labels && putVal(i, yLo, loTxt, 'lo') ? html`<span class="lm-chart-range-val" data-pos="lo" style="${css({ top: yLo + '%' })}">${loTxt}</span>` : false}
        </div>`;
    };

    let overlay: View | false = false;
    if (area) {
        const cc = (i: number): number => ((i + 0.5) / n) * 100;
        const hiPts: string[] = [];
        const loPts: string[] = [];
        for (let i = 0; i < n; i++) {
            const p = pts[i];
            if (!p || p.gap || p.extra.length < 2) continue;
            hiPts.push(cc(i).toFixed(2) + ',' + yf(p.extra[1]).toFixed(2));
            loPts.push(cc(i).toFixed(2) + ',' + yf(p.extra[0]).toFixed(2));
        }
        const d = 'M ' + hiPts.join(' L ') + ' L ' + [...loPts].reverse().join(' L ') + ' Z';
        overlay = html`<div class="lm-chart-lineoverlay">
            <svg class="lm-chart-linesvg" viewBox="0 0 100 100" preserveAspectRatio="none">
                <path class="lm-chart-areafill" d="${d}" style="${css({ fill: color, ...(m.series[0] ? fillVar(m.series[0]) : {}) })}" />
                <polyline class="lm-chart-line" points="${hiPts.join(' ')}" style="${css({ stroke: color })}" />
                <polyline class="lm-chart-line" points="${loPts.join(' ')}" style="${css({ stroke: color })}" />
            </svg></div>`;
    }
    return cartesianFrame(m, [...sc.ticks].reverse(), n, colMark, ctx, overlay);
};

/* ----- lollipop (thin stem from the baseline + a dot at the value) ----- */
export const lollipopChart = (m: Model, ctx: RenderCtx): View => {
    const vis = m.series.filter((s) => !ctx.isHidden(s.name));
    const n = m.categories.length || (m.series[0] ? m.series[0].points.length : 0);
    let dmin = 0;
    let dmax = 0;
    for (const s of vis) for (const p of s.points) { if (p.gap) continue; dmin = Math.min(dmin, p.value); dmax = Math.max(dmax, p.value); }
    const sc = niceScale(dmin, dmax);
    const range = sc.hi - sc.lo || 1;
    const frac = (v: number): number => (Math.max(sc.lo, Math.min(sc.hi, v)) - sc.lo) / range;
    const basePct = frac(0) * 100;
    const putVal = colLabelPlacer(m, ctx, n, 0.7);
    const colMark = (i: number): View => {
        const cat = m.categories[i] != null ? String(m.categories[i]) : '';
        return html`<div class="lm-chart-loll">${vis.map((s) => {
            const p = s.points[i];
            if (!p || p.gap) return html`<div class="lm-chart-loll-slot"></div>`;
            const v = frac(p.value) * 100;
            const dim = ctx.hover.value && ctx.hover.value !== s.name ? 'true' : false;
            const tipName = cat ? cat + ' · ' + s.name : s.name;
            const tip = (e: MouseEvent): void => ctx.showTip(e, tipName, [{ name: '', value: ctx.fmt(p.value), color: s.color }]);
            const txt = ctx.fmt(p.value);
            return html`<div class="lm-chart-loll-slot">
                <div class="lm-chart-loll-stem" data-dim="${dim}"
                    style="${css({ bottom: Math.min(v, basePct) + '%', height: Math.abs(v - basePct) + '%', background: s.color })}"></div>
                <span class="lm-chart-loll-dot" data-dim="${dim}"
                    style="${css({ bottom: v + '%', background: s.color })}"
                    onmousemove="${tip}" ontouchstart="${tip}" onmouseleave="${ctx.hideTip}"
                    onclick="${() => ctx.fire({ ...p, color: s.color }, m.series.indexOf(s), i)}">${
                    m.labels && vis.length === 1 && putVal(i, 100 - v, txt, 'hi') ? html`<span class="lm-chart-loll-val">${txt}</span>` : false
                }</span>
            </div>`;
        })}</div>`;
    };
    return cartesianFrame(m, sc.ticks, n, colMark, ctx);
};

