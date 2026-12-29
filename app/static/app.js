'use strict';

const $ = id => document.getElementById(id);
// Names and URLs come from users, so escape them before putting them into HTML (prevents XSS).
const esc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const REFRESH_MS = 30000;
const SLOW_MS = 750;
const RANGES = ['15m', '1h', '24h', '7d']; // same order as the buttons on the page
const modal = $('modal');

const icons = {
  'google.com': '<path stroke="#5093ff" d="M12 12h9a9 9 0 0 1-3 7"/> <path stroke="#42b779" d="M18 19A9 9 0 0 1 4 16"/><path stroke="#ffc636" d="M4 16a9 9 0 0 1 0-8"/><path stroke="#ef5849" d="M4 8a9 9 0 0 1 14-3"/>',
  'youtube.com': '<rect y="4" width="24" height="16" rx="5" fill="#ff3434"/><path fill="white" d="M10 8v8l7-4z"/>',
  'instagram.com': '<defs><linearGradient id="ig" x2=".3" y2="1"><stop stop-color="#9156fb"/><stop offset=".55" stop-color="#f54076"/><stop offset="1" stop-color="#ffae39"/></linearGradient></defs><rect x="1" y="1" width="22" height="22" rx="6" fill="url(#ig)"/><g stroke="white" stroke-width="2"><circle cx="12" cy="12" r="5"/><circle cx="18" cy="6" r=".5"/></g>',
  'tiktok.com': '<path id="tk" d="M12 3h4q0 5 6 5v4q-4 0-6-2v6a7 7 0 1 1-8-7v4a3 3 0 1 0 4 3z" fill="#20ebee" transform="translate(-1 1)"/><use href="#tk" x="1" y="-1" style="filter:brightness(5)"/>',
  'facebook.com': '<circle cx="12" cy="12" r="11" fill="#4285fa"/><path fill="white" d="M10 23v-9H7v-4h3V8q0-5 7-4v3q-3 0-3 2v1h3l-1 4h-2v9z"/>',
  'discord.com': '<path fill="#7886ff" d="M5 5l4-1 1 2h4l1-2 4 1q4 5 4 13l-6 3-2-3H9l-2 3-6-3Q1 10 5 5"/><g fill="#151619"><ellipse cx="8" cy="13" rx="2" ry="2.5"/><ellipse cx="16" cy="13" rx="2" ry="2.5"/></g>',
  'store.steampowered.com': '<g stroke="#a7d9ff" stroke-width="2"><circle cx="16" cy="8" r="5"/><circle cx="7" cy="17" r="3"/><path d="M0 14l7 3 9-9M9 18l10-7M6 14l6-9"/></g>',
  'x.com': '<path stroke="white" stroke-width="1.7" d="M3 3h5l13 18h-5zM3 21l7-8m4-4 6-6"/>',
  'reddit.com': '<circle cx="12" cy="12" r="11" fill="#ff571b"/><ellipse cx="12" cy="14" rx="8" ry="5.5" fill="white"/><path stroke="white" d="m12 10 2-6 5 1"/><path stroke="#ff571b" stroke-width="2" d="M9 12v2m6-2v2"/>',
  'twitch.tv': '<path fill="#ab7bff" d="M2 1h21v14l-6 6h-5l-4 3v-3H2z"/><path fill="#19191b" d="M5 4h15v10l-4 4h-5l-3 2v-2H5z"/><path stroke="white" stroke-width="2" d="M11 7v6m5-6v6"/>',
  'netflix.com': '<path stroke="#dc1424" stroke-width="4.5" d="M6 22V2m12 0v20"/><path fill="#ff2431" d="M4 2h5l11 20h-5z"/>',
  'github.com': '<circle cx="12" cy="12" r="11" fill="#eee"/><path fill="#151619" d="M9 23v-5q-8-1-4-10V5l4 2h6l4-2v4q3 8-4 9v5z"/>',
};
const globe = '<circle cx="12" cy="12" r="10" stroke="#aaa" stroke-width="2"/><path stroke="#aaa" stroke-width="1" d="M2 12h20M12 2q-10 10 0 20 10-10 0-20"/>';
const svg = content => '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke-width="4">' + content + '</svg>';

