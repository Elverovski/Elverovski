// Builds stats-dark.svg / stats-light.svg for the profile README.
// Runs daily in GitHub Actions (see ../workflows/snake.yml). No dependencies.
// Usage: node .github/scripts/stats.mjs <outDir> [user]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.argv[2] ?? 'dist';
const USER = process.argv[3] ?? process.env.GITHUB_REPOSITORY_OWNER ?? 'Elverovski';
const TOKEN = process.env.GITHUB_TOKEN;

const THEMES = {
  dark: { bg: '#0d1117', surface: '#161b22', border: '#30363d', fg: '#e6edf3', muted: '#8b949e', faint: '#21262d', accent: '#22c55e',
    shades: ['#f0f6fc', '#b1bac4', '#8b949e', '#6e7681', '#484f58', '#30363d'] },
  light: { bg: '#ffffff', surface: '#f6f8fa', border: '#d0d7de', fg: '#1f2328', muted: '#59636e', faint: '#eaeef2', accent: '#16a34a',
    shades: ['#1f2328', '#424a53', '#6e7781', '#8c959f', '#afb8c1', '#d0d7de'] },
};
const SANS = "'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";
// Generated / config files that would skew the language mix.
const IGNORED_LANGS = new Set(['ShaderLab', 'HLSL', 'GLSL', 'Batchfile', 'Makefile', 'Dockerfile', 'Procfile', 'Mathematica']);

const n5 = (v) => Math.round(v * 1e5) / 1e5;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const headers = { 'User-Agent': 'profile-stats', Accept: 'application/vnd.github+json', ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) };

async function api(path) {
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

/** Contribution days as [{date, count}], oldest first. GraphQL when a token exists, else the public calendar page. */
async function contributionDays() {
  if (TOKEN) {
    try {
      const res = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: `query($u:String!){user(login:$u){contributionsCollection{contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}`, variables: { u: USER } }),
      });
      const json = await res.json();
      const weeks = json?.data?.user?.contributionsCollection?.contributionCalendar?.weeks;
      if (weeks) return weeks.flatMap((w) => w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount })));
      console.warn('GraphQL returned no calendar, falling back to HTML:', JSON.stringify(json?.errors ?? json).slice(0, 200));
    } catch (e) {
      console.warn('GraphQL failed, falling back to HTML:', e.message);
    }
  }
  const html = await (await fetch(`https://github.com/users/${USER}/contributions`, { headers: { 'User-Agent': 'profile-stats' } })).text();
  const idToDate = {};
  for (const m of html.matchAll(/data-date="(\d{4}-\d{2}-\d{2})"[^>]*?id="([^"]+)"|id="([^"]+)"[^>]*?data-date="(\d{4}-\d{2}-\d{2})"/g)) {
    idToDate[m[2] ?? m[3]] = m[1] ?? m[4];
  }
  const days = [];
  for (const m of html.matchAll(/<tool-tip[^>]*for="([^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)) {
    const date = idToDate[m[1]];
    if (!date) continue;
    const n = m[2].match(/^(\d[\d,]*) contribution/);
    days.push({ date, count: n ? Number(n[1].replace(/,/g, '')) : 0 });
  }
  return days.sort((a, b) => a.date.localeCompare(b.date));
}

function streaks(days) {
  let best = 0, run = 0;
  for (const d of days) { run = d.count > 0 ? run + 1 : 0; best = Math.max(best, run); }
  // Current streak: today may still be empty, so start from yesterday in that case.
  let i = days.length - 1, current = 0;
  if (i >= 0 && days[i].count === 0) i--;
  for (; i >= 0 && days[i].count > 0; i--) current++;
  return { current, best };
}

