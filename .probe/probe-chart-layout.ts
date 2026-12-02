/**
 * Real-browser mechanical layout probe for <Chart /> text measurement and
 * collision avoidance (issues #2, #3, #4, #5, #6, #8, #11) at 390 px and 640 px.
 *
 * Checks per repro at both widths:
 *   1. No two visible text bounding boxes intersect.
 *   2. No visible text bounding box crosses the chart's outer edges.
 *   3. No text box crosses the x-axis line (or sits above it for category labels)
 *      or any bar it does not belong to.
 *   4. Every bar value label has readable WCAG AA contrast (>= 3.0 for bold
 *      graphical labels) against what it actually sits on (failing if an
 *      inside label spills past its bar edges).
 *   5. Line markers sit on their category centres within 1 px.
 *   6. Issue-specific geometry (horizontal tick-to-gridline alignment for #3,
 *      non-truncated category labels for #6, end/zero tick preservation for #5,
 *      bar value labels clear of crossing line paths/markers for #4).
 */
import { html, mount, type Component } from 'lemonadejs';
import Chart, { type ChartSeries } from '@lemonadejs/charts';

const WIDTHS = [390, 640] as const;

interface CaseDef {
    id: string;
    label: string;
    expectedLabels?: number;
    render: (w: number) => unknown;
    extra?: (root: HTMLElement) => { ok: boolean; detail: Record<string, unknown> };
}

/** Check combo bar value labels against SVG line paths, markers, and bar attachment (#4, #14).
 *  Surface-backed labels (data-backed="true") may have a line path underneath,
 *  never a marker, and must stay attached to their own bar. */
