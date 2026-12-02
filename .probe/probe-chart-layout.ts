/**
 * Real-browser mechanical layout probe for <Chart /> text measurement and
 * collision avoidance (issues #2, #3, #4, #5, #6, #8) at 390 px and 640 px.
 *
 * Checks per repro at both widths:
 *   1. No two visible text bounding boxes intersect.
 *   2. No visible text bounding box crosses the chart's outer edges.
 *   3. Issue-specific geometry (horizontal tick-to-gridline alignment for #3,
 *      non-truncated category labels for #6, bar value labels clear of the
 *      SVG line path and markers for #4).
 */
import { html, mount, type Component } from 'lemonadejs';
import Chart, { type ChartSeries } from '@lemonadejs/charts';

const WIDTHS = [390, 640] as const;

interface CaseDef {
    id: string;
    label: string;
    render: (w: number) => unknown;
    extra?: (root: HTMLElement) => { ok: boolean; detail: Record<string, unknown> };
}

const CASES: CaseDef[] = [
    {
        id: 'issue-2',
        label: '#2 vertical value-axis gutter + ytitle',
        render: () => html`<${Chart} type="bar" animate="${false}" height="${240}"
            categories="${['Q1', 'Q2', 'Q3', 'Q4']}"
            series="${[{ name: 'Revenue', data: [41000.5, 64000.25, 52000.75, 48500.0] }]}"
            valueprefix="USD " compact="${false}" thousands="${true}" decimals="${1}"
            yaxis="${{ title: 'Revenue' }}" />`,
    },
    {
        id: 'issue-3',
        label: '#3 horizontal bars with long category names',
        render: () => html`<${Chart} type="bar" horizontal animate="${false}" height="${240}"
            categories="${[
                'A fairly long category name number one',
                'Second moderately long label here',
                'Third extended category entry',
                'Short item',
            ]}"
            series="${[{ name: 'Score', data: [480, 360, 240, 110] }]}" />`,
        extra: (root) => {
            const grids = [...root.querySelectorAll('.lm-chart-grid[data-orient="h"] .lm-chart-gridline')];
            const vals = [...root.querySelectorAll('.lm-chart-xvalues:not([data-top="true"]) .lm-chart-xval')];
            if (!grids.length || grids.length !== vals.length) {
                return { ok: false, detail: { grids: grids.length, vals: vals.length } };
            }
            let maxDelta = 0;
            for (let i = 0; i < vals.length; i++) {
                const span = vals[i].querySelector('span');
                if (!span || !span.textContent?.trim()) continue;
                const gx = grids[i].getBoundingClientRect().left;
                const sr = span.getBoundingClientRect();
                const sx = sr.left + sr.width / 2;
                maxDelta = Math.max(maxDelta, Math.abs(gx - sx));
            }
            return { ok: maxDelta <= 2.5, detail: { maxTickGridDelta: Number(maxDelta.toFixed(1)) } };
        },
    },
    {
        id: 'issue-5',
        label: '#5 short chart tick thinning (120px)',
        render: () => html`<${Chart} type="line" animate="${false}" height="${120}" legend="${false}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']}"
            series="${[{ name: 'Metric', data: [42000, 51000, 47000, 63000, 58000, 68000] }]}" />`,
        extra: (root) => {
            const shown = [...root.querySelectorAll('.lm-chart-tick')].filter((el) => el.textContent?.trim());
            return { ok: shown.length >= 2, detail: { visibleTicks: shown.length } };
        },
    },
    {
        id: 'issue-6',
        label: '#6 category labels readable and distinct',
        render: () => html`<${Chart} type="bar" animate="${false}" height="${240}"
            categories="${['2 Mar 2030', '3 Mar 2030', '4 Mar 2030', '5 Mar 2030', '6 Mar 2030', '7 Mar 2030', '8 Mar 2030']}"
            series="${[{ name: 'Visits', data: [120, 145, 132, 168, 154, 190, 175] }]}" />`,
        extra: (root) => {
            const cats = [...root.querySelectorAll('.lm-chart-cat')];
            const clipped: string[] = [];
            let shown = 0;
            for (const c of cats) {
                const lbl = c.querySelector('.lm-chart-cat-label') as HTMLElement | null;
                const txt = lbl?.textContent?.trim() || '';
                if (!txt) continue;
                shown++;
                const cs = getComputedStyle(c);
                if (cs.overflowX === 'hidden' && c.scrollWidth > c.clientWidth + 1) {
                    clipped.push(txt);
                }
            }
            return { ok: shown >= 2 && clipped.length === 0, detail: { shown, clipped } };
        },
    },
    {
        id: 'issue-6-words',
        label: '#6 single-word long category labels',
        render: () => html`<${Chart} type="bar" animate="${false}" height="${240}"
            categories="${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']}"
            series="${[{ name: 'Orders', data: [31, 45, 52, 48, 61, 70, 55] }]}" />`,
        extra: (root) => {
            const cats = [...root.querySelectorAll('.lm-chart-cat')];
            const clipped: string[] = [];
            let shown = 0;
            for (const c of cats) {
                const lbl = c.querySelector('.lm-chart-cat-label') as HTMLElement | null;
                const txt = lbl?.textContent?.trim() || '';
                if (!txt) continue;
                shown++;
                const cs = getComputedStyle(c);
                if (cs.overflowX === 'hidden' && c.scrollWidth > c.clientWidth + 1) {
                    clipped.push(txt);
                }
            }
            return { ok: shown >= 2 && clipped.length === 0, detail: { shown, clipped } };
        },
    },
    {
        id: 'issue-8',
        label: '#8 horizontal bar value label room',
        render: () => html`<${Chart} type="bar" horizontal animate="${false}" height="${220}"
            categories="${['Alpha', 'Beta', 'Gamma', 'Delta']}"
            series="${[{ name: 'Total', data: [904.37, 887.15, 861.90, 12.40] }]}"
            valueprefix="$" compact="${false}" decimals="${2}" labels="${true}" />`,
    },
    {
        id: 'issue-4',
        label: '#4 bar value labels clear of crossing line',
        render: () => html`<${Chart} type="bar" animate="${false}" height="${260}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']}"
            series="${[
                { name: 'Actual', type: 'bar', labels: true, data: [82, 95, 78, 102, 88, 91, 74] },
                { name: 'Target', type: 'line', dashed: true, labels: false, data: [88, 92, 84, 96, 90, 94, 80] },
            ] as ChartSeries[]}" />`,
        extra: (root) => {
            const labels = [...root.querySelectorAll('.lm-chart-bar .lm-chart-value')] as HTMLElement[];
            const paths = [...root.querySelectorAll('path.lm-chart-line')] as SVGPathElement[];
            const markers = [...root.querySelectorAll('.lm-chart-marker')] as HTMLElement[];
            const hits: Array<{ label: string; kind: string }> = [];
            for (const lbl of labels) {
                const r = lbl.getBoundingClientRect();
                if (!r.width || !r.height) continue;
                // Sample rendered SVG line path in screen coordinates via getScreenCTM
                for (const p of paths) {
                    const total = p.getTotalLength();
                    const ctm = p.getScreenCTM();
                    if (!ctm || !total) continue;
                    const steps = Math.max(80, Math.ceil(total * 3));
                    let hit = false;
                    for (let k = 0; k <= steps; k++) {
                        const pt = p.getPointAtLength((total * k) / steps);
                        const sx = pt.x * ctm.a + pt.y * ctm.c + ctm.e;
                        const sy = pt.x * ctm.b + pt.y * ctm.d + ctm.f;
                        if (sx >= r.left - 1 && sx <= r.right + 1 && sy >= r.top - 1 && sy <= r.bottom + 1) {
                            hit = true;
                            break;
                        }
                    }
                    if (hit) hits.push({ label: lbl.textContent?.trim() || '', kind: 'line' });
                }
                for (const mk of markers) {
                    const mr = mk.getBoundingClientRect();
                    const ox = Math.min(r.right, mr.right) - Math.max(r.left, mr.left);
                    const oy = Math.min(r.bottom, mr.bottom) - Math.max(r.top, mr.top);
                    if (ox > 0.5 && oy > 0.5) {
                        hits.push({ label: lbl.textContent?.trim() || '', kind: 'marker' });
                    }
                }
            }
            return { ok: labels.length > 0 && hits.length === 0, detail: { labels: labels.length, hits } };
        },
    },
    {
        id: 'stackedbar-combo',
        label: 'stackedbar + two bar series + right-axis line (#1 + text layout)',
        render: () => html`<${Chart} type="stackedbar" animate="${false}" height="${260}"
            categories="${['Q1', 'Q2', 'Q3', 'Q4', 'Q5']}"
            yaxis="${{ title: 'Units' }}" y2axis="${{ title: 'Margin %' }}"
            series="${[
                { name: 'Hardware', type: 'bar', data: [420, 510, 480, 620, 550] },
                { name: 'Software', type: 'bar', data: [280, 340, 390, 410, 460] },
                { name: 'Margin', type: 'line', axis: 'right', labels: false, data: [24, 31, 28, 36, 33] },
            ] as ChartSeries[]}" />`,
    },
];