// Where to look for the icon of a website: a drawing from the list above, then our
// own files, then the website itself. The last choice is a globe.
const badIcons = new Set(); // addresses that did not work, so they are not tried again
function logo(d) {
  if (icons[d.host]) return svg(icons[d.host]);
  const source = [`/static/icons/${encodeURIComponent(d.host)}.png`, new URL('/favicon.ico', d.url).href].find(url => !badIcons.has(url));
  return source ? `<img src="${esc(source)}" alt="" referrerpolicy="no-referrer" onerror="iconFailed(this,${d.id})">` : svg(globe);
}
function iconFailed(img, id) {
  badIcons.add(img.src.replace(location.origin + '/static/', '/static/'));
  const d = data.find(d => d.id === id);
  if (d) img.outerHTML = logo(d);
}

// ---------- State ----------

let data = [];        // one object per monitor, made by merge()
let report = null;    // the last answer of /api/report
let period = 1;       // index in RANGES
let showReport = false;
let updated = null;   // time of the last successful update
let failed = false;   // did the last update fail?
const pages = { main: 1, prefs: 1, rank: 1, details: 1 };

// ---------- Backend ----------

// Call the backend; throw an Error with a readable message if it fails.
async function api(path, options) {
  const response = await fetch(path, options);
  if (response.ok) return response.status === 204 ? null : response.json();
  const body = await response.json().catch(() => ({}));
  const detail = Array.isArray(body.detail) ? body.detail.map(d => d.msg).join(', ') : body.detail;
  throw new Error(detail || `Request failed (${response.status})`);
}

const NO_CHECKS = { checks: 0, failed: 0, average_ms: null, median_ms: null, p95_ms: null, max_ms: null, timeline: [] };

// Combine a monitor (its current state) with its statistics from the report.
function merge(monitor, stats = NO_CHECKS) {
  const last = monitor.status === 'up' ? monitor.response_ms : null;
  return {
    ...stats,
    id: monitor.id,
    name: monitor.name,
    url: monitor.url,
    host: new URL(monitor.url).host.replace(/^www\./, ''),
    sec: monitor.interval_seconds,
    own: !monitor.is_main,
    error: monitor.error,
    blocked: monitor.status === 'up' && monitor.status_code >= 400 ? monitor.status_code : null,
    last,
    status: { pending: 'Pending', down: 'Down', up: last >= SLOW_MS ? 'Slow' : 'Up' }[monitor.status],
  };
}

let requestNumber = 0;
let lastRequest = 0;
async function refresh() {
  const number = ++requestNumber;
  lastRequest = Date.now();
  try {
    const [monitors, newReport] = await Promise.all([api('/api/monitors'), api('/api/report?range=' + RANGES[period])]);
    if (number !== requestNumber) return; // a newer request was started meanwhile
    const stats = new Map(newReport.sites.map(s => [s.id, s]));
    data = monitors.map(m => merge(m, stats.get(m.id)));
    // Your own monitors first, the newest on top.
    data = [...data.filter(d => d.own).sort((a, b) => b.id - a.id), ...data.filter(d => !d.own)];
    report = newReport;
    updated = new Date();
    failed = false;
    // New monitors get their first result within seconds, so look again soon.
    if (data.some(d => d.status === 'Pending')) lastRequest = Date.now() - REFRESH_MS + 3000;
    render();
  } catch (error) {
    if (number !== requestNumber) return;
    console.error(error);
    failed = true;
  }
  stamp();
}

function stamp() {
  const time = updated?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  $('updated').className = failed ? 'status down' : 'dim';
  $('updated').textContent = failed ? 'No connection to the server' + (time ? ' · data from ' + time : '') : 'Updated ' + time;
}

// ---------- Starred monitors (saved in this browser) ----------

function loadSet(key) {
  try { return new Set(JSON.parse(localStorage[key] || '[]')); } catch { return new Set(); }
}
const favorites = loadSet('uptimeFavorites'); // hosts of starred main websites
const unstarred = loadSet('uptimeUnstarred'); // ids of your own monitors without a star