const checkComboLineHits = (root: HTMLElement, minLabels = 1): { ok: boolean; detail: Record<string, unknown> } => {
    const labels = [...root.querySelectorAll('.lm-chart-bar .lm-chart-value')] as HTMLElement[];
    const allValLabels = [...root.querySelectorAll('.lm-chart-bar .lm-chart-value, .lm-chart-point-label')] as HTMLElement[];
    const paths = [...root.querySelectorAll('path.lm-chart-line')] as SVGPathElement[];
    const markers = [...root.querySelectorAll('.lm-chart-marker')] as HTMLElement[];
    const hits: Array<{ label: string; kind: string }> = [];
    const detached: Array<{ label: string; gap: number }> = [];
    const pathHitsBox = (l: number, t: number, r: number, b: number): boolean => {
        for (const p of paths) {
            const total = p.getTotalLength();
            const ctm = p.getScreenCTM();
            if (!ctm || !total) continue;
            const steps = Math.max(80, Math.ceil(total * 3));
            for (let k = 0; k <= steps; k++) {
                const pt = p.getPointAtLength((total * k) / steps);
                const sx = pt.x * ctm.a + pt.y * ctm.c + ctm.e;
                const sy = pt.x * ctm.b + pt.y * ctm.d + ctm.f;
                if (sx >= l - 1 && sx <= r + 1 && sy >= t - 1 && sy <= b + 1) return true;
            }
        }
        return false;
    };
    for (const lbl of labels) {
        const backed = lbl.getAttribute('data-backed') === 'true';
        let r = lbl.getBoundingClientRect();
        if (!backed && lbl.firstChild) {
            const range = document.createRange();
            range.selectNodeContents(lbl);
            r = range.getBoundingClientRect();
        }
        if (!r.width || !r.height) continue;
        // Attachment check (#14): attached when inside the bar, touching its outside edge
        // (<= 6.5 px), or lifted past only a crossing line/marker (never past another label).
        const ownBar = lbl.closest('.lm-chart-bar') as HTMLElement | null;
        if (ownBar) {
            const br = ownBar.getBoundingClientRect();
            const isInside = r.top >= br.top - 1.5 && r.bottom <= br.bottom + 1.5;
            const neg = ownBar.getAttribute('data-neg') === 'true';
            const edgeGap = neg ? r.top - br.bottom : br.top - r.bottom;
            if (!isInside && (edgeGap < -1.5 || edgeGap > 6.5)) {
                const bL = Math.min(r.left, br.left);
                const bR = Math.max(r.right, br.right);
                const bT = neg ? br.bottom : r.bottom;
                const bB = neg ? r.top : br.top;
                const climbedLabel = allValLabels.some((other) => {
                    if (other === lbl) return false;
                    const or = other.getBoundingClientRect();
                    return or.width > 0.5 && or.height > 0.5
                        && Math.min(bR, or.right) - Math.max(bL, or.left) > 1
                        && Math.min(bB, or.bottom) - Math.max(bT, or.top) > 1;
                });
                const hasMarkerBetween = markers.some((mk) => {
                    const mr = mk.getBoundingClientRect();
                    return Math.min(bR, mr.right) - Math.max(bL, mr.left) > 0.5
                        && Math.min(bB, mr.bottom) - Math.max(bT, mr.top) > 0.5;
                });
                const validLift = edgeGap > 0 && !climbedLabel && (hasMarkerBetween || pathHitsBox(bL, bT, bR, bB));
                if (!validLift) detached.push({ label: lbl.textContent?.trim() || '', gap: Number(edgeGap.toFixed(1)) });
            }
        }
        if (!backed && pathHitsBox(r.left, r.top, r.right, r.bottom)) {
            hits.push({ label: lbl.textContent?.trim() || '', kind: 'line' });
        }
        // Line markers are values: NEVER exempt backed labels from the marker hit check
        for (const mk of markers) {
            const mr = mk.getBoundingClientRect();
            const ox = Math.min(r.right, mr.right) - Math.max(r.left, mr.left);
            const oy = Math.min(r.bottom, mr.bottom) - Math.max(r.top, mr.top);
            if (ox > 0.5 && oy > 0.5) {
                hits.push({ label: lbl.textContent?.trim() || '', kind: 'marker' });
            }
        }
    }
    return {
        ok: labels.length >= minLabels && hits.length === 0 && detached.length === 0,
        detail: {
            labels: labels.length,
            backed: labels.filter((l) => l.getAttribute('data-backed') === 'true').length,
            hits,
            detached,
        },
    };
};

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
        id: 'issue-5-even',
        label: '#5 even tick count keeps both ends when thinned (USD 0.00..1000.00)',
        render: () => html`<${Chart} type="bar" horizontal animate="${false}" height="${180}"
            categories="${['Category Label One', 'Category Two', 'Category Three']}"
            series="${[{ name: 'Total', data: [904.37, 512.80, 12.40] }]}"
            valueprefix="USD " compact="${false}" decimals="${2}" labels="${false}" />`,
        extra: (root) => {
            const shown = [...root.querySelectorAll('.lm-chart-xval span')].map((el) => el.textContent?.trim() || '').filter(Boolean);
            const ok = shown.length >= 2 && shown[0] === 'USD 0.00' && shown[shown.length - 1] === 'USD 1000.00';
            return { ok, detail: { xTicks: shown } };
        },
    },
    {
        id: 'issue-5-signed',
        label: '#5 signed short chart keeps ends and 0 (120px)',
        render: () => html`<${Chart} type="bar" animate="${false}" height="${120}" legend="${false}" labels="${false}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']}"
            series="${[{ name: 'Delta', data: [-40, 25, -15, 60, 10, -25] }]}" />`,
        extra: (root) => {
            const shown = [...root.querySelectorAll('.lm-chart-tick')].map((el) => el.textContent?.trim() || '').filter(Boolean);
            const ok = shown.length >= 3 && shown[0] === '60' && shown[shown.length - 1] === '-40' && shown.includes('0');
            return { ok, detail: { yTicks: shown } };
        },
    },
    {
        id: 'issue-5-trend',
        label: '#5 150px trend keeps upstream 35..55 scale and 5 gridlines',
        render: () => html`<${Chart} type="line" animate="${false}" height="${150}" title="Weekly Trend" legend="${false}"
            categories="${['Q1', 'Q2', 'Q3', 'Q4']}"
            series="${[{ name: 'Trend', data: [36, 44, 48, 54] }]}" />`,
        extra: (root) => {
            const grids = root.querySelectorAll('.lm-chart-grid .lm-chart-gridline').length;
            const shown = [...root.querySelectorAll('.lm-chart-tick')].map((el) => el.textContent?.trim() || '').filter(Boolean);
            const ok = grids === 5 && shown[0] === '55' && shown[shown.length - 1] === '35';
            return { ok, detail: { grids, yTicks: shown } };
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
        expectedLabels: 4,
        render: () => html`<${Chart} type="bar" horizontal animate="${false}" height="${220}"
            categories="${['Alpha', 'Beta', 'Gamma', 'Delta']}"
            series="${[{ name: 'Total', data: [904.37, 887.15, 861.90, 12.40] }]}"
            valueprefix="$" compact="${false}" decimals="${2}" labels="${true}" />`,
    },
    {
        id: 'issue-4',
        label: '#4 bar value labels clear of crossing line',
        expectedLabels: 7,
        render: () => html`<${Chart} type="bar" animate="${false}" height="${260}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']}"
            series="${[
                { name: 'Actual', type: 'bar', labels: true, data: [82, 95, 78, 102, 88, 91, 74] },
                { name: 'Target', type: 'line', dashed: true, labels: false, data: [88, 92, 84, 96, 90, 94, 80] },
            ] as ChartSeries[]}" />`,
        extra: checkComboLineHits,
    },
    {
        id: 'issue-4-wide',
        label: '#4 wide formatted labels on narrow bars with crossing line',
        expectedLabels: 7,
        render: () => html`<${Chart} type="bar" animate="${false}" height="${260}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']}"
            valueprefix="$" compact="${false}" decimals="${2}"
            series="${[
                { name: 'Spend', type: 'bar', labels: true, data: [904.37, 887.15, 760.50, 910.00, 820.25, 845.10, 790.00] },
                { name: 'Budget', type: 'line', dashed: true, labels: false, data: [915, 895, 790, 900, 835, 860, 805] },
            ] as ChartSeries[]}" />`,
        extra: checkComboLineHits,
    },
    {
        id: 'issue-4-grouped',
        label: '#4 grouped combo (2 bar series + crossing line)',
        expectedLabels: 12,
        render: () => html`<${Chart} type="bar" animate="${false}" height="${260}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']}"
            series="${[
                { name: 'Plan', type: 'bar', labels: true, data: [80, 92, 74, 88, 84, 78] },
                { name: 'Actual', type: 'bar', labels: true, data: [84, 88, 80, 92, 82, 85] },
                { name: 'Goal', type: 'line', labels: false, data: [86, 90, 78, 90, 86, 82] },
            ] as ChartSeries[]}" />`,
        extra: checkComboLineHits,
    },
    {
        id: 'issue-4-tall-grouped',
        label: '#4 tall grouped bars near axis top (96 & 95) + crossing line',
        expectedLabels: 12,
        render: () => html`<${Chart} type="bar" animate="${false}" height="${260}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']}"
            series="${[
                { name: 'Plan', type: 'bar', labels: true, data: [96, 82, 74, 88, 84, 78] },
                { name: 'Actual', type: 'bar', labels: true, data: [95, 86, 80, 92, 82, 85] },
                { name: 'Goal', type: 'line', labels: false, data: [92, 85, 78, 90, 86, 82] },
            ] as ChartSeries[]}" />`,
        extra: checkComboLineHits,
    },
    {
        id: 'issue-4-neg',
        label: '#4 negative bars with crossing line',
        expectedLabels: 6,
        render: () => html`<${Chart} type="bar" animate="${false}" height="${260}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']}"
            valueprefix="$" compact="${false}" decimals="${2}" ymin="${-600}" ymax="${200}"
            series="${[
                { name: 'Net', type: 'bar', labels: true, data: [-320, -280, -350, -240, -300, -260] },
                { name: 'Target', type: 'line', labels: false, data: [-340, -300, -370, -260, -320, -280] },
            ] as ChartSeries[]}" />`,
        extra: checkComboLineHits,
    },
    {
        id: 'issue-3-rotated-short',
        label: 'short 150px chart with rotated categories and crossing line',
        expectedLabels: 7,
        render: () => html`<${Chart} type="bar" animate="${false}" height="${150}" legend="${false}"
            categories="${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']}"
            series="${[
                { name: 'Orders', type: 'bar', labels: true, data: [42, 51, 47, 63, 58, 68, 55] },
                { name: 'Avg', type: 'line', labels: false, data: [50, 52, 54, 56, 58, 60, 62] },
            ] as ChartSeries[]}" />`,
        extra: checkComboLineHits,
    },
    {
        id: 'issue-11-neg',
        label: '#11 negative labelrotation (-45) hangs below x-axis',
        render: () => html`<${Chart} type="bar" animate="${false}" height="${240}"
            labelrotation="${-45}"
            categories="${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']}"
            series="${[{ name: 'Orders', data: [31, 45, 52, 48, 61, 70, 55] }]}" />`,
    },
    {
        id: 'issue-11-pos',
        label: '#11 positive labelrotation (45) hangs below x-axis',
        render: () => html`<${Chart} type="bar" animate="${false}" height="${240}"
            labelrotation="${45}"
            categories="${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']}"
            series="${[{ name: 'Orders', data: [31, 45, 52, 48, 61, 70, 55] }]}" />`,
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
    {
        id: 'issue-12',
        label: '#12 horizontal stacked bar with 50 long category names',
        render: () => {
            const templates = [
                'Northern Region Customer Operations',
                'Digital Channels & Growth Partnerships',
                'Procurement Quality & Excellence Office',
                'Enterprise Infrastructure Services',
                'Regional Logistics & Fleet Dispatch',
            ];
            const cats = Array.from({ length: 50 }, (_, i) => `${templates[i % templates.length]} ${i + 1}`);
            const s1 = Array.from({ length: 50 }, (_, i) => 50 + ((i * 37) % 550));
            const s2 = Array.from({ length: 50 }, (_, i) => 20 + ((i * 29) % 300));
            return html`<${Chart} type="stackedbar" horizontal animate="${false}" labels="${false}"
                categories="${cats}"
                series="${[
                    { name: 'Completed', data: s1 },
                    { name: 'Pending', data: s2 },
                ]}" />`;
        },
        extra: (root) => {
            const shown = [...root.querySelectorAll('.lm-chart-ycat')]
                .map((el) => el.textContent?.trim() || '')
                .filter(Boolean);
            const ok = shown.length >= 2
                && shown[0].endsWith(' 1')
                && shown[shown.length - 1].endsWith(' 50');
            return { ok, detail: { shownYcats: shown.length, first: shown[0], last: shown[shown.length - 1] } };
        },
    },
    {
        id: 'issue-13-weeks',
        label: '#13 thinned 12 weekly categories keep first and last (W01..W12)',
        render: () => html`<${Chart} type="bar" animate="${false}" height="${240}" labels="${false}"
            categories="${Array.from({ length: 12 }, (_, i) => 'W' + String(i + 1).padStart(2, '0'))}"
            series="${[{ name: 'Tasks', data: [40, 52, 48, 61, 55, 70, 64, 58, 72, 68, 75, 81] }]}" />`,
        extra: (root) => {
            const shown = [...root.querySelectorAll('.lm-chart-cat-label')]
                .map((el) => el.textContent?.trim() || '')
                .filter(Boolean);
            const ok = shown.length >= 2 && shown[0] === 'W01' && shown[shown.length - 1] === 'W12';
            return { ok, detail: { cats: shown } };
        },
    },
    {
        id: 'issue-13-months',
        label: '#13 thinned 25 monthly categories keep first and last (Jan 24..Jan 26)',
        render: () => {
            const mos = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const cats = Array.from({ length: 25 }, (_, i) => `${mos[i % 12]} ${24 + Math.floor(i / 12)}`);
            const data = Array.from({ length: 25 }, (_, i) => 100 + ((i * 23) % 90));
            return html`<${Chart} type="line" animate="${false}" height="${240}" labels="${false}"
                categories="${cats}"
                series="${[{ name: 'Index', data }]}" />`;
        },
        extra: (root) => {
            const shown = [...root.querySelectorAll('.lm-chart-cat-label')]
                .map((el) => el.textContent?.trim() || '')
                .filter(Boolean);
            const ok = shown.length >= 2 && shown[0] === 'Jan 24' && shown[shown.length - 1] === 'Jan 26';
            return { ok, detail: { cats: shown } };
        },
    },
    {
        id: 'issue-14',
        label: '#14 combo chart with value labels on both bars and line',
        expectedLabels: 24,
        render: () => html`<${Chart} type="bar" animate="${false}" height="${260}"
            categories="${Array.from({ length: 12 }, (_, i) => 'W' + String(i + 1).padStart(2, '0'))}"
            series="${[
                { name: 'Volume', type: 'bar', labels: true, data: [78, 45, 36, 29, 33, 19, 30, 46, 35, 30, 26, 5] },
                { name: 'Score', type: 'line', axis: 'right', labels: true, data: [150, 190, 160, 104, 120, 158, 95, 60, 76, 110, 44, 70] },
            ] as ChartSeries[]}" />`,
        extra: checkComboLineHits,
    },
    {
        id: 'issue-15-h',
        label: '#15 horizontal grouped bar (13 teams x 2 series, height 240)',
        expectedLabels: 26,
        render: () => html`<${Chart} type="bar" horizontal animate="${false}" height="${240}" labels="${true}"
            categories="${Array.from({ length: 13 }, (_, i) => 'Team ' + String.fromCharCode(65 + i))}"
            series="${[
                { name: 'Current', data: [3050, 2580, 510, 460, 430, 420, 340, 230, 105, 92, 50, 16, 12] },
                { name: 'Prior', data: [2210, 1880, 375, 305, 315, 290, 250, 205, 78, 83, 34, 13, 10] },
            ]}" />`,
        extra: (root) => {
            const shown = [...root.querySelectorAll('.lm-chart-ycat')].map((el) => el.textContent?.trim() || '').filter(Boolean);
            return { ok: shown.length === 13, detail: { shownYcats: shown.length } };
        },
    },
    {
        id: 'issue-15-v',
        label: '#15 vertical grouped bar (7 days x 3 series, thousands)',
        expectedLabels: 21,
        render: () => html`<${Chart} type="bar" animate="${false}" height="${260}" labels="${true}"
            compact="${false}" thousands="${true}"
            categories="${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']}"
            series="${[
                { name: 'North', data: [4870, 3920, 4150, 4620, 3780, 4410, 3290] },
                { name: 'Central', data: [3410, 2890, 3120, 3650, 2940, 3580, 2410] },
                { name: 'South', data: [1890, 1420, 1680, 1950, 1240, 1790, 1360] },
            ]}" />`,
    },
    {
        id: 'issue-16',
        label: '#16 donut outside labels of small neighbouring slices',
        expectedLabels: 4,
        render: () => html`<${Chart} type="pie" innerradius="${0.6}" animate="${false}" height="${260}" labels="${true}"
            series="${[{ data: [
                { name: 'Delivered', value: 530 },
                { name: 'Delayed', value: 31 },
                { name: 'Returned', value: 12 },
                { name: 'Lost', value: 4 },
            ] }]}" />`,
        extra: (root) => {
            const olbls = [...root.querySelectorAll('.lm-chart-pie-olabel')].map((el) => el.textContent?.trim() || '');
            const ok = olbls.some((t) => t.startsWith('Delivered'))
                && olbls.some((t) => t.startsWith('Delayed'))
                && olbls.some((t) => t.startsWith('Returned'));
            return { ok, detail: { outsideLabels: olbls } };
        },
    },
    {
        id: 'sweep-stacked-narrow',
        label: 'sweep: stackedbar with narrow/short segments never clips value labels',
        expectedLabels: 24,
        render: () => html`<${Chart} type="stackedbar" animate="${false}" height="${240}" labels="${true}"
            compact="${false}" thousands="${true}"
            categories="${Array.from({ length: 12 }, (_, i) => 'M' + (i + 1))}"
            series="${[
                { name: 'Core', data: [4200, 3800, 4100, 3900, 4400, 3700, 4050, 4300, 3600, 4150, 3950, 4500] },
                { name: 'Addons', data: [1100, 950, 1200, 880, 1050, 990, 1150, 1020, 910, 1080, 940, 1250] },
            ]}" />`,
    },
    {
        id: 'sweep-line-dense',
        label: 'sweep: dense line value labels never collide',
        expectedLabels: 12,
        render: () => html`<${Chart} type="line" animate="${false}" height="${220}" labels="${true}"
            compact="${false}" thousands="${true}"
            categories="${Array.from({ length: 12 }, (_, i) => 'W' + String(i + 1).padStart(2, '0'))}"
            series="${[{ name: 'Visits', data: [1420, 1425, 1422, 1428, 1424, 1430, 1426, 1421, 1429, 1425, 1432, 1427] }]}" />`,
    },
    {
        id: 'sweep-funnel',
        label: 'sweep: funnel long stage names fit or sit outside cleanly',
        expectedLabels: 5,
        render: () => html`<${Chart} type="funnel" animate="${false}" height="${240}" labels="${true}"
            series="${[{ data: [
                { name: 'Site Visitors', value: 12400 },
                { name: 'Product Views', value: 6800 },
                { name: 'Cart Additions', value: 2400 },
                { name: 'Checkout Starts', value: 920 },
                { name: 'Completed Orders', value: 310 },
            ] }]}" />`,
    },
    {
        id: 'sweep-heatmap',
        label: 'sweep: heatmap long row labels, many cols and cell values',
        expectedLabels: 40,
        render: () => html`<${Chart} type="heatmap" animate="${false}" height="${240}" labels="${true}"
            categories="${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct']}"
            series="${[
                { name: 'North Region Ops', data: [120, 340, 250, 410, 390, 480, 510, 460, 320, 290] },
                { name: 'South Region Ops', data: [90, 210, 180, 290, 310, 350, 390, 330, 240, 200] },
                { name: 'East Region Ops', data: [140, 280, 220, 370, 340, 410, 440, 400, 280, 250] },
                { name: 'West Region Ops', data: [110, 190, 160, 260, 280, 320, 360, 310, 220, 180] },
            ]}" />`,
    },
    {
        id: 'sweep-treemap',
        label: 'sweep: treemap small tiles never clip to stubs',
        expectedLabels: 8,
        render: () => html`<${Chart} type="treemap" animate="${false}" height="${220}" labels="${true}"
            series="${[{ data: [
                { name: 'Cloud Compute', value: 480 },
                { name: 'Object Storage', value: 260 },
                { name: 'Managed Databases', value: 180 },
                { name: 'Content Delivery', value: 95 },
                { name: 'Monitoring Suite', value: 62 },
                { name: 'Identity Access', value: 40 },
                { name: 'Key Management', value: 24 },
                { name: 'Audit Logging', value: 15 },
            ] }]}" />`,
    },
    {
        id: 'sweep-continuous-x',
        label: 'sweep: continuous datetime x-axis thins ticks cleanly',
        render: () => html`<${Chart} type="line" animate="${false}" height="${220}" labels="${false}"
            xtype="datetime"
            categories="${[
                '2026-01-01', '2026-01-15', '2026-02-01', '2026-02-15',
                '2026-03-01', '2026-03-15', '2026-04-01', '2026-04-15',
                '2026-05-01', '2026-05-15', '2026-06-01', '2026-06-15',
            ]}"
            series="${[{ name: 'Users', data: [120, 135, 150, 142, 168, 175, 190, 184, 210, 225, 240, 255] }]}" />`,
    },
];

interface TextBox {
    el: HTMLElement;
    text: string;
    cls: string;
    rect: DOMRect;
    poly: Array<[number, number]>;
}

/** Parse CSS rgb()/rgba() string to [r, g, b, a]. */
const parseRgba = (s: string): [number, number, number, number] | null => {
    const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] != null ? Number(m[4]) : 1];
};