interface TextBox {
    text: string;
    cls: string;
    rect: DOMRect;
    poly: Array<[number, number]>;
}

/** Collect visible text nodes inside a chart, ignoring screen-reader-only tables. */
const collectTextBoxes = (chart: HTMLElement): TextBox[] => {
    const out: TextBox[] = [];
    const walker = document.createTreeWalker(chart, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
        const text = (node.textContent || '').trim();
        if (!text) continue;
        const el = node.parentElement;
        if (!el || el.closest('.lm-chart-a11y')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.width < 0.5 || rect.height < 0.5) continue;
        // For rotated text (e.g. angled category labels), build the true
        // oriented quad from the element's local box + computed 2D matrix so
        // adjacent parallel rotated labels don't false-positive on AABB corners.
        let poly: Array<[number, number]> = [
            [rect.left, rect.top], [rect.right, rect.top],
            [rect.right, rect.bottom], [rect.left, rect.bottom],
        ];
        if (cs.transform && cs.transform !== 'none') {
            const m = new DOMMatrix(cs.transform);
            if (Math.abs(m.b) > 0.01 || Math.abs(m.c) > 0.01) {
                const er = el.getBoundingClientRect();
                const w = el.offsetWidth;
                const h = el.offsetHeight;
                if (w > 0 && h > 0) {
                    const cx = er.left + er.width / 2;
                    const cy = er.top + er.height / 2;
                    const ang = Math.atan2(m.b, m.a);
                    const ca = Math.cos(ang);
                    const sa = Math.sin(ang);
                    const hw = w / 2;
                    const hh = h / 2;
                    const corners: Array<[number, number]> = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
                    poly = corners.map(([x, y]) => [cx + x * ca - y * sa, cy + x * sa + y * ca]);
                }
            }
        }
        out.push({ text, cls: el.className || el.tagName, rect, poly });
    }
    return out;
};