async function collect() {
  const user = await api(`/users/${USER}`);
  const repos = (await api(`/users/${USER}/repos?per_page=100&type=owner`)).filter((r) => !r.fork && !r.archived);
  const stars = repos.reduce((a, r) => a + r.stargazers_count, 0);
  // Every repo has the same weight: its language shares add up to 1.
  const weight = {};
  await Promise.all(repos.map(async (r) => {
    const langs = Object.entries(await api(`/repos/${r.full_name}/languages`)).filter(([l]) => !IGNORED_LANGS.has(l));
    const total = langs.reduce((a, [, b]) => a + b, 0);
    for (const [l, b] of langs) if (total) weight[l] = (weight[l] ?? 0) + b / total;
  }));
  const sum = Object.values(weight).reduce((a, b) => a + b, 0) || 1;
  let langs = Object.entries(weight).sort((a, b) => b[1] - a[1]).map(([name, w]) => ({ name, pct: (w / sum) * 100 }));
  if (langs.length > 6) {
    const rest = langs.slice(5).reduce((a, l) => a + l.pct, 0);
    langs = [...langs.slice(0, 5), { name: 'Other', pct: rest }];
  }
  const days = await contributionDays();
  const total = days.reduce((a, d) => a + d.count, 0);
  return { repos: repos.length, stars, followers: user.followers, total, ...streaks(days), langs, hasDays: days.length > 0, days };
}

function render(t, s) {
  const W = 1000, H = 236, P = 28;
  const fmt = (n) => n.toLocaleString('en-US');
  const tiles = [
    { v: s.hasDays ? fmt(s.total) : '—', l: 'CONTRIBUTIONS · 1 YEAR' },
    { v: s.hasDays ? `${s.current}d` : '—', l: 'CURRENT STREAK', live: s.current > 0 },
    { v: s.hasDays ? `${s.best}d` : '—', l: 'LONGEST STREAK' },
    { v: fmt(s.repos), l: 'PUBLIC REPOS' },
  ];
  const tw = (W - P * 2) / tiles.length;
  const tileSvg = tiles.map((tile, i) => {
    const x = P + i * tw;
    return `<g class="rise" style="animation-delay:${(0.1 + i * 0.08).toFixed(2)}s">
    ${i ? `<line x1="${x - 0.5}" y1="${P + 4}" x2="${x - 0.5}" y2="${P + 70}" stroke="${t.border}"/>` : ''}
    <text x="${x + (i ? 24 : 0)}" y="${P + 36}" font-family="${SANS}" font-size="34" font-weight="700" letter-spacing="-1" fill="${t.fg}">${esc(tile.v)}</text>
    ${tile.live ? `<circle cx="${x + (i ? 24 : 0) + 6}" cy="${P + 59}" r="4" fill="${t.accent}"><animate attributeName="opacity" values="1;.3;1" dur="1.6s" repeatCount="indefinite"/></circle>` : ''}
    <text x="${x + (i ? 24 : 0) + (tile.live ? 16 : 0)}" y="${P + 63}" font-family="${MONO}" font-size="11" letter-spacing="1.5" fill="${t.muted}">${tile.l}</text>
  </g>`;
  }).join('\n  ');

  const barY = 150, barW = W - P * 2;
  let x = P;
  const segs = s.langs.map((l, i) => {
    const w = (l.pct / 100) * barW;
    const seg = `<rect x="${x.toFixed(2)}" y="${barY}" width="${Math.max(w - 2, 1).toFixed(2)}" height="10" fill="${t.shades[i]}"/>`;
    x += w;
    return seg;
  }).join('');
  let lx = P;
  const legend = s.langs.map((l, i) => {
    const label = `${l.name} ${l.pct.toFixed(1)}%`;
    const out = `<g class="rise" style="animation-delay:${(0.9 + i * 0.06).toFixed(2)}s"><rect x="${lx}" y="${barY + 30}" width="10" height="10" rx="2" fill="${t.shades[i]}" stroke="${t.border}"/>
    <text x="${lx + 16}" y="${barY + 39}">${esc(label)}</text></g>`;
    lx += 16 + label.length * 7.3 + 26;
    return out;
  }).join('\n    ');
  const updated = new Date().toISOString().slice(0, 10);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="GitHub stats">
<title>GitHub stats: ${s.total} contributions in the last year, current streak ${s.current} days, longest streak ${s.best} days, ${s.repos} public repos. Languages: ${s.langs.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(', ')}.</title>
<style>@keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}.rise{animation:rise .8s cubic-bezier(.2,.7,.2,1) both}</style>
<defs><linearGradient id="glint" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><clipPath id="bar"><rect x="${P}" y="${barY}" height="10" width="0" rx="5"><animate attributeName="width" from="0" to="${barW}" dur="1.4s" begin=".5s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".2 .7 .2 1"/></rect></clipPath></defs>
<rect x=".75" y=".75" width="${W - 1.5}" height="${H - 1.5}" rx="12" fill="${t.surface}" stroke="${t.border}" stroke-width="1.5"/>
<rect x=".75" y=".75" width="${W - 1.5}" height="${H - 1.5}" rx="12" fill="none" stroke="${t.fg}" stroke-width="1.5" stroke-linecap="round" pathLength="100" stroke-dasharray="8 92" opacity=".5">
  <animate attributeName="stroke-dashoffset" from="100" to="0" dur="9s" repeatCount="indefinite"/></rect>
  ${tileSvg}