const preferred = d => (d.own ? !unstarred.has(d.id) : favorites.has(d.host));

function pin(d, compact = false) {
  const saved = preferred(d), label = saved ? 'Remove preference' : 'Add a preference';
  return `<button class="pin" data-key="pin${compact}${d.id}" aria-pressed="${saved}" title="${label}" aria-label="${label} for ${esc(d.name)}" onclick="event.stopPropagation();togglePin(${d.id},this)"><svg viewBox="0 0 24 24" fill="${saved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l3 6.5 7 1-5 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5-5 7-1z"/></svg>${compact ? '' : '<span>' + (saved ? 'Preferred' : label) + '</span>'}</button>`;
}

function togglePin(id, button) {
  const d = data.find(d => d.id === id), on = !preferred(d);
  const y = button.getBoundingClientRect().top, fromList = button.closest('table');
  if (d.own) on ? unstarred.delete(id) : unstarred.add(id);
  else on ? favorites.add(d.host) : favorites.delete(d.host);
  try {
    localStorage.uptimeFavorites = JSON.stringify([...favorites]);
    localStorage.uptimeUnstarred = JSON.stringify([...unstarred]);
  } catch {}
  if (on) pages.prefs = 1;
  render();
  if (fromList) { // the list moved, so scroll to keep the button under the pointer
    const next = $('pin' + id).firstElementChild;
    next.focus({ preventScroll: true });
    window.scrollBy(0, next.getBoundingClientRect().top - y);
  }
}

// ---------- Pages of 10 ----------

function slice(rows, key) {
  pages[key] = Math.min(pages[key], Math.max(1, Math.ceil(rows.length / 10)));
  return rows.slice((pages[key] - 1) * 10, pages[key] * 10);
}

function pager(key, total) {
  const n = Math.ceil(total / 10), p = pages[key];
  if (n < 2) return '';
  const button = (j, text, aria) => `<button data-key="${key}${aria || j}" ${aria ? 'class="arrow"' : ''} aria-label="${aria || 'Page ' + j}" ${j === p ? 'aria-current="page"' : ''} ${j < 1 || j > n ? 'disabled' : ''} onclick="jump('${key}',${j})">${text}</button>`;
  let html = button(p - 1, '‹', 'Previous page'), prev = 0;
  for (let j = 1; j <= n; j++) {
    if (n > 10 && j !== 1 && j !== n && Math.abs(j - p) > 2) continue;
    if (j > prev + 1) html += '…';
    html += button(j, j);
    prev = j;
  }
  return `<div class="pagebar"><span class="dim" aria-live="polite">${(p - 1) * 10 + 1}–${Math.min(total, p * 10)} of ${total}</span><div class="pages">${html + button(p + 1, '›', 'Next page')}</div></div>`;
}

function jump(key, j) {
  pages[key] = j;
  render();
  $(key === 'main' ? 'content' : key).scrollIntoView({ block: 'start' });
}

// ---------- Small pieces of HTML ----------

const ms = v => (v === null ? '—' : v.toLocaleString('en') + ' <span class="dim">ms</span>');
const status = d => `<span class="status ${d.status.toLowerCase()}">${d.status}</span>`;

function uptime(d) {
  if (!d.checks) return '—';
  // Round down, so 1 failure in 100,000 checks is not shown as 100%.
  return Math.floor(100000 * (1 - d.failed / d.checks) + 1e-6) / 1000 + '%';
}

// Coloured bars: one per time slot of the report. A slot is [checks, failed, median].
function bars(d) {
  return '<div class="bars">' + d.timeline.map(([checks, failures, median]) => {
    const type = !checks ? 'none' : failures ? 'fail' : median >= SLOW_MS ? 'warn' : '';
    const title = !checks ? 'No checks' : `${checks - failures}/${checks} successful` + (median === null ? '' : ` · ${median} ms median`);
    return `<i class="${type}" title="${title}"></i>`;
  }).join('') + '</div>';
}