/** Separating Axis Theorem check for two convex 2D polygons (shrink by `eps`). */
const polysOverlap = (a: Array<[number, number]>, b: Array<[number, number]>, eps = 1.5): boolean => {
    const test = (p: Array<[number, number]>, q: Array<[number, number]>): boolean => {
        for (let i = 0; i < p.length; i++) {
            const [x1, y1] = p[i];
            const [x2, y2] = p[(i + 1) % p.length];
            const nx = -(y2 - y1);
            const ny = x2 - x1;
            const len = Math.hypot(nx, ny);
            if (!len) continue;
            const ux = nx / len;
            const uy = ny / len;
            let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
            for (const [x, y] of p) { const d = x * ux + y * uy; if (d < aMin) aMin = d; if (d > aMax) aMax = d; }
            for (const [x, y] of q) { const d = x * ux + y * uy; if (d < bMin) bMin = d; if (d > bMax) bMax = d; }
            if (Math.min(aMax, bMax) - Math.max(aMin, bMin) <= eps) return false;
        }
        return true;
    };
    return test(a, b) && test(b, a);
};

const frame = (): Promise<number> =>
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(0)))));

const App: Component = () => html`<div>${CASES.map((c) => WIDTHS.map((w) => html`<div class="case" data-case="${c.id}-${w}">
    <h3>${c.label} (${w}px)</h3>
    <div id="${c.id}-${w}" class="frame" style="width:${w}px">${c.render(w)}</div>
</div>`))}</div>`;

const out: string[] = [];
const log = (name: string, ok: boolean, detail: object): void => {
    out.push((ok ? 'PASS' : 'FAIL') + ' ' + name + ' ' + JSON.stringify(detail));
};

const run = async (): Promise<void> => {
    mount(App, document.getElementById('app') as Element);
    await frame();

    for (const c of CASES) {
        for (const w of WIDTHS) {
            const host = document.getElementById(`${c.id}-${w}`)!;
            const chart = host.querySelector('.lm-chart') as HTMLElement;
            const cr = chart.getBoundingClientRect();
            const boxes = collectTextBoxes(chart);

            const overlaps: Array<[string, string]> = [];
            for (let i = 0; i < boxes.length; i++) {
                for (let j = i + 1; j < boxes.length; j++) {
                    const a = boxes[i];
                    const b = boxes[j];
                    const ox = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
                    const oy = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
                    if (ox > 1.5 && oy > 1.5 && polysOverlap(a.poly, b.poly, 1.5)) {
                        overlaps.push([a.text, b.text]);
                    }
                }
            }

            const outOfBounds: Array<{ text: string; edges: string[] }> = [];
            const tol = 1.5;
            for (const b of boxes) {
                const edges: string[] = [];
                if (b.rect.left < cr.left - tol) edges.push('left:' + Math.round(b.rect.left - cr.left));
                if (b.rect.right > cr.right + tol) edges.push('right:' + Math.round(b.rect.right - cr.right));
                if (b.rect.top < cr.top - tol) edges.push('top:' + Math.round(b.rect.top - cr.top));
                if (b.rect.bottom > cr.bottom + tol) edges.push('bottom:' + Math.round(b.rect.bottom - cr.bottom));
                if (edges.length) outOfBounds.push({ text: b.text, edges });
            }

            const extra = c.extra ? c.extra(chart) : { ok: true, detail: {} };
            const ok = overlaps.length === 0 && outOfBounds.length === 0 && extra.ok;
            log(`${c.id}@${w}`, ok, {
                texts: boxes.length,
                overlaps,
                outOfBounds,
                ...extra.detail,
            });
        }
    }

    const pre = document.createElement('pre');
    pre.id = 'lm-probe';
    pre.textContent = '\nLM-PROBE-BEGIN\n' + out.join('\n') + '\nLM-PROBE-END\n';
    document.body.appendChild(pre);
};

run().catch((e) => {
    const pre = document.createElement('pre');
    pre.id = 'lm-probe';
    pre.textContent = '\nLM-PROBE-BEGIN\nERROR ' + (e && (e as Error).message) + '\n' + out.join('\n') + '\nLM-PROBE-END\n';
    document.body.appendChild(pre);
});