<text x="${P}" y="${barY - 16}" font-family="${MONO}" font-size="11" letter-spacing="1.5" fill="${t.muted}">MOST USED LANGUAGES · PUBLIC REPOS</text>
<text x="${W - P}" y="${barY - 16}" text-anchor="end" font-family="${MONO}" font-size="11" fill="${t.muted}">updated ${updated}</text>
<rect x="${P}" y="${barY}" width="${barW}" height="10" rx="5" fill="${t.bg}"/>
<g clip-path="url(#bar)">${segs}<rect x="${P - 90}" y="${barY}" width="80" height="10" fill="url(#glint)" opacity=".4">
  <animateTransform attributeName="transform" type="translate" values="0 0;0 0;${barW + 100} 0" keyTimes="0;.6;1" dur="5s" begin="2s" repeatCount="indefinite"/></rect></g>
<g font-family="${MONO}" font-size="12" fill="${t.fg}">
    ${legend}
</g>
</svg>
`;
}


/** "A year in commits": the contribution calendar played in a terminal music player, one bar per week. */
function renderTrack(t, s) {
  const W = 1000, P = 32;
  const SLOT = 5;                       // "seconds" of song per week, for the clocks
  const LOOP = 16, PLAY = 0.92;         // real seconds per loop; share spent playing
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const weeks = [];
  for (let i = 0; i < s.days.length; i += 7) {
    const chunk = s.days.slice(i, i + 7);
    weeks.push({ start: chunk[0].date, count: chunk.reduce((a, d) => a + d.count, 0) });
  }
  const n = Math.max(weeks.length, 1), max = Math.max(1, ...weeks.map((w) => w.count));
  const active = weeks.filter((w) => w.count).length;
  const best = weeks.reduce((b, w) => (w.count > b.count ? w : b), { count: 0, start: '' });
  const fmtDate = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
  const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  const year = (weeks[n - 1]?.start ?? '').slice(0, 4);
  const at = (i) => n5((i / n) * PLAY);  // loop fraction when the playhead reaches week i
  const loopAnim = (attr, from, to) => `<animate attributeName="${attr}" values="${from};${to};${to}" keyTimes="0;${PLAY};1" dur="${LOOP}s" repeatCount="indefinite"/>`;
  const X0 = P, X1 = W - P;

  /* ============ window chrome + command ============ */
  const chrome = `<path d="M.75 44 V14 a13.25 13.25 0 0 1 13.25 -13.25 H${W - 14} a13.25 13.25 0 0 1 13.25 13.25 V44 Z" fill="${t.surface}"/>
  <line x1=".75" y1="44" x2="${W - 0.75}" y2="44" stroke="${t.border}"/>
  <g fill="${t.border}"><circle cx="24" cy="22" r="5.5"/><circle cx="44" cy="22" r="5.5"/><circle cx="64" cy="22" r="5.5"/></g>
  <text x="${W / 2}" y="26.5" text-anchor="middle" font-family="${MONO}" font-size="12.5" fill="${t.muted}">mario@elverovski: ~/music</text>`;
  const PROMPT_Y = 82;
  const prompt = `<text x="${X0}" y="${PROMPT_Y}" font-family="${MONO}" font-size="14"><tspan fill="${t.muted}">~/music $ </tspan><tspan fill="${t.fg}" font-weight="600">play commits-${year}.flac --visualizer</tspan></text>
  <text x="${X1}" y="${PROMPT_Y}" text-anchor="end" font-family="${MONO}" font-size="11" letter-spacing="1" fill="${t.muted}"><tspan fill="${t.accent}">●</tspan> LIVE · UPDATED DAILY</text>`;

  /* ============ now playing: cover, vinyl, track tags ============ */
  const CS = 112, CX = X0, CY = PROMPT_Y + 26, VR = 50, VX = CX + CS + 4, VY = CY + CS / 2;
  const grooves = [44, 37, 30].map((r) => `<circle cx="${VX}" cy="${VY}" r="${r}" fill="none" stroke="${t.border}" stroke-width="1"/>`).join('');
  const vinyl = `<g>
    <circle cx="${VX}" cy="${VY}" r="${VR}" fill="${t.surface}" stroke="${t.border}"/>${grooves}
    <path d="M${VX} ${VY - 41} A41 41 0 0 1 ${VX + 29} ${VY - 29}" fill="none" stroke="${t.muted}" stroke-width="2" opacity=".5"/>
    <circle cx="${VX}" cy="${VY}" r="14" fill="${t.accent}"/><circle cx="${VX}" cy="${VY}" r="3" fill="${t.bg}"/>
    <animateTransform attributeName="transform" type="rotate" from="0 ${VX} ${VY}" to="360 ${VX} ${VY}" dur="3s" repeatCount="indefinite"/></g>`;
  const eye = (x, dir) => `<path d="M${x - 7 * dir} ${CY + 36} L${x + 7 * dir} ${CY + 45} L${x - 7 * dir} ${CY + 54}" fill="none" stroke="${t.bg}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>`;
  const cover = `<rect x="${CX}" y="${CY}" width="${CS}" height="${CS}" rx="10" fill="${t.fg}"/>
    ${eye(CX + CS / 2 - 16, 1)}${eye(CX + CS / 2 + 16, -1)}
    <rect x="${CX + CS / 2 - 11}" y="${CY + 68}" width="22" height="6" rx="1.5" fill="${t.accent}"><animate attributeName="opacity" values="1;0" dur="1.1s" calcMode="discrete" repeatCount="indefinite"/></rect>
    <text x="${CX + CS / 2}" y="${CY + CS - 12}" text-anchor="middle" font-family="${MONO}" font-size="9.5" letter-spacing="1.5" fill="${t.bg}" opacity=".65">VOL. ${year}</text>`;
  const TX = VX + VR + 36, KX = TX, VXv = TX + 92, LH = 25;
  const tag = (i, k, v) => `<text x="${KX}" y="${CY + 18 + i * LH}" fill="${t.muted}">${k}</text><text x="${VXv}" y="${CY + 18 + i * LH}" fill="${t.fg}">${v}</text>`;
  const tags = `<g font-family="${MONO}" font-size="14">
    ${tag(0, 'title:', '<tspan font-weight="700">a year in commits</tspan>')}
    ${tag(1, 'artist:', 'Elverovski')}
    ${tag(2, 'album:', `Vol. ${year} · ${n} weeks`)}
    ${tag(3, 'stats:', `${s.total} contributions · ${active} active weeks${best.count ? ` · best <tspan fill="${t.accent}">+${best.count}</tspan> (${fmtDate(best.start)})` : ''}`)}
  </g>`;

  /* section divider with a TUI-style label */
  const divider = (y, label) => `<line x1="${X0}" y1="${y}" x2="${X1}" y2="${y}" stroke="${t.border}" stroke-dasharray="4 4"/>
  <rect x="${X0 + 14}" y="${y - 9}" width="${label.length * 7.2 + 20}" height="18" fill="${t.bg}"/>
  <text x="${X0 + 24}" y="${y + 4}" font-family="${MONO}" font-size="11.5" letter-spacing="1" fill="${t.muted}">${label}</text>`;
  const DIV1 = CY + CS + 30;

  /* ============ visualizer ============ */
  const MID = DIV1 + 88, MAXH = 30, step = (X1 - X0) / n, bw = Math.max(step - 4, 2);
  const hOf = (c) => (c ? 7 + Math.sqrt(c / max) * (MAXH - 7) : 1.5);
  const barRect = (w, i, fill, extra = '') => {
    const h = hOf(w.count), x = (X0 + i * step + (step - bw) / 2).toFixed(2);
    return `<rect x="${x}" y="${(MID - h).toFixed(2)}" width="${bw.toFixed(2)}" height="${(h * 2).toFixed(2)}" rx="1" fill="${fill}"${extra}`;
  };
  const base = weeks.map((w, i) => barRect(w, i, t.border) + '/>').join('');
  const played = weeks.map((w, i) => barRect(w, i, w.count ? t.accent : t.muted, ' opacity="0"') +
    `><animate attributeName="opacity" values="0;1;1" keyTimes="0;${n5(at(i + 0.5))};1" dur="${LOOP}s" calcMode="discrete" repeatCount="indefinite"/></rect>`).join('');
  const activeIdx = weeks.map((w, i) => (w.count ? i : -1)).filter((i) => i >= 0);
  const bubbles = weeks.map((w, i) => {
    if (!w.count) return '';
    const next = activeIdx[activeIdx.indexOf(i) + 1];
    const cx = X0 + (i + 0.5) * step, label = `+${w.count} commit${w.count > 1 ? 's' : ''} · ${fmtDate(w.start)}`, bwid = label.length * 6.6 + 20;
    const bx = Math.min(Math.max(cx - bwid / 2, X0), X1 - bwid), by = MID - MAXH - 36;
    const a = at(i + 0.5), b = Math.min(n5(a + 0.05), next === undefined ? 0.999 : at(next + 0.5), 0.999);
    return `<g opacity="0"><animate attributeName="opacity" values="0;1;0" keyTimes="0;${a};${b}" dur="${LOOP}s" calcMode="discrete" repeatCount="indefinite"/>
    <rect x="${bx.toFixed(1)}" y="${by}" width="${bwid.toFixed(1)}" height="22" rx="4" fill="${t.bg}" stroke="${t.accent}"/>
    <text x="${(bx + bwid / 2).toFixed(1)}" y="${by + 15}" text-anchor="middle" font-family="${MONO}" font-size="11" fill="${t.fg}">${esc(label)}</text></g>`;
  }).join('\n  ');
  let lastM = -1, lastX = -99;
  const months = weeks.map((w, i) => {
    const m = Number(w.start.slice(5, 7)) - 1, x = X0 + i * step;
    if (m === lastM) return '';
    lastM = m;
    if (i > n - 3 || x - lastX < 44) return '';
    lastX = x;
    return `<text x="${x.toFixed(1)}" y="${MID + MAXH + 24}">${MONTHS[m].toLowerCase()}</text>`;
  }).join('');
  const playhead = `<g>
    <line x1="${X0}" y1="${MID - MAXH - 6}" x2="${X0}" y2="${MID + MAXH + 6}" stroke="${t.fg}" stroke-width="1.5" opacity=".7"/>
    <animateTransform attributeName="transform" type="translate" values="0 0;${X1 - X0} 0;${X1 - X0} 0" keyTimes="0;${PLAY};1" dur="${LOOP}s" repeatCount="indefinite"/></g>`;

  /* ============ player: progress, status bar, key bindings ============ */
  const DIV2 = MID + MAXH + 50, PBY = DIV2 + 36, BX0 = X0 + 60, BX1 = X1 - 60, total = n * SLOT;
  const progress = `<rect x="${BX0}" y="${PBY - 3}" width="${BX1 - BX0}" height="6" fill="${t.faint}"/>
    <rect x="${BX0}" y="${PBY - 3}" width="0" height="6" fill="${t.fg}">${loopAnim('width', 0, BX1 - BX0)}</rect>
    <rect x="${BX0 - 5}" y="${PBY - 8}" width="10" height="16" fill="${t.accent}">${loopAnim('x', BX0 - 5, BX1 - 5)}</rect>
    <text x="${X1}" y="${PBY + 4}" text-anchor="end" font-family="${MONO}" font-size="12" fill="${t.muted}">${clock(total)}</text>`;
  const SB = PBY + 30, SBH = 30;  // status bar (inverted, like a TUI)
  const statusBar = `<rect x="${X0}" y="${SB}" width="${X1 - X0}" height="${SBH}" rx="3" fill="${t.fg}"/>
    <rect x="${X0}" y="${SB}" width="104" height="${SBH}" rx="3" fill="${t.accent}"/>
    <text x="${X0 + 14}" y="${SB + 20}" font-family="${MONO}" font-size="12" font-weight="700" letter-spacing="1" fill="${t.bg}">▶ PLAYING</text>
    <text x="${X1 - 14}" y="${SB + 20}" text-anchor="end" font-family="${MONO}" font-size="12" fill="${t.bg}">shuffle off │ repeat on │ vol 70%</text>`;
  const slots = weeks.map((w, i) => {
    const a = at(i), b = at(i + 1), last = i === n - 1;
    const anim = last ? `values="0;1" keyTimes="0;${a}"` : `values="0;1;0" keyTimes="0;${a};${b}"`;
    const lyric = `♪ ${FULL[Number(w.start.slice(5, 7)) - 1].toLowerCase()} ${w.start.slice(0, 4)}${w.count ? ` · ${w.count} commit${w.count > 1 ? 's' : ''} this week` : ''}`;
    return `<g opacity="${i === 0 ? 1 : 0}"><animate attributeName="opacity" ${anim} dur="${LOOP}s" calcMode="discrete" repeatCount="indefinite"/>
    <text x="${X0}" y="${PBY + 4}" font-family="${MONO}" font-size="12" fill="${t.muted}">${clock(i * SLOT)}</text>
    <text x="${X0 + 120}" y="${SB + 20}" font-family="${MONO}" font-size="12" fill="${t.bg}" font-weight="${w.count ? 700 : 400}">${esc(lyric)}</text></g>`;
  }).join('\n  ');
  const KY = SB + SBH + 28;
  const keys = [['space', 'pause'], ['n', 'next'], ['p', 'prev'], ['s', 'shuffle'], ['r', 'repeat'], ['q', 'quit']];
  let kx = X0;
  const keyHelp = keys.map(([k, a]) => {
    const out = `<text x="${kx}" y="${KY}"><tspan fill="${t.fg}">[${k}]</tspan> ${a}</text>`;
    kx += (k.length + a.length + 3) * 7.2 + 26;
    return out;
  }).join('');
  const H = KY + 30;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="A year in commits">