const relLum = (r: number, g: number, b: number): number => {
    const ch = (v: number): number => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};

const contrastRatio = (fg: [number, number, number], bg: [number, number, number]): number => {
    const l1 = relLum(fg[0], fg[1], fg[2]);
    const l2 = relLum(bg[0], bg[1], bg[2]);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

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
        // Skip text scrolled partially or fully below a scrollable legend box (overflow-y: auto)
        const legendBox = el.closest('.lm-chart-legend') as HTMLElement | null;
        if (legendBox) {
            const lr = legendBox.getBoundingClientRect();
            if (rect.bottom > lr.bottom + 0.5 || rect.top < lr.top - 0.5) continue;
        }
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
        out.push({ el, text, cls: el.className || el.tagName, rect, poly });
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

const rectPoly = (r: DOMRect): Array<[number, number]> => [
    [r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom],
];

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

            // Mechanical check: no text box crosses the x-axis line (and category labels stay below it)
            const axisCrossings: string[] = [];
            const plotEl = chart.querySelector('.lm-chart-plot') as HTMLElement | null;
            if (plotEl) {
                const axisY = plotEl.getBoundingClientRect().bottom;
                for (const b of boxes) {
                    if (b.el.classList.contains('lm-chart-tick') || b.el.classList.contains('lm-chart-tick-r')) continue;
                    if (b.el.classList.contains('lm-chart-cat-label')) {
                        if (b.rect.top < axisY - 1.5) axisCrossings.push(b.text);
                    } else if (b.rect.top < axisY - 1.5 && b.rect.bottom > axisY + 1.5) {
                        axisCrossings.push(b.text);
                    }
                }
            }

            // Mechanical check: no text box covers another bar's value end (the edge
            // showing that bar's value); lying over another bar's body is allowed.
            const barCrossings: string[] = [];
            const barEls = [...chart.querySelectorAll('.lm-chart-bar')] as HTMLElement[];
            const barRects = barEls.map((el) => ({
                el,
                r: el.getBoundingClientRect(),
                horiz: el.getAttribute('data-orient') === 'h',
                neg: el.getAttribute('data-neg') === 'true',
                bg: parseRgba(getComputedStyle(el).backgroundColor),
            })).filter((b) => b.r.width > 0.5 && b.r.height > 0.5);
            for (const b of boxes) {
                const ownBar = b.el.closest('.lm-chart-bar');
                for (const bar of barRects) {
                    if (bar.el === ownBar) continue;
                    const ox = Math.min(b.rect.right, bar.r.right) - Math.max(b.rect.left, bar.r.left);
                    const oy = Math.min(b.rect.bottom, bar.r.bottom) - Math.max(b.rect.top, bar.r.top);
                    const hitsEnd = bar.horiz
                        ? oy > 1.5 && b.rect.left < (bar.neg ? bar.r.left : bar.r.right) + 1 && b.rect.right > (bar.neg ? bar.r.left : bar.r.right) - 1
                        : ox > 1.5 && b.rect.top < (bar.neg ? bar.r.bottom : bar.r.top) + 1 && b.rect.bottom > (bar.neg ? bar.r.bottom : bar.r.top) - 1;
                    if (hitsEnd) {
                        barCrossings.push(b.text);
                        break;
                    }
                }
            }

            // Mechanical check: every bar/point value label has readable contrast (>= 3.0)
            // against what it actually sits on (failing if inside text spills past its bar,
            // or if an unbacked outside label sits over a dark bar body)
            const lowContrast: Array<{ text: string; ratio: number }> = [];
            const chartBgRgba = parseRgba(getComputedStyle(chart).backgroundColor);
            const surfaceBg: [number, number, number] = chartBgRgba && chartBgRgba[3] > 0.5
                ? [chartBgRgba[0], chartBgRgba[1], chartBgRgba[2]] : [255, 255, 255];
            const valEls = [...chart.querySelectorAll('.lm-chart-bar .lm-chart-value, .lm-chart-point-label')] as HTMLElement[];
            for (const valEl of valEls) {
                const range = document.createRange();
                range.selectNodeContents(valEl);
                const vr = range.getBoundingClientRect();
                if (vr.width < 0.5 || vr.height < 0.5) continue;
                const cs = getComputedStyle(valEl);
                const fgRgba = parseRgba(cs.color);
                if (!fgRgba) continue;
                const fg: [number, number, number] = [fgRgba[0], fgRgba[1], fgRgba[2]];
                const selfBg = parseRgba(cs.backgroundColor);
                const strokeBg = cs.paintOrder.includes('stroke') && parseFloat(cs.webkitTextStrokeWidth || '0') >= 2
                    ? parseRgba(cs.webkitTextStrokeColor) : null;
                let ratio: number;
                if (selfBg && selfBg[3] > 0.8) {
                    ratio = contrastRatio(fg, [selfBg[0], selfBg[1], selfBg[2]]);
                } else if (strokeBg && strokeBg[3] > 0.8) {
                    ratio = contrastRatio(fg, [strokeBg[0], strokeBg[1], strokeBg[2]]);
                } else {
                    const ownBar = valEl.closest('.lm-chart-bar') as HTMLElement | null;
                    const isInside = valEl.getAttribute('data-inside') === 'true'
                        || !!valEl.closest('.lm-chart-stack[data-stacked="true"]');
                    if (isInside && ownBar) {
                        const br = ownBar.getBoundingClientRect();
                        const barBgRgba = parseRgba(getComputedStyle(ownBar).backgroundColor);
                        const barBg: [number, number, number] = barBgRgba ? [barBgRgba[0], barBgRgba[1], barBgRgba[2]] : surfaceBg;
                        const fitsBar = vr.left >= br.left - 1.5 && vr.right <= br.right + 1.5
                            && vr.top >= br.top - 1.5 && vr.bottom <= br.bottom + 1.5;
                        ratio = fitsBar
                            ? contrastRatio(fg, barBg)
                            : Math.min(contrastRatio(fg, barBg), contrastRatio(fg, surfaceBg));
                    } else {
                        ratio = contrastRatio(fg, surfaceBg);
                        for (const bar of barRects) {
                            if (bar.el === ownBar || !bar.bg || bar.bg[3] <= 0.5) continue;
                            const ox = Math.min(vr.right, bar.r.right) - Math.max(vr.left, bar.r.left);
                            const oy = Math.min(vr.bottom, bar.r.bottom) - Math.max(vr.top, bar.r.top);
                            if (ox > 1.5 && oy > 1.5) {
                                ratio = Math.min(ratio, contrastRatio(fg, [bar.bg[0], bar.bg[1], bar.bg[2]]));
                            }
                        }
                    }
                }
                if (ratio < 3.0) {
                    lowContrast.push({ text: valEl.textContent?.trim() || '', ratio: Number(ratio.toFixed(2)) });
                }
            }

            // Mechanical check: line markers sit on their category centres within 1 px
            let maxMarkerDx = 0;
            const cols = [...chart.querySelectorAll('.lm-chart-col')] as HTMLElement[];
            const markers = [...chart.querySelectorAll('.lm-chart-marker')] as HTMLElement[];
            if (cols.length && markers.length) {
                const centers = cols.map((col) => {
                    const r = col.getBoundingClientRect();
                    return r.left + r.width / 2;
                });
                for (const mk of markers) {
                    const mr = mk.getBoundingClientRect();
                    const mx = mr.left + mr.width / 2;
                    let best = Infinity;
                    for (const cx of centers) best = Math.min(best, Math.abs(mx - cx));
                    maxMarkerDx = Math.max(maxMarkerDx, best);
                }
            }
            const markerOk = maxMarkerDx <= 1.05;

            // Count visible vs hidden value labels and clipped text stubs
            const valLabelSel = '.lm-chart-value, .lm-chart-point-label, .lm-chart-pie-olabel, .lm-chart-funnel-label, .lm-chart-heat-cell > span, .lm-chart-treemap-name, .lm-chart-ohlc-val, .lm-chart-box-val, .lm-chart-range-val, .lm-chart-loll-val';
            const visibleValLabels = [...chart.querySelectorAll(valLabelSel)].filter((el) => {
                const r = el.getBoundingClientRect();
                return r.width > 0.5 && r.height > 0.5 && !!(el.textContent || '').trim();
            }).length;
            const hiddenLabels = c.expectedLabels != null ? Math.max(0, c.expectedLabels - visibleValLabels) : 0;

            const clipped: string[] = [];
            for (const b of boxes) {
                const el = b.el;
                const cs = getComputedStyle(el);
                if (cs.overflowX === 'hidden' && el.scrollWidth > el.clientWidth + 1.5) {
                    clipped.push(b.text);
                } else if (el.parentElement) {
                    const pcs = getComputedStyle(el.parentElement);
                    if (pcs.overflowX === 'hidden' && el.parentElement.scrollWidth > el.parentElement.clientWidth + 1.5) {
                        clipped.push(b.text);
                    }
                }
            }

            const extra = c.extra ? c.extra(chart) : { ok: true, detail: {} };
            const ok = overlaps.length === 0
                && outOfBounds.length === 0
                && axisCrossings.length === 0
                && barCrossings.length === 0
                && lowContrast.length === 0
                && clipped.length === 0
                && markerOk
                && extra.ok;
            log(`${c.id}@${w}`, ok, {
                texts: boxes.length,
                overlaps: overlaps.length,
                overlapPairs: overlaps,
                hiddenLabels,
                outOfBounds,
                axisCrossings,
                barCrossings,
                lowContrast,
                clipped,
                maxMarkerDx: Number(maxMarkerDx.toFixed(2)),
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