// An SVG line. A null value makes a gap; an undefined value is skipped without a gap.
function line(values, color, w = 125, h = 32, max, min) {
  const known = values.filter(v => v != null);
  max ??= Math.max(...known);
  min ??= Math.min(...known);
  let path = '', connected = false;
  values.forEach((v, i) => {
    if (v === undefined) return;
    if (v === null) { connected = false; return; }
    const x = i * w / (values.length - 1), y = h - 3 - (v - min) * (h - 6) / (max - min || 1);
    // "h0" is a line of zero length: it makes a point without neighbours visible.
    path += connected ? `L${x},${y}` : `M${x},${y}h0`;
    connected = true;
  });
  return `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
}

function spark(d) {
  const color = { Slow: 'var(--gold)', Down: 'var(--red)' }[d.status] || 'var(--blue)';
  // Slots without any check are normal for long intervals, so do not break the line there.
  const values = d.timeline.map(([checks, , median]) => (checks ? median : undefined));
  return `<svg class="spark" viewBox="0 0 125 32" preserveAspectRatio="none" aria-hidden="true">${line(values, color)}</svg>`;
}

// ---------- Page ----------

function render() {
  if (!report) return;
  // Remember what the visitor was doing, because the HTML below is replaced.
  const focused = document.activeElement?.dataset.key;
  const opened = document.querySelector('#details details')?.open;
  const scrolled = document.querySelector('#details .overflow')?.scrollLeft;

  $('title').textContent = showReport ? 'Reports' : 'Monitors';
  $('filters').hidden = $('prefs').hidden = showReport;
  $('mon').classList.toggle('active', !showReport);
  $('rep').classList.toggle('active', showReport);
  renderStats();

  if (showReport) {
    $('count').textContent = data.length + ' monitors';
    $('content').innerHTML = reports();
  } else {
    renderPreferences();
    renderMonitors();
  }

  const details = document.querySelector('#details details');
  if (details) {
    details.open = !!opened;
    document.querySelector('#details .overflow').scrollLeft = scrolled || 0;
  }
  if (focused) document.querySelector(`[data-key="${focused}"]`)?.focus({ preventScroll: true });
  renderDetail();
}

function renderStats() {
  const all = report.overall, down = data.some(d => d.status === 'Down');
  $('stats').innerHTML = [
    [`<span class="status ${down ? 'down' : ''}"></span> &nbsp;Monitors up`, data.filter(d => ['Up', 'Slow'].includes(d.status)).length, '/ ' + data.length],
    ['Uptime', uptime(all).replace('%', ''), all.checks ? '%' : ''],
    ['Median response', all.median_ms ?? '—', 'ms'],
    ['Failed checks', all.failed.toLocaleString('en'), '/ ' + all.checks.toLocaleString('en')],
  ].map(([label, value, unit]) => `<div class="stat">${label}<div class="value">${value} <span>${unit}</span></div></div>`).join('');
}

function renderPreferences() {
  const list = data.filter(preferred);
  // The Instagram and TikTok logos use ids. They need other names here, because the
  // same logos can also be in the table and an id must be unique on a page.
  const tileLogo = d => logo(d).replaceAll('id="ig"', 'id="igp"').replaceAll('#ig)', '#igp)').replaceAll('id="tk"', 'id="tkp"').replaceAll('#tk"', '#tkp"');
  $('prefs').innerHTML = `<h2>Your preferences <span class="dim">${list.length}</span></h2>` + (list.length
    ? '<div class="tiles">' + slice(list, 'prefs').map(d => `<div class="tile"><button class="site" data-key="tile${d.id}" onclick="detail(${d.id})">${tileLogo(d)}<div><b>${esc(d.name)}</b><small>${status(d)} · ${d.last === null ? '—' : d.last + ' ms'}</small></div></button>${pin(d, true)}</div>`).join('') + '</div>' + pager('prefs', list.length)
    : '<p>Star a website or add a monitor to see it here.</p>');
}

function renderMonitors() {
  const query = $('query').value.trim().toLowerCase(), filter = $('filter');
  const rows = data.filter(d => (d.name + ' ' + d.host).toLowerCase().includes(query) && (!filter.selectedIndex || filter.value === d.status));
  $('count').textContent = rows.length === data.length ? data.length + ' monitors' : `${rows.length} of ${data.length} monitors`;
  $('content').innerHTML = '<table><thead><tr><th>Website</th><th class="left">Status</th><th>Response</th><th class="trend">Response time</th><th class="hist">Check history</th><th>Uptime</th><th class="interval">Interval</th><th class="prefcol"><span>Preference</span></th></tr></thead><tbody>'
    + slice(rows, 'main').map(d => `<tr style="cursor:pointer" onclick="detail(${d.id})"><td><button class="site" data-key="row${d.id}">${logo(d)}<div><b>${esc(d.name)}</b><small>${esc(d.host)}</small></div></button></td><td class="left">${status(d)}</td><td class="mono">${ms(d.last)}</td><td class="trend">${spark(d)}</td><td class="hist">${bars(d)}</td><td class="mono">${uptime(d)}</td><td class="interval dim">${d.sec}s</td><td id="pin${d.id}">${pin(d)}</td></tr>`).join('')
    + '</tbody></table>' + pager('main', rows.length) + (rows.length ? '' : '<p>No matching monitors.</p>');
}

function reports() {
  const slots = report.timeline, median = slots.map(b => b.median_ms), p95 = slots.map(b => b.p95_ms);
  const top = Math.ceil(Math.max(1, ...p95) / 200) * 200;
  const time = i => new Date(report.bucket_starts[i] * 1000).toLocaleString('en-GB', { ...(period === 3 ? { weekday: 'short' } : {}), hour: '2-digit', minute: '2-digit' });
  const axis = [0, 1, 2, 3, 4, 5].map(k => Math.round(k * (slots.length - 1) / 5));
  const ranking = data.filter(d => d.median_ms !== null).sort((a, b) => b.median_ms - a.median_ms);
  const failures = data.filter(d => d.failed).sort((a, b) => b.failed - a.failed);
  return `<div class="box"><h2>Response time</h2><div class="legend"><span><span style="color:var(--blue)">●</span> Median</span><span><span style="color:var(--gold)">●</span> 95th percentile</span></div>
  <div style="display:flex;margin-top:15px"><div class="dim" style="display:flex;flex-direction:column;justify-content:space-between;width:45px">${[4, 3, 2, 1, 0].map(i => `<span>${top * i / 4}</span>`).join('')}</div><svg class="plot" viewBox="0 0 900 220" preserveAspectRatio="none" role="img" aria-label="Response times in milliseconds. The same numbers are in the table Numbers over time.">${[3, 56, 110, 164, 217].map(y => `<path d="M0 ${y}h900" stroke="#36373b" stroke-dasharray="4 4"/>`).join('')}${line(median, 'var(--blue)', 900, 220, top, 0)}${line(p95, 'var(--gold)', 900, 220, top, 0)}</svg></div><div class="axis"><span>ms</span>${axis.map(i => `<span>${time(i)}</span>`).join('')}</div></div>
  <div class="pair"><div id="rank" class="box"><h2>Median response by website</h2>${slice(ranking, 'rank').map(d => `<div class="rank"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(d.name)}</div><i style="width:${100 * d.median_ms / ranking[0].median_ms}%"></i><span>${d.median_ms} ms</span></div>`).join('') || '<p class="dim">No data yet</p>'}${pager('rank', ranking.length)}</div>
  <div class="box"><h2>Failed checks</h2>${failures.slice(0, 10).map(d => `<p class="down">${esc(d.name)} · ${d.failed} of ${d.checks} checks failed</p>`).join('') || '<p class="status">No failures in this period</p>'}${failures.length > 10 ? `<p class="dim">and ${failures.length - 10} more websites</p>` : ''}</div></div>
  <div id="details" class="box"><h2>Website details</h2><div class="overflow"><table><thead><tr>${['Website', 'Uptime', 'Checks', 'Failed', 'Average', 'Median', '95th percentile', 'Slowest'].map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>${slice(data, 'details').map(d => `<tr><td>${esc(d.name)}</td><td>${uptime(d)}</td><td>${d.checks}</td><td>${d.failed}</td>${[d.average_ms, d.median_ms, d.p95_ms, d.max_ms].map(x => `<td>${ms(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${pager('details', data.length)}
  <details><summary>Numbers over time</summary><table><thead><tr><th>Period starting</th><th>Median</th><th>95th percentile</th></tr></thead><tbody>${slots.map((b, i) => `<tr><td>${time(i)}</td><td>${ms(b.median_ms)}</td><td>${ms(b.p95_ms)}</td></tr>`).reverse().join('')}</tbody></table></details></div>`; // reverse: newest first
}

// ---------- Dialogs ----------

let openId = null; // id of the monitor whose menu is open
modal.addEventListener('close', () => { openId = null; });

function detail(id) {
  const d = data.find(d => d.id === id);
  openId = id;
  // Only the part inside #live is replaced on updates, so the buttons keep their state.
  modal.innerHTML = `<div id="live"></div><p class="down" id="problem" role="alert"></p><div class="row">${d.own ? '<button class="down" id="remove">Remove monitor</button>' : ''}<button class="right" onclick="modal.close()">Close</button></div>`;
  if (d.own) $('remove').onclick = async event => {
    event.target.disabled = true;
    try {
      await api('/api/monitors/' + id, { method: 'DELETE' });
      modal.close();
      refresh();
    } catch (error) {
      $('problem').textContent = error.message;
      event.target.disabled = false;
    }
  };
  renderDetail();
  modal.showModal();
}

// Called when the menu opens, and by render() after every update.
function renderDetail() {
  if (openId === null) return;
  const d = data.find(d => d.id === openId);
  if (!d) return modal.close(); // removed in another tab
  $('live').innerHTML = `<h2>${esc(d.name)}</h2><p>${esc(d.url)} · Every ${d.sec}s</p>${status(d)} · ${uptime(d)} uptime${d.error ? `<p class="down">${esc(d.error)}</p>` : ''}${d.blocked ? `<p class="dim">This website answers, but refuses automated checks (HTTP ${d.blocked}). It is online, so it counts as up.</p>` : ''}<p>${d.checks} checks, ${d.failed} failed</p>${bars(d)}<small>Green indicates success, amber indicates ≥${SLOW_MS} ms, red indicates failure, gray indicates no checks.</small>${[['Average', d.average_ms], ['Median', d.median_ms], ['95th percentile', d.p95_ms], ['Slowest', d.max_ms]].map(([name, value]) => `<div class="row">${name}<b>${ms(value)}</b></div>`).join('')}`;
}

$('add').onclick = () => {
  modal.innerHTML = `<form><h2>Add monitor</h2><label>Name<input required maxlength="45" placeholder="My website" id="name" pattern=".*\\S.*"></label><label>Website URL<input required type="text" inputmode="url" autocapitalize="none" spellcheck="false" id="url" placeholder="example.com"></label><label>Check every<select id="sec"><option value="30">30 seconds</option><option value="60">1 minute</option><option value="300">5 minutes</option></select></label><small>Only you see the monitors you add. They are linked to this browser by a cookie.</small><p class="down" id="problem" role="alert"></p><div class="row"><button type="button" onclick="modal.close()">Cancel</button><button class="primary" id="submit">Add monitor</button></div></form>`;
  modal.showModal();
  modal.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    $('submit').disabled = true;
    $('problem').textContent = '';
    try {
      await api('/api/monitors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: $('name').value, url: $('url').value, interval_seconds: +$('sec').value }),
      });
      pages.main = pages.prefs = 1;
      $('filter').selectedIndex = 0;
      $('query').value = '';
      showReport = false;
      modal.close();
      refresh();
    } catch (error) {
      $('problem').textContent = error.message;
      $('submit').disabled = false;
    }
  };
};

// ---------- Controls ----------

$('query').oninput = $('filter').onchange = () => { pages.main = 1; render(); };
$('mon').onclick = () => { showReport = false; render(); };
$('rep').onclick = () => { showReport = true; render(); };
[...$('range').children].forEach((button, i) => {
  button.onclick = () => {
    $('range').children[period].classList.remove('active');
    button.classList.add('active');
    period = i;
    refresh();
  };
});

$('content').textContent = 'Loading…';
setInterval(() => { if (Date.now() - lastRequest >= REFRESH_MS) refresh(); }, 1000);
refresh();