<title>A year in commits: ${s.total} contributions across ${active} active weeks${best.count ? `, best week +${best.count} (${fmtDate(best.start)})` : ''}, played in a terminal music player with one bar per week.</title>
<style>@keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}.rise{animation:rise .8s cubic-bezier(.2,.7,.2,1) both}</style>
<rect x=".75" y=".75" width="${W - 1.5}" height="${H - 1.5}" rx="14" fill="${t.bg}" stroke="${t.border}" stroke-width="1.5"/>
${chrome}
<g class="rise">
  ${prompt}
  ${vinyl}
  ${cover}
  ${tags}
</g>
${divider(DIV1, 'visualizer')}
<g>${base}</g>
<g>${played}</g>
${playhead}
  ${bubbles}
<g font-family="${MONO}" font-size="11" fill="${t.muted}">${months}</g>
${divider(DIV2, 'player')}
  ${progress}
  ${statusBar}
  ${slots}
<g font-family="${MONO}" font-size="11.5" fill="${t.muted}">${keyHelp}</g>
</svg>
`;
}

const stats = await collect();
console.log(JSON.stringify({ ...stats, days: stats.days.length }));
mkdirSync(OUT, { recursive: true });
for (const [name, t] of Object.entries(THEMES)) {
  writeFileSync(join(OUT, `stats-${name}.svg`), render(t, stats));
  if (stats.hasDays) writeFileSync(join(OUT, `track-${name}.svg`), renderTrack(t, stats));
}
console.log(`Wrote stats SVGs to ${OUT}`);
