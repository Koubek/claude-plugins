// Review Lens report UI. Every string from the model is untrusted: it reaches the page only as text nodes or
// attribute values set through setAttribute (never innerHTML, attribute names, URLs or style).
(() => {
  'use strict';

  const M = JSON.parse(document.getElementById('review-data').textContent);
  const app = document.getElementById('app');
  const arr = (x) => (Array.isArray(x) ? x : []);
  const F = arr(M.findings);

  // ---- vocabulary ----------------------------------------------------------------------------------------------
  const SEVERITIES = ['critical', 'high', 'medium', 'low'];
  const SEV_LABEL = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
  const EVIDENCE = {
    reproduced: ['Reproduced', 'The probe ran on both revisions: the base revision met the expectation and this change violated it. This is the strongest evidence.'],
    failing: ['Failing', 'The probe shows this change violating the expectation. There is no baseline run because the behavior is new.'],
    measured: ['Measured', 'The probe recorded the behavior, but there is no established expected outcome. Someone who owns this behavior has to say which result is correct.'],
    observed: ['Fails on both', 'The base revision already violated the expectation: the problem is pre-existing, not introduced by this change.'],
    'not-reproduced': ['Not reproduced', 'This change met the expectation in the probed scenario. Other scenarios may still fail.'],
    inconclusive: ['Inconclusive', 'The probe crashed, timed out or could not be set up. This is not evidence of the defect, nor of its absence.'],
    untested: ['Untested', 'No probe ran. The finding is a hypothesis based on reading the code.'],
  };
  const VERDICT = { confirmed: 'Confirmed', disputed: 'Disputed', unresolved: 'Unresolved', 'pre-existing': 'Pre-existing', intentional: 'Intentional', contested: 'Verifiers disagree', unverified: 'Not verified' };
  const OUTCOME_GROUPS = [
    ['It is real', [['confirmed', 'Confirmed defect'], ['fixed', 'Fixed'], ['accepted-risk', 'Accepted risk'], ['incorrect-severity', 'Wrong severity']]],
    ['It is not a problem', [['false-positive', 'False positive'], ['intentional', 'Intentional behavior'], ['duplicate', 'Duplicate']]],
    ['Cannot tell', [['insufficient-evidence', 'Insufficient evidence'], ['unclear-explanation', 'Unclear explanation'], ['unsure', 'Unsure']]],
  ];
  const OUTCOME_LABEL = Object.fromEntries([['open', 'Not rated'], ...OUTCOME_GROUPS.flatMap((g) => g[1])]);
  const ROLE_LABEL = { primary: 'Primary', caller: 'Caller', consumer: 'Consumer', guard: 'Guard', baseline: 'Baseline', contract: 'Contract', config: 'Config', test: 'Test', related: 'Related' };
  const STAGE_LABEL = { discovery: 'Discovery', adversarial: 'Adversarial', 'follow-up': 'Follow-up', verification: 'Verification', local: 'Local review' };
  const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex', agent: 'Agent', human: 'Human' };
  const TARGET_LABEL = { range: 'Commit range', commit: 'Single commit', staged: 'Staged changes', worktree: 'Working tree (uncommitted)' };
  const RUN_OUTCOME = { pass: ['✓', 'Met the expectation'], fail: ['✗', 'Violated the expectation'], measured: ['◆', 'Measured (no expected value)'], error: ['!', 'Did not complete'] };
  const ERROR_REASON = { timeout: 'Timed out', crash: 'Crashed', 'invalid-output': 'Invalid output', 'output-limit': 'Output limit exceeded', setup: 'Setup failed' };
  const TITLES = M.perspectiveTitles && typeof M.perspectiveTitles === 'object' ? M.perspectiveTitles : {};
  const CATEGORIES = [...Object.keys(TITLES).filter((k) => k !== 'other'), 'other'];
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICON = {
    person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4 0-7 2-7 4.5V20h14v-1.5C19 16 16 14 12 14Z',
    check: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z',
    warn: 'M1 21h22L12 2 1 21Zm12-3h-2v-2h2v2Zm0-4h-2v-4h2v4Z',
    info: 'M11 7h2v2h-2V7Zm0 4h2v6h-2v-6Zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z',
    decision: 'M12 2a7 7 0 0 0-4 12.7V17a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.3A7 7 0 0 0 12 2ZM9 21a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-1H9v1Z',
  };

  // Known-value class names only: model strings never become class names directly.
  const cls = (v, known) => (Object.prototype.hasOwnProperty.call(known, v) ? v : 'unknown');
  const sevLabel = (s) => SEV_LABEL[s] ?? String(s ?? 'Unknown');
  const evLabel = (s) => (EVIDENCE[s] ? EVIDENCE[s][0] : String(s ?? 'Unknown'));
  const catLabel = (c) => TITLES[c] ?? (c === 'other' ? 'Other' : String(c ?? ''));
  const provLabel = (p) => PROVIDER_LABEL[p] ?? String(p ?? '');
  const short = (sha) => (typeof sha === 'string' ? sha.slice(0, 8) : '—');
  const keyOf = (f, i) => (typeof f.id === 'string' && /^RL-\d{1,6}$/.test(f.id) ? f.id : `F${i + 1}`);
  const KEYS = F.map(keyOf);
  const ORDER = F.map((_, i) => i).sort((a, b) => sevRank(F[a]) - sevRank(F[b]) || a - b);
  function sevRank(f) { const r = SEVERITIES.indexOf(f.severity); return r < 0 ? 9 : r; }
  const passById = Object.fromEntries(arr(M.passes).map((p) => [p.id, p]));

  // ---- DOM helpers ---------------------------------------------------------------------------------------------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    setProps(el, props);
    add(el, kids);
    return el;
  }
  function s(tag, props, ...kids) {
    const el = document.createElementNS(SVG_NS, tag);
    setProps(el, props);
    add(el, kids);
    return el;
  }
  function setProps(el, props) {
    for (const [k, v] of Object.entries(props ?? {})) {
      if (v == null || v === false) continue;
      if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  function add(el, kids) {
    for (const k of kids.flat(Infinity)) if (k != null && k !== false && k !== '') el.append(k instanceof Node ? k : String(k));
    return el;
  }
  const icon = (name, label) => s('svg', { class: `icon icon-${name}`, viewBox: '0 0 24 24', 'aria-hidden': label ? null : 'true', role: label ? 'img' : null, 'aria-label': label ?? null },
    label ? s('title', null, label) : null, s('path', { d: ICON[name] }));
  const srOnly = (t) => h('span', { class: 'sr-only' }, t);
  const mono = (t) => h('code', { class: 'mono' }, t);
  const loc = (w) => (w && w.path ? `${w.path}${w.line ? `:${w.line}` : ''}` : '—');
  const sideLabel = (side) => (side === 'base' ? 'base revision' : 'this change');
  function fmtDate(x) {
    const d = new Date(x);
    return x && Number.isFinite(d.getTime()) ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  }
  function fmtDuration(ms) {
    if (!Number.isFinite(ms)) return '—';
    const sec = Math.round(ms / 1000);
    return sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${sec % 60} s`;
  }
  const fmtCost = (c) => (typeof c === 'number' ? `$${c.toFixed(2)}` : '—');
  const num = (n) => (Number.isFinite(n) ? String(n) : '—');
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  // ---- badges --------------------------------------------------------------------------------------------------
  const sevBadge = (sev, compact) => h('span', { class: `badge sev sev-${cls(sev, SEV_LABEL)}` },
    compact ? srOnly('Severity: ') : h('span', { class: 'badge-k' }, 'Severity'), sevLabel(sev));
  const evBadge = (st, compact) => h('span', { class: `badge ev ev-${cls(st, EVIDENCE)}`, title: compact ? `Evidence: ${evLabel(st)}` : null },
    compact ? srOnly('Evidence: ') : h('span', { class: 'badge-k' }, 'Evidence'), h('span', { class: 'ev-dot', 'aria-hidden': 'true' }), evLabel(st));
  function verdictBadge(f, compact) {
    const d = f.disposition;
    const v = arr(f.verdicts);
    const conf = v.length === 1 && v[0].confidence ? ` · ${v[0].confidence} confidence` : v.length > 1 && d !== 'contested' ? ` · ${v.length} verifiers` : '';
    return h('span', { class: `badge vd vd-${cls(d, VERDICT)}`, title: compact ? `Verification: ${VERDICT[d] ?? d}` : null },
      compact ? srOnly('Verification: ') : h('span', { class: 'badge-k' }, 'Verification'), (VERDICT[d] ?? String(d ?? 'Unknown')) + (compact ? '' : conf));
  }

  // ---- feedback state (autosaved in localStorage) --------------------------------------------------------------
  const STORE_KEY = `review-lens:feedback:${M.reviewId}`;
  const fb = { issues: {}, misses: [], dirty: false, saved: null };
  const blank = () => ({ outcome: 'open', correctedSeverity: null, duplicateOf: null, note: '' });
  const entry = (f) => fb.issues[f.id] ?? blank();
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  function cleanEntry(x, f) {
    if (!x || !Object.prototype.hasOwnProperty.call(OUTCOME_LABEL, x.outcome)) return null;
    return {
      outcome: x.outcome,
      correctedSeverity: SEVERITIES.includes(x.correctedSeverity) ? x.correctedSeverity : null,
      duplicateOf: F.some((o) => o.id === x.duplicateOf && o !== f) ? x.duplicateOf : null,
      note: text(x.note, 2000),
    };
  }
  function cleanMiss(m) {
    if (!m || !SEVERITIES.includes(m.severity)) return null;
    return { category: CATEGORIES.includes(m.category) ? m.category : 'other', severity: m.severity, location: text(m.location, 300), note: text(m.note, 2000) };
  }
  /** Keeps only entries whose finding id and case hash still match this report. */
  function adopt(issues) {
    const out = {};
    const skipped = [];
    for (const x of issues) {
      const f = F.find((o) => o.id === x?.id);
      const e = f && x.caseHash === f.caseHash ? cleanEntry(x, f) : null;
      if (e) out[f.id] = e;
      else skipped.push(text(String(x?.id ?? '?'), 24));
    }
    return { out, skipped };
  }
  function persist() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        issues: Object.entries(fb.issues).map(([id, e]) => ({ id, caseHash: F.find((f) => f.id === id)?.caseHash, ...e })),
        misses: fb.misses, dirty: fb.dirty,
      }));
      fb.saved = true;
    } catch {
      fb.saved = false;
    }
    updateStatus();
  }
  function restore() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
      if (!raw) return;
      fb.issues = adopt(arr(raw.issues)).out;
      fb.misses = arr(raw.misses).map(cleanMiss).filter(Boolean).slice(0, 500);
      fb.dirty = raw.dirty === true;
      fb.saved = true;
    } catch {
      fb.saved = false;
    }
  }
  function change(f, patch) {
    fb.issues[f.id] = { ...entry(f), ...patch };
    fb.dirty = true;
    persist();
    refreshQueue();
  }
  const ratedCount = () => F.filter((f) => entry(f).outcome !== 'open').length;
  const hasFeedback = () => fb.misses.length > 0 || Object.values(fb.issues).some((e) => e.outcome !== 'open' || e.note);

  // ---- export / import -----------------------------------------------------------------------------------------
  function exportData(sanitized) {
    const pl = M.plan ?? null;
    return {
      schema: 'review-lens/feedback-v2',
      reviewId: M.reviewId,
      exportedAt: new Date().toISOString(),
      sanitized,
      review: {
        toolVersion: M.generator?.version ?? null, profile: pl?.profile ?? null, tier: pl?.tier ?? null,
        targetKind: M.target?.kind ?? null, outcome: M.outcome?.status ?? null, changedFiles: arr(M.changedFiles).length,
        changedLines: arr(M.changedFiles).reduce((n, c) => n + (c.added ?? 0) + (c.deleted ?? 0), 0),
        title: sanitized ? null : M.title ?? null,
        passes: arr(M.passes).map((p) => ({
          kind: p.kind ?? null, provider: p.provider ?? null, model: p.model ?? null, effort: p.effort ?? null,
          ok: p.ok === true, durationMs: p.durationMs ?? null, costUsd: p.costUsd ?? null,
        })),
      },
      issues: F.map((f, n) => {
        const e = entry(f);
        return {
          id: sanitized ? `RL-${String(n + 1).padStart(2, '0')}` : f.id,
          caseHash: sanitized ? null : f.caseHash ?? null,
          title: sanitized ? null : f.title ?? null,
          severity: f.severity, category: f.category, sources: arr(f.sources), stages: arr(f.stages),
          evidence: f.status ?? null, disposition: f.disposition ?? null, attention: f.attention === true, outcome: e.outcome,
          correctedSeverity: e.outcome === 'incorrect-severity' ? e.correctedSeverity : null,
          duplicateOf: !sanitized && e.outcome === 'duplicate' ? e.duplicateOf : null,
          note: sanitized ? null : e.note,
        };
      }),
      misses: fb.misses.map((m) => ({ category: m.category, severity: m.severity, location: sanitized ? null : m.location, note: sanitized ? null : m.note })),
    };
  }
  function download(sanitized) {
    const id8 = String(M.reviewId ?? 'review').slice(0, 8).replace(/[^A-Za-z0-9-]/g, '');
    const name = `review-feedback-${id8}${sanitized ? '-sanitized' : ''}.json`;
    const url = URL.createObjectURL(new Blob([JSON.stringify(exportData(sanitized), null, 2)], { type: 'application/json' }));
    const a = h('a', { href: url, download: name, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    if (!sanitized) { fb.dirty = false; persist(); }
    toast(`Downloaded ${name}.${sanitized ? ' Titles, notes, locations and case hashes are removed.' : ''}`);
  }
  async function importFile(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch { return toast('That file is not valid JSON.', true); }
    if (data?.schema !== 'review-lens/feedback-v2') return toast('That file is not a Review Lens feedback export (feedback-v2).', true);
    if (data.sanitized === true) return toast('A sanitized export cannot be loaded: it has no ids or notes to match.', true);
    if (data.reviewId !== M.reviewId) return toast(`That feedback belongs to a different review (${text(String(data.reviewId), 8)}…).`, true);
    if (!Array.isArray(data.issues)) return toast('That file has no list of issues.', true);
    if (fb.dirty && hasFeedback() && !window.confirm('Replace your current, unexported feedback with the loaded file?')) return;
    const { out, skipped } = adopt(data.issues);
    fb.issues = out;
    fb.misses = arr(data.misses).map(cleanMiss).filter(Boolean).slice(0, 500);
    fb.dirty = false;
    persist();
    refreshQueue();
    route();
    renderMissList();
    toast(`Loaded ${plural(Object.keys(out).length, 'assessment')} and ${plural(fb.misses.length, 'missed defect')}.` +
      (skipped.length ? ` Skipped ${skipped.length} that did not match this report: ${skipped.slice(0, 10).join(', ')}${skipped.length > 10 ? '…' : ''}.` : ''), skipped.length > 0);
  }

  // ---- shell ---------------------------------------------------------------------------------------------------
  const ui = {};
  function shell() {
    ui.progress = h('span', { class: 'progress-text' });
    ui.bar = h('span', { class: 'progress-bar', 'aria-hidden': 'true' }, h('span'));
    ui.saveState = h('span', { class: 'save-state' });
    ui.missBtn = h('button', { type: 'button', class: 'btn', onclick: openMissDialog }, h('span', { class: 'long' }, 'Report a missed defect'), h('span', { class: 'shortl', 'aria-hidden': 'true' }, '+ Missed'));
    ui.file = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); } });
    ui.menu = h('details', { class: 'menu' },
      h('summary', { class: 'btn' }, h('span', { class: 'long' }, 'Export / load feedback'), h('span', { class: 'shortl' }, 'File')),
      h('div', { class: 'menu-list' },
        menuItem('Export feedback', 'JSON with your notes, to keep or reload', () => download(false)),
        menuItem('Export sanitized', 'Counts and labels only, safe to share', () => download(true)),
        menuItem('Load feedback…', 'Restore a previous export of this review', () => ui.file.click())));
    const header = h('header', { class: 'topbar' },
      h('a', { class: 'brand', href: '#overview', 'aria-label': 'Review Lens overview' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), h('span', { class: 'long' }, 'Review Lens')),
      h('span', { class: 'top-title', title: M.title ?? '' }, M.title ?? ''),
      M.demo ? h('span', { class: 'sample' }, 'Sample review') : null,
      h('div', { class: 'top-actions' },
        h('div', { class: 'progress', role: 'status' }, ui.bar, ui.progress, ui.saveState),
        ui.missBtn, ui.menu, ui.file));
    ui.queue = h('nav', { class: 'queue', 'aria-label': 'Findings' });
    ui.filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter findings' });
    ui.queueToggle = h('button', { type: 'button', class: 'queue-toggle', 'aria-expanded': 'false', 'aria-controls': 'queue-panel', onclick: () => setQueueOpen(!state.queueOpen) });
    const side = h('aside', { class: 'sidebar' }, ui.queueToggle,
      h('div', { class: 'queue-panel', id: 'queue-panel' },
        h('a', { class: 'overview-link', href: '#overview', 'data-fk': 'overview' }, 'Overview', h('span', { class: `dot out-${cls(M.outcome?.status, { complete: 1, incomplete: 1, failed: 1 })}`, 'aria-hidden': 'true' })),
        ui.filters, ui.queue,
        h('p', { class: 'keys' }, 'Keys: ', h('kbd', null, 'j'), ' / ', h('kbd', null, 'k'), ' next / previous · ', h('kbd', null, '↑'), h('kbd', null, '↓'), ' in this list')));
    ui.main = h('main', { id: 'main', tabindex: '-1' });
    ui.toast = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
    app.replaceChildren(h('a', { class: 'skip', href: '#main', onclick: (e) => { e.preventDefault(); ui.main.focus(); } }, 'Skip to content'),
      header, h('div', { class: 'layout' }, side, ui.main), missDialog(), ui.toast);
    document.addEventListener('click', (e) => { if (ui.menu.open && !ui.menu.contains(e.target)) ui.menu.open = false; });
  }
  function menuItem(label, hint, fn) {
    return h('button', { type: 'button', class: 'menu-item', onclick: () => { ui.menu.open = false; fn(); } }, h('span', null, label), h('small', null, hint));
  }
  function updateStatus() {
    if (!ui.progress) return;
    const n = ratedCount();
    ui.progress.textContent = `${n} of ${F.length} rated`;
    ui.bar.firstChild.style.width = `${F.length ? Math.round((100 * n) / F.length) : 0}%`;
    ui.saveState.textContent = fb.saved === false ? 'Could not save in this browser' : fb.dirty ? 'Saved in this browser only · not exported' : 'Saved in this browser only';
    ui.saveState.className = `save-state${fb.saved === false || fb.dirty ? ' pending' : ''}`;
    ui.missBtn.setAttribute('aria-label', `Report a missed defect (${fb.misses.length} reported)`);
  }
  let toastTimer;
  function toast(msg, warn) {
    ui.toast.textContent = msg;
    ui.toast.className = `toast show${warn ? ' warn' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.className = 'toast'; }, warn ? 9000 : 5000);
  }

  // ---- queue ---------------------------------------------------------------------------------------------------
  const state = { view: null, chip: 'all', evidence: '', open: { what: true }, queueOpen: false };
  const CHIPS = [
    ['all', 'All', () => true],
    ['attention', 'Needs you', (f) => f.attention === true || !!f.decision],
    ['unrated', 'Unrated', (f) => entry(f).outcome === 'open'],
    ...SEVERITIES.map((sv) => [`sev:${sv}`, SEV_LABEL[sv], (f) => f.severity === sv]),
  ];
  const chipPred = () => (CHIPS.find((c) => c[0] === state.chip) ?? CHIPS[0])[2];
  const visible = () => { const p = chipPred(); return ORDER.filter((i) => p(F[i]) && (!state.evidence || F[i].status === state.evidence)); };

  function renderFilters() {
    const chips = CHIPS.map(([id, label, pred]) => {
      const n = F.filter(pred).length;
      return h('button', { type: 'button', class: `chip${id.startsWith('sev:') ? ` sev-${id.slice(4)}` : ''}`, 'aria-pressed': String(state.chip === id), 'data-chip': id, disabled: n === 0 && id !== 'all' && id !== state.chip },
        label, h('span', { class: 'chip-n' }, String(n)));
    });
    const sel = h('select', { class: 'ev-select', 'aria-label': 'Filter by evidence' }, h('option', { value: '' }, 'Any evidence'),
      Object.keys(EVIDENCE).map((k) => { const n = F.filter((f) => f.status === k).length; return n ? h('option', { value: k, selected: state.evidence === k }, `${EVIDENCE[k][0]} (${n})`) : null; }));
    sel.addEventListener('change', () => { state.evidence = sel.value; refreshQueue(); });
    ui.filters.replaceChildren(...chips, sel);
  }
  function setFilter(chip, evidence) {
    state.chip = chip;
    state.evidence = evidence ?? '';
    refreshQueue();
  }
  function refreshQueue() {
    renderFilters();
    const list = visible();
    const groups = [];
    for (const sv of [...SEVERITIES, 'other']) {
      const items = list.filter((i) => (SEVERITIES.includes(F[i].severity) ? F[i].severity : 'other') === sv);
      if (!items.length) continue;
      groups.push(h('div', { class: 'q-group' }, h('h2', { class: `q-head sev-${sv}` }, sv === 'other' ? 'Other' : SEV_LABEL[sv], h('span', null, String(items.length))),
        h('ul', { role: 'list' }, items.map(queueItem))));
    }
    if (!F.length) groups.push(h('p', { class: 'q-empty' }, 'This review has no findings.'));
    else if (!list.length) groups.push(h('p', { class: 'q-empty' }, 'No findings match this filter. ', h('button', { type: 'button', class: 'linkish', onclick: () => setFilter('all') }, 'Show all')));
    ui.queue.replaceChildren(...groups);
    ui.queueToggle.replaceChildren(h('span', null, state.view == null ? `Findings (${F.length})` : `Findings · ${KEYS[state.view]} (${position()})`), h('span', { class: 'chev', 'aria-hidden': 'true' }));
    updateStatus();
  }
  function queueItem(i) {
    const f = F[i];
    const e = entry(f);
    return h('li', null, h('a', { class: `qi sev-${cls(f.severity, SEV_LABEL)}`, href: `#${KEYS[i]}`, 'data-i': i, 'data-fk': `q${i}`, 'aria-current': state.view === i ? 'true' : null },
      h('span', { class: 'qi-top' }, h('span', { class: 'qi-id' }, KEYS[i]),
        f.attention || f.decision ? h('span', { class: 'qi-attn', title: f.decision ? 'Needs your decision' : 'Needs a human look' }, icon('person'), srOnly(f.decision ? 'Needs your decision' : 'Needs a human look')) : null,
        e.outcome !== 'open' ? h('span', { class: 'qi-rated' }, icon('check'), OUTCOME_LABEL[e.outcome]) : null),
      h('span', { class: 'qi-title' }, f.title ?? ''),
      h('span', { class: 'qi-badges' }, evBadge(f.status, true), verdictBadge(f, true))));
  }
  function position() {
    const list = visible();
    const at = list.indexOf(state.view);
    return at >= 0 ? `${at + 1} of ${list.length}` : `${ORDER.indexOf(state.view) + 1} of ${F.length}`;
  }
  function neighbours() {
    let list = visible();
    if (!list.includes(state.view)) list = ORDER;
    const at = list.indexOf(state.view);
    return { prev: at > 0 ? list[at - 1] : null, next: at >= 0 && at < list.length - 1 ? list[at + 1] : null, list };
  }
  function step(d, focusQueue) {
    const list = visible().length ? visible() : ORDER;
    if (!list.length) return;
    const at = list.indexOf(state.view);
    const target = at < 0 ? list[d > 0 ? 0 : list.length - 1] : list[Math.min(list.length - 1, Math.max(0, at + d))];
    go(target);
    if (focusQueue) ui.queue.querySelector(`[data-i="${target}"]`)?.focus();
  }
  const go = (i) => { if (location.hash !== `#${KEYS[i]}`) location.hash = KEYS[i]; else route(); };
  function setQueueOpen(open) {
    state.queueOpen = open;
    ui.queueToggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('queue-open', open);
  }

  // ---- routing -------------------------------------------------------------------------------------------------
  function route() {
    const key = decodeURIComponent(location.hash.slice(1));
    const i = KEYS.indexOf(key);
    const focusKey = document.activeElement?.dataset?.fk;
    state.view = i >= 0 ? i : null;
    ui.main.replaceChildren(i >= 0 ? findingView(i) : overview());
    refreshQueue();
    ui.queue.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
    if (focusKey) document.querySelector(`[data-fk="${focusKey}"]`)?.focus({ preventScroll: true });
    if (ui.main.getBoundingClientRect().top < 0) window.scrollTo({ top: window.scrollY + ui.main.getBoundingClientRect().top - topOffset() });
    document.title = `${i >= 0 ? `${KEYS[i]} · ` : ''}${M.title ?? 'Review'} · Review Lens`;
  }
  const topOffset = () => (getComputedStyle(document.querySelector('.topbar')).position === 'sticky' ? document.querySelector('.topbar').offsetHeight : 0);

  // ---- overview ------------------------------------------------------------------------------------------------
  function overview() {
    const o = M.outcome ?? {};
    return h('div', { class: 'overview' },
      h('header', { class: 'ov-head' },
        h('p', { class: 'eyebrow' }, 'Code review report', M.demo ? h('span', { class: 'sample' }, 'Sample review') : null),
        h('h1', null, M.title ?? 'Untitled review'),
        h('p', { class: 'meta' }, `Review ${short(M.reviewId)} · generated ${fmtDate(M.generatedAt)} · Review Lens ${M.generator?.version ?? ''}`),
        intentBox()),
      outcomeBanner(o),
      o.stale ? h('section', { class: 'banner warn', 'aria-label': 'Stale target' }, icon('warn'),
        h('div', null, h('p', { class: 'banner-title' }, 'The reviewed code is no longer current'),
          h('p', null, 'The branch or working tree changed after these revisions were pinned. Findings and evidence describe the pinned revisions below, which may differ from the code you have now.'))) : null,
      decisionsSection(),
      attentionSection(),
      glanceSection(),
      carriedSection(),
      rejectedSection(),
      gapsSection(),
      scopeSection(),
      passesSection());
  }
  function intentBox() {
    const t = typeof M.intent === 'string' ? M.intent.trim() : '';
    if (!t) return null;
    const long = t.length > 260 || t.split('\n').length > 3;
    const body = h('div', { class: `intent-text${long ? ' clamp' : ''}`, id: 'intent-text' }, t);
    const btn = long ? h('button', { type: 'button', class: 'linkish', 'aria-expanded': 'false', 'aria-controls': 'intent-text', onclick: () => {
      const open = body.classList.toggle('clamp') === false;
      btn.setAttribute('aria-expanded', String(open));
      btn.textContent = open ? 'Show less' : 'Show the full intent';
    } }, 'Show the full intent') : null;
    // Only offer "show more" when the clamp actually hides text at this width.
    if (btn) requestAnimationFrame(() => { if (body.scrollHeight <= body.clientHeight + 2) { body.classList.remove('clamp'); btn.hidden = true; } });
    return h('section', { class: 'intent', 'aria-label': 'Intent' }, h('h2', { class: 'label' }, 'What the change is supposed to do'), body, btn);
  }
  function outcomeBanner(o) {
    const st = cls(o.status, { complete: 1, incomplete: 1, failed: 1 });
    const tone = { complete: 'neutral', incomplete: 'warn', failed: 'danger' }[st] ?? 'warn';
    const none = st === 'complete' && !F.length;
    return h('section', { class: `banner ${tone}`, 'aria-label': 'Review outcome' }, icon(tone === 'neutral' ? 'info' : 'warn'),
      h('div', null,
        h('p', { class: 'banner-title' }, o.headline ?? 'Outcome unknown.'),
        none && !/not proof/i.test(o.headline ?? '') ? h('p', null, 'No findings is not proof of correctness: it only means these reviewers did not report a problem.') : null,
        st === 'complete' && F.length ? h('p', null, 'All planned passes ran. That does not mean the change is correct: it means the review itself is complete.') : null,
        arr(o.reasons).length ? h('div', { class: 'banner-list' }, h('h3', null, st === 'failed' ? 'Why it failed' : 'Why it is incomplete'), h('ul', null, arr(o.reasons).map((r) => h('li', null, r)))) : null,
        arr(o.warnings).length ? h('div', { class: 'banner-list' }, h('h3', null, 'Warnings'), h('ul', null, arr(o.warnings).map((w) => h('li', null, w)))) : null));
  }
  function decisionBox(d, f, withLink) {
    return h('section', { class: 'decision', 'aria-label': 'Needs your decision' },
      h('p', { class: 'decision-k' }, icon('decision'), withLink ? h('a', { href: `#${KEYS[F.indexOf(f)]}`, class: 'decision-ref' }, `${KEYS[F.indexOf(f)]} · ${sevLabel(f.severity)} · `, f.title ?? '') : 'A human decision is needed'),
      h(withLink ? 'h3' : 'h2', { class: 'decision-q' }, d.question ?? ''),
      h('div', { class: 'decision-meta' },
        d.why ? h('div', null, h('h4', null, 'Why this matters'), h('p', null, d.why)) : null,
        d.owner ? h('div', null, h('h4', null, 'Who should decide'), h('p', null, d.owner)) : null),
      arr(d.options).length ? h('div', null, h('h4', null, 'Options'), h('ol', { class: 'options' }, arr(d.options).map((op) =>
        h('li', null, h('span', { class: 'opt-a' }, op.answer ?? ''), h('span', { class: 'opt-c' }, op.consequence ?? ''))))) : null,
      withLink ? h('a', { class: 'btn btn-quiet', href: `#${KEYS[F.indexOf(f)]}` }, 'Open the finding →') : null);
  }
  function decisionsSection() {
    const list = ORDER.filter((i) => F[i].decision);
    if (!list.length) return null;
    return h('section', { class: 'ov-sec decisions', id: 'ov-decisions' },
      h('h2', null, 'Needs your decision', h('span', { class: 'count' }, String(list.length))),
      h('p', { class: 'lede' }, 'The reviewers investigated these and cannot settle them from the code: the answer depends on a product, policy or ownership decision. No code reading needed.'),
      h('div', { class: 'decision-grid' }, list.map((i) => decisionBox(F[i].decision, F[i], true))));
  }
  function attentionWhy(f) {
    if (f.disposition === 'contested') return 'Verifiers disagree about whether this is real.';
    if (f.status === 'measured') return 'Behavior was measured, but nobody has said what the correct result is.';
    if (f.disposition === 'unresolved') return 'The verifier could not decide.';
    return 'Flagged for a human look.';
  }
  function attentionSection() {
    const list = ORDER.filter((i) => F[i].attention && !F[i].decision);
    if (!list.length) return null;
    return h('section', { class: 'ov-sec' }, h('h2', null, 'Also needs a human look', h('span', { class: 'count' }, String(list.length))),
      h('ul', { class: 'link-list' }, list.map((i) => h('li', null, h('a', { href: `#${KEYS[i]}` }, sevBadge(F[i].severity, true), h('span', { class: 'll-id' }, KEYS[i]), h('span', { class: 'll-title' }, F[i].title ?? '')),
        h('p', { class: 'muted' }, attentionWhy(F[i]))))));
  }
  function tile(n, label, onClick, extraClass) {
    return h('button', { type: 'button', class: `tile ${extraClass}`, disabled: !n, onclick: onClick, 'aria-label': `${n} ${label}: show in the list` },
      h('span', { class: 'tile-n' }, String(n)), h('span', { class: 'tile-l' }, label));
  }
  function jumpTo(chip, ev) {
    setFilter(chip, ev);
    const first = visible()[0];
    if (first != null) go(first);
  }
  function glanceSection() {
    if (!F.length) return null;
    const by = (k, v) => F.filter((f) => f[k] === v).length;
    return h('section', { class: 'ov-sec' }, h('h2', null, 'At a glance'),
      h('p', { class: 'lede' }, 'Severity (how bad if real), evidence (what was executed) and verification (what an independent reviewer concluded) are separate questions. Select a number to list those findings.'),
      h('h3', { class: 'label' }, 'Severity'),
      h('div', { class: 'tiles' }, SEVERITIES.map((sv) => tile(by('severity', sv), SEV_LABEL[sv], () => jumpTo(`sev:${sv}`), `sev-${sv}`))),
      h('h3', { class: 'label' }, 'Evidence'),
      h('div', { class: 'tiles small' }, Object.keys(EVIDENCE).map((k) => tile(by('status', k), EVIDENCE[k][0], () => jumpTo('all', k), `ev ev-${k}`))),
      h('h3', { class: 'label' }, 'Verification'),
      h('ul', { class: 'inline-stats' }, Object.keys(VERDICT).map((k) => { const n = by('disposition', k); return n ? h('li', null, h('b', null, String(n)), ` ${VERDICT[k].toLowerCase()}`) : null; })));
  }
  function carriedSection() {
    const c = arr(M.carried);
    if (!c.length) return null;
    const groups = [
      ['Fixed: the fix holds', (x) => x.recheck?.status === 'not-reproduced', 'ok'],
      ['Still present', (x) => ['reproduced', 'observed', 'failing', 'measured'].includes(x.recheck?.status), 'bad'],
      ['Recheck inconclusive', (x) => x.recheck && !['not-reproduced', 'reproduced', 'observed', 'failing', 'measured'].includes(x.recheck.status), 'unk'],
      ['Not rechecked', (x) => !x.recheck, 'unk'],
    ];
    return h('section', { class: 'ov-sec', id: 'ov-carried' }, h('h2', null, 'Since the previous review', h('span', { class: 'count' }, String(c.length))),
      h('p', { class: 'lede' }, 'Findings from a review of an earlier revision, re-checked by re-running their probes against this one.'),
      groups.map(([title, pred, tone]) => {
        const items = c.filter(pred);
        return items.length ? h('div', { class: `carried carried-${tone}` }, h('h3', null, title, ` (${items.length})`),
          h('ul', { class: 'rows' }, items.map((x) => h('li', null,
            h('div', { class: 'row-main' }, sevBadge(x.severity, true), h('span', { class: 'll-id' }, x.id ?? ''), h('span', null, x.title ?? '')),
            h('div', { class: 'row-sub' }, mono(loc(x.where)), ` · was ${evLabel(x.previousStatus).toLowerCase()} in review ${short(x.fromReview)}`,
              x.recheck ? h('span', null, ' · now: ', x.recheck.summary ?? evLabel(x.recheck.status)) : h('span', null, x.probeName ? ' · probe not re-run yet' : ' · no probe to re-run')))))) : null;
      }));
  }
  function rejectedSection() {
    const r = arr(M.rejected);
    if (!r.length) return null;
    return h('section', { class: 'ov-sec', id: 'ov-rejected' }, h('h2', null, 'Candidates that could not be anchored', h('span', { class: 'count' }, String(r.length))),
      h('p', { class: 'lede' }, 'A reviewer reported these, but their location does not exist at the pinned revision, so they could not be verified. They may still be real: give the severe ones a manual look.'),
      h('ul', { class: 'rows' }, r.map((x) => h('li', null,
        h('div', { class: 'row-main' }, sevBadge(x.severity, true), h('span', null, x.title ?? '')),
        h('div', { class: 'row-sub' }, mono(loc(x)), ` · from ${x.pass ?? '?'}${passById[x.pass] ? ` (${provLabel(passById[x.pass].provider)})` : ''} · `, h('span', null, x.reason ?? ''))))));
  }
  function gapsSection() {
    const g = arr(M.gaps);
    if (!g.length) return null;
    return h('section', { class: 'ov-sec', id: 'ov-gaps' }, h('h2', null, 'What the review could not cover'),
      h('ul', { class: 'bullets' }, g.map((x) => h('li', null, x))));
  }
  function shaRow(label, sha, ref) {
    if (!sha) return null;
    return [h('dt', null, label), h('dd', null, h('code', { class: 'mono sha', title: sha }, short(sha)), ref ? h('span', { class: 'ref' }, ref) : null,
      h('button', { type: 'button', class: 'copy', 'aria-label': `Copy full ${label.toLowerCase()} SHA`, onclick: () => copy(sha) }, 'Copy'))];
  }
  function copy(value) {
    const fallback = () => window.prompt('Copy the full SHA:', value);
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(value).then(() => toast('Copied the full SHA.'), fallback);
    else fallback();
  }
  function scopeSection() {
    const t = M.target ?? {};
    const pl = M.plan;
    const files = arr(M.changedFiles);
    const plus = files.reduce((n, c) => n + (c.added ?? 0), 0);
    const minus = files.reduce((n, c) => n + (c.deleted ?? 0), 0);
    const req = pl?.requires;
    return h('section', { class: 'ov-sec', id: 'ov-scope' }, h('h2', null, 'What was reviewed'),
      h('div', { class: 'two-col' },
        h('div', { class: 'card' }, h('h3', null, 'Revisions'),
          h('dl', { class: 'kv' }, h('dt', null, 'Kind'), h('dd', null, TARGET_LABEL[t.kind] ?? String(t.kind ?? '—')),
            shaRow('Base', t.base, t.baseRef), shaRow('Head', t.head, t.headRef), shaRow('Tree', t.tree),
            h('dt', null, 'Pinned'), h('dd', null, fmtDate(t.pinnedAt)))),
        h('div', { class: 'card' }, h('h3', null, 'Risk and coverage'),
          pl ? [
            h('dl', { class: 'kv' }, h('dt', null, 'Profile'), h('dd', null, String(pl.profile ?? '—'), pl.tier ? ` · tier ${pl.tier}` : ''),
              pl.stats ? [h('dt', null, 'Size'), h('dd', null, `${plural(pl.stats.files ?? 0, 'file')}, ${plural(pl.stats.lines ?? 0, 'line')}`)] : null,
              req ? [h('dt', null, 'Required'), h('dd', null, [`${plural(req.discovery ?? 0, 'discovery pass', 'discovery passes')}`, req.adversarial ? 'adversarial pass' : null, req.followUp ? 'follow-up pass' : null,
                req.verify && req.verify !== 'none' ? `verification of ${req.verify === 'all' ? 'all findings' : req.verify === 'high' ? 'high and critical findings' : req.verify}` : null].filter(Boolean).join(' · '))] : null),
            arr(pl.reasons).length ? [h('h4', null, 'Why this profile'), h('ul', { class: 'bullets' }, arr(pl.reasons).map((r) => h('li', null, r)))] : null,
            arr(pl.perspectives).length ? [h('h4', null, 'Perspectives checked'), h('ul', { class: 'chips-static' }, arr(pl.perspectives).map((p) => h('li', null, catLabel(p))))] : null,
            arr(pl.areas).length ? [h('h4', null, 'Areas'), h('ul', { class: 'areas' }, arr(pl.areas).map((a) => h('li', null, h('details', null, h('summary', null, h('b', null, a.name ?? ''), ` · ${plural(arr(a.files).length, 'file')}`),
              h('ul', { class: 'file-list' }, arr(a.files).map((p) => h('li', null, mono(p))))))))] : null,
          ] : h('p', { class: 'muted' }, 'No review plan was recorded, so the quick-profile minimum applies.'))),
      files.length ? h('details', { class: 'card files' }, h('summary', null, h('span', null, `${plural(files.length, 'changed file')}`), h('span', { class: 'plus' }, `+${plus}`), h('span', { class: 'minus' }, `−${minus}`)),
        h('ul', { class: 'file-list' }, files.map((c) => h('li', null, mono(c.path ?? ''),
          c.added == null && c.deleted == null ? h('span', { class: 'muted' }, 'binary') : [h('span', { class: 'plus' }, `+${c.added ?? 0}`), h('span', { class: 'minus' }, `−${c.deleted ?? 0}`)])))) : null);
  }
  function passesSection() {
    const passes = arr(M.passes);
    const prov = M.stats?.providers ?? {};
    return h('section', { class: 'ov-sec', id: 'ov-passes' }, h('h2', null, 'Who reviewed'),
      Object.keys(prov).length ? h('ul', { class: 'providers' }, Object.entries(prov).map(([name, p]) => h('li', { class: 'card' },
        h('h3', null, provLabel(name)),
        h('p', null, `${plural(p.passes ?? 0, 'pass', 'passes')}`, p.failed ? h('span', { class: 'bad' }, ` · ${p.failed} failed`) : null),
        h('p', null, `${plural(p.findings ?? 0, 'finding')} · `, h('b', null, String(p.unique ?? 0)), ` found only by ${provLabel(name)}`),
        p.costUsd ? h('p', { class: 'muted' }, fmtCost(p.costUsd)) : null))) : null,
      passes.length ? h('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Review passes' }, h('table', { class: 'passes' },
        h('thead', null, h('tr', null, ['Pass', 'Reviewer', 'Stage', 'Result', 'Time', 'Cost', 'Returned', 'New', 'Merged', 'Rejected'].map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', null, passes.map((p) => h('tr', { class: p.ok ? null : 'failed' },
          h('td', null, mono(p.id ?? '')),
          h('td', null, h('b', null, provLabel(p.provider)), p.model ? h('div', { class: 'muted small' }, p.model, p.effort ? ` · ${p.effort}` : '') : null),
          h('td', null, STAGE_LABEL[p.kind] ?? String(p.kind ?? ''), p.area ? h('div', { class: 'muted small' }, `area ${p.area}`) : null),
          h('td', null, p.ok ? h('span', { class: 'ok' }, '✓ Completed') : [h('span', { class: 'bad' }, '✗ Failed'), p.error ? h('div', { class: 'small err' }, p.error) : null]),
          h('td', { class: 'n' }, fmtDuration(p.durationMs)), h('td', { class: 'n' }, fmtCost(p.costUsd)),
          ['returned', 'accepted', 'merged', 'rejected'].map((k) => h('td', { class: 'n' }, num(p[k]))))))))
        : h('p', { class: 'muted' }, 'No review passes were recorded.'));
  }

  // ---- finding view --------------------------------------------------------------------------------------------
  function findingView(i) {
    const f = F[i];
    return h('div', { class: 'finding-view' }, navBar(i),
      h('div', { class: 'finding-grid' },
        h('article', { class: 'finding', 'aria-labelledby': 'f-title' },
          levelOne(f),
          section('what', 'What happens', `${plural(arr(f.flow).length, 'step')}${f.sequence ? ' · sequence diagram' : ''}`, whatHappens(f)),
          section('code', 'Code', `${plural(arr(f.code).length, 'excerpt')} · ${loc(f.where)}`, codeSection(f)),
          section('evidence', 'Evidence', evidenceHint(f), evidenceSection(f)),
          section('verify', 'Verification and reviewers', verifyHint(f), verifySection(f)),
          resolution(f)),
        feedbackPanel(f, i)));
  }
  function navBar(i) {
    const { prev, next } = neighbours();
    return h('div', { class: 'fnav' },
      h('button', { type: 'button', class: 'btn', 'data-fk': 'prev', disabled: prev == null, onclick: () => go(prev), 'aria-label': 'Previous finding' }, '← ', h('span', { class: 'long' }, 'Previous')),
      h('p', { class: 'fnav-pos' }, h('b', null, KEYS[i]), ` · ${position()}`, state.chip !== 'all' || state.evidence ? h('span', { class: 'muted' }, ' (filtered)') : null,
        h('button', { type: 'button', class: 'linkish jump-rate', onclick: () => { const p = ui.main.querySelector('.feedback'); p.scrollIntoView({ block: 'start' }); p.querySelector('input')?.focus({ preventScroll: true }); } }, 'Rate it ↓')),
      h('button', { type: 'button', class: 'btn', 'data-fk': 'next', disabled: next == null, onclick: () => go(next), 'aria-label': 'Next finding' }, h('span', { class: 'long' }, 'Next'), ' →'));
  }
  function levelOne(f) {
    const merged = arr(f.mergedFrom);
    return h('header', { class: 'f-head' },
      h('p', { class: 'eyebrow' }, `${f.id ?? ''} · ${catLabel(f.category)}`),
      h('h1', { id: 'f-title', class: 'f-title' }, f.title ?? ''),
      h('div', { class: 'badges' }, sevBadge(f.severity), evBadge(f.status), verdictBadge(f),
        f.singleSource ? h('span', { class: 'badge plain', title: 'Only one reviewer reported this. That is informative, not a reason to dismiss it.' }, `Found only by ${provLabel(arr(f.sources)[0])}`) : null,
        merged.length ? h('span', { class: 'badge plain' }, `Also reported as ${plural(merged.length, 'other candidate')}`) : null),
      f.impact ? h('p', { class: 'impact' }, f.impact) : null,
      f.decision ? decisionBox(f.decision, f, false) : null,
      h('p', { class: `ev-line ev-${cls(f.status, EVIDENCE)}` }, h('span', { class: 'ev-dot', 'aria-hidden': 'true' }), h('b', null, 'Evidence: '), f.evidenceSummary ?? evLabel(f.status)),
      f.where?.path ? h('p', { class: 'where' }, 'Where: ', mono(loc(f.where)), ` (${sideLabel(f.where.side)})`) : null);
  }
  function section(key, title, hint, body) {
    return h('details', { class: 'sec', 'data-key': key, open: state.open[key] === true },
      h('summary', null, h('h2', null, title), hint ? h('span', { class: 'hint' }, hint) : null), h('div', { class: 'sec-body' }, body));
  }
  function whatHappens(f) {
    const pre = arr(f.preconditions);
    return [
      pre.length ? [h('h3', { class: 'label' }, 'When'), h('ul', { class: 'bullets' }, pre.map((p) => h('li', null, p)))] : null,
      arr(f.flow).length ? [h('h3', { class: 'label' }, 'Then'), h('ol', { class: 'timeline' }, arr(f.flow).map((x) => h('li', null, h('span', null, x))))] : null,
      f.sequence && arr(f.sequence.steps).length ? [h('h3', { class: 'label' }, 'Who talks to whom'), sequenceDiagram(f.sequence)] : null,
      h('div', { class: 'compare' },
        h('div', { class: 'cmp expected' }, h('h3', null, 'Expected'), h('p', null, f.expected ?? '—')),
        h('div', { class: 'cmp actual' }, h('h3', null, 'Actual'), h('p', null, f.actual ?? '—'))),
    ];
  }

  // A sequence diagram drawn from the model with SVG text nodes; labels wrap to two lines and keep their full text in <title>.
  function sequenceDiagram(seq) {
    const steps = arr(seq.steps);
    const actors = arr(seq.actors).map(String);
    for (const st of steps) for (const a of [st.from, st.to]) if (!actors.includes(String(a))) actors.push(String(a));
    // Columns fit typical labels (75th percentile) so phones see more participants; longer labels wrap to three lines.
    const lens = steps.map((st) => String(st.label ?? '').length + 3).sort((a, b) => a - b);
    const col = Math.max(140, Math.min(210, Math.round((lens[Math.floor(lens.length * 0.75)] ?? 12) * 4.2)));
    const CH = 6.6;
    const pad = 12;
    const x = (a) => pad + col * actors.indexOf(String(a)) + col / 2;
    const rows = steps.map((st, n) => {
      const self = x(st.from) === x(st.to);
      const label = `${n + 1}. ${st.label ?? ''}`;
      return { st, label, self, lines: wrap(label, Math.floor((self ? col - 50 : Math.abs(x(st.to) - x(st.from)) - 12) / CH)) };
    });
    let y = 56;
    for (const r of rows) { y += 22 + 14 * r.lines.length; r.y = y; }
    const W = pad * 2 + col * actors.length;
    const H = y + 28;
    const svg = s('svg', { class: 'seq', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `Sequence diagram with ${plural(actors.length, 'participant')} and ${plural(steps.length, 'step')}` },
      s('defs', null, s('marker', { id: 'seq-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' }, s('path', { d: 'M0 0L10 5L0 10z', class: 'seq-head' }))));
    actors.forEach((a) => {
      const cx = x(a);
      svg.append(s('line', { x1: cx, y1: 44, x2: cx, y2: H - 8, class: 'seq-life' }),
        s('rect', { x: cx - col / 2 + 8, y: 8, width: col - 16, height: 34, rx: 7, class: 'seq-actor' }),
        s('text', { x: cx, y: 30, 'text-anchor': 'middle', class: 'seq-actor-t' }, s('title', null, a), clip(a, Math.floor((col - 28) / 7.2))));
    });
    rows.forEach((r, n) => {
      const x1 = x(r.st.from);
      const x2 = x(r.st.to);
      const tx = r.self ? x1 + 42 : (x1 + x2) / 2;
      const ty = r.y - (r.self ? 10 : 8) - (r.lines.length - 1) * 14;
      svg.append(r.self
        ? s('path', { d: `M${x1} ${r.y - 14} h34 v16 h-30`, class: 'seq-msg', 'marker-end': 'url(#seq-arrow)' })
        : s('line', { x1, y1: r.y, x2: x2 + (x2 > x1 ? -2 : 2), y2: r.y, class: `seq-msg${n === rows.length - 1 ? ' last' : ''}`, 'marker-end': 'url(#seq-arrow)' }),
      s('text', { x: tx, y: r.self ? ty - 4 : ty, 'text-anchor': r.self ? 'start' : 'middle', class: 'seq-label' }, s('title', null, r.label), r.lines.map((l, k) => s('tspan', { x: tx, dy: k ? 14 : 0 }, l))));
    });
    return [h('div', { class: 'seq-wrap', tabindex: '0', role: 'region', 'aria-label': 'Sequence diagram' }, svg,
      h('ol', { class: 'sr-only' }, steps.map((st) => h('li', null, `${st.from} to ${st.to}: ${st.label ?? ''}`)))),
    h('p', { class: `seq-hint muted small${W > 640 ? ' wide' : ''}` }, 'Scroll sideways to see every participant. The numbered steps above tell the same story in words.')];
  }
  const clip = (t, n) => (t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t);
  function wrap(t, n) {
    const words = String(t).split(/\s+/);
    const lines = [''];
    for (const w of words) {
      const cur = lines[lines.length - 1];
      if (!cur || (cur + ' ' + w).length <= n) lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
      else lines.push(w);
    }
    return lines.length > 3 ? [lines[0], lines[1], clip(lines.slice(2).join(' '), n)] : lines.map((l) => clip(l, n));
  }

  // ---- code ----------------------------------------------------------------------------------------------------
  function codeBlock(x, label) {
    if (x.error || !Array.isArray(x.lines)) return h('p', { class: 'notice warn' }, `Excerpt unavailable for ${loc(x)}: ${x.error ?? 'no lines'}.`);
    const start = Number.isFinite(x.start) ? x.start : 1;
    return h('pre', { class: 'code', tabindex: '0', 'aria-label': label },
      h('code', null, x.lines.map((l, n) => {
        const no = start + n;
        const hit = no === x.line;
        return h('span', { class: `cl${hit ? ' hl' : ''}` }, h('span', { class: 'ln', 'aria-hidden': 'true' }, String(no)), hit ? srOnly('Flagged line: ') : null, h('span', { class: 'lc' }, String(l ?? '') || ' '), '\n');
      })));
  }
  function excerptHead(x) {
    return h('div', { class: 'x-head' }, h('span', { class: `role role-${cls(x.role, ROLE_LABEL)}` }, ROLE_LABEL[x.role] ?? String(x.role ?? '')),
      mono(loc(x)), h('span', { class: `side side-${x.side === 'base' ? 'base' : 'head'}` }, x.side === 'base' ? 'Base revision' : 'This change'));
  }
  function codeSection(f) {
    const xs = arr(f.code);
    if (!xs.length) return h('p', { class: 'muted' }, 'No code excerpts were recorded.');
    const primary = xs[0];
    const baseTwin = xs.find((x, n) => n > 0 && x.side === 'base' && x.path === primary.path && primary.side !== 'base' && !x.error);
    const panels = xs.map((x, n) => {
      const body = n === 0 && baseTwin && !primary.error
        ? h('div', { class: 'split' }, h('div', null, excerptHead(x), codeBlock(x, `${loc(x)}, this change`)), h('div', null, excerptHead(baseTwin), codeBlock(baseTwin, `${loc(baseTwin)}, base revision`)))
        : [excerptHead(x), codeBlock(x, `${loc(x)}, ${sideLabel(x.side)}`)];
      return h('div', { class: 'tabpanel', role: 'tabpanel', id: `x-panel-${n}`, 'aria-labelledby': `x-tab-${n}`, hidden: n !== 0 }, body,
        x.note ? h('p', { class: 'x-note' }, x.note) : null, n === 0 && baseTwin?.note ? h('p', { class: 'x-note' }, h('b', null, 'Base revision: '), baseTwin.note) : null);
    });
    if (xs.length === 1) return panels[0];
    const tabs = xs.map((x, n) => h('button', { type: 'button', role: 'tab', id: `x-tab-${n}`, 'aria-controls': `x-panel-${n}`, 'aria-selected': String(n === 0), tabindex: n === 0 ? '0' : '-1', class: `tab${x.side === 'base' ? ' is-base' : ''}${x.error ? ' is-error' : ''}` },
      h('span', { class: 'tab-role' }, ROLE_LABEL[x.role] ?? String(x.role ?? '')), h('span', { class: 'tab-loc' }, `${String(x.path ?? '').split('/').pop()}:${x.line ?? ''}`),
      x.side === 'base' ? h('span', { class: 'tab-base' }, 'base') : null));
    const list = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Code excerpts' }, tabs);
    const pick = (n) => {
      tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === n)); t.tabIndex = k === n ? 0 : -1; panels[k].hidden = k !== n; });
      tabs[n].focus();
    };
    list.addEventListener('click', (e) => { const t = e.target.closest('[role=tab]'); if (t) pick(tabs.indexOf(t)); });
    list.addEventListener('keydown', (e) => {
      const at = tabs.indexOf(document.activeElement);
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (d && at >= 0) { e.preventDefault(); pick((at + d + tabs.length) % tabs.length); }
    });
    return [list, panels];
  }

  // ---- evidence ------------------------------------------------------------------------------------------------
  function evidenceHint(f) {
    const e = f.evidence;
    return `${evLabel(f.status)}${e?.adapter ? ` · ${e.adapter}` : ''}${f.evidenceState === 'stale' ? ' · stale receipt ignored' : f.evidenceState === 'invalid' ? ' · invalid receipt' : ''}`;
  }
  function runCard(title, rev, o, note) {
    if (!o) return h('div', { class: 'run run-none' }, h('h4', null, title), h('p', { class: 'muted' }, note));
    const [glyph, label] = RUN_OUTCOME[o.outcome] ?? ['?', String(o.outcome ?? 'Unknown')];
    return h('div', { class: `run run-${cls(o.outcome, RUN_OUTCOME)}` },
      h('h4', null, title, rev ? h('code', { class: 'mono sha', title: rev }, short(rev)) : null),
      h('p', { class: 'run-outcome' }, h('span', { class: 'glyph', 'aria-hidden': 'true' }, glyph), label),
      h('dl', { class: 'kv tight' },
        h('dt', null, 'Expected'), h('dd', null, o.expected ?? h('span', { class: 'muted' }, 'none set')),
        h('dt', null, 'Actual'), h('dd', null, o.actual ?? h('span', { class: 'muted' }, 'no result')),
        o.detail ? [h('dt', null, 'Detail'), h('dd', null, o.detail)] : null,
        o.exitCode != null ? [h('dt', null, 'Exit code'), h('dd', null, String(o.exitCode))] : null),
      o.outcome === 'error' ? h('div', { class: 'run-err' }, h('p', null, h('b', null, ERROR_REASON[o.reason] ?? String(o.reason ?? 'Error')), '. This run is not evidence either way.'),
        o.stderrTail ? h('pre', { class: 'stderr', tabindex: '0', 'aria-label': 'Error output' }, o.stderrTail) : null) : null,
      arr(o.controls).length ? h('div', { class: 'controls' }, h('h5', null, 'Controls (should behave the same on every revision)'),
        h('ul', null, arr(o.controls).map((c) => h('li', { class: c.outcome === 'pass' ? 'c-pass' : 'c-fail' },
          h('span', { class: 'glyph', 'aria-hidden': 'true' }, c.outcome === 'pass' ? '✓' : '✗'), srOnly(c.outcome === 'pass' ? 'Passed: ' : 'Failed: '),
          h('span', null, c.name ?? ''), h('span', { class: 'muted' }, ` — expected ${c.expected ?? '—'}, got ${c.actual ?? '—'}`))))) : null);
  }
  function evidenceSection(f) {
    const e = f.evidence;
    const st = f.status;
    const out = [h('p', { class: 'explain' }, h('b', null, `${evLabel(st)}. `), EVIDENCE[st]?.[1] ?? '')];
    if (f.evidenceState === 'stale') out.push(h('p', { class: 'notice warn' }, icon('warn'), 'A receipt exists but it is stale: it was captured for a different revision or an earlier version of this finding, so it is ignored. It is shown below for reference only.'));
    if (f.evidenceState === 'invalid') out.push(h('p', { class: 'notice warn' }, icon('warn'), 'The evidence file could not be validated and is ignored.', f.evidenceError ? ` (${f.evidenceError})` : ''));
    if (!e || f.evidenceState !== 'current') {
      out.push(h('div', { class: 'hypothesis' }, h('h3', null, 'Proposed reproduction'), h('p', { class: 'muted' }, 'A hypothesis: this test has not been run.'), h('p', null, f.test ?? 'No test was proposed.')));
    }
    if (e) {
      out.push(h('div', { class: `runs${f.evidenceState !== 'current' ? ' is-stale' : ''}` },
        runCard('Base revision', e.base, e.baseline, st === 'failing' ? 'Not run: the behavior is new, so there is no baseline to compare with.' : 'Not run.'),
        runCard('This change', e.head, e.candidate, 'Not run.'),
        e.fixedRun ? runCard('Fixed revision', e.fixed, e.fixedRun) : null));
      out.push(h('dl', { class: 'kv meta-grid' },
        h('dt', null, 'Probe'), h('dd', null, e.probeName ?? '—'),
        h('dt', null, 'Runtime'), h('dd', null, `${e.runtime ?? '—'}${e.adapter ? ` (adapter ${e.adapter})` : ''}`),
        h('dt', null, 'Captured'), h('dd', null, fmtDate(e.capturedAt)),
        h('dt', null, 'Probe SHA-256'), h('dd', null, h('code', { class: 'mono hash' }, e.probeSha256 ?? '—'))));
    }
    if (typeof f.probe === 'string' && f.probe) {
      out.push(h('details', { class: 'probe' }, h('summary', null, `Probe source${e?.probeName ? ` (${e.probeName})` : ''}`),
        h('pre', { class: 'code probe-src', tabindex: '0', 'aria-label': 'Probe source' }, h('code', null, f.probe))));
    }
    return out;
  }

  // ---- verification --------------------------------------------------------------------------------------------
  function verifyHint(f) {
    const v = arr(f.verdicts);
    return v.length ? `${plural(v.length, 'verdict')} · ${(VERDICT[f.disposition] ?? f.disposition ?? '').toLowerCase()}` : 'not verified';
  }
  function verifySection(f) {
    const v = arr(f.verdicts);
    const merged = arr(f.mergedFrom);
    return [
      f.disposition === 'contested' ? h('p', { class: 'notice contested' }, icon('warn'), h('span', null, h('b', null, 'Verifiers disagree. '), 'Read each reason below; deciding between them is a judgment call for you.')) : null,
      v.length ? h('ul', { class: 'verdicts' }, v.map((x) => h('li', { class: `verdict vd-${cls(x.verdict, VERDICT)}` },
        h('div', { class: 'verdict-head' }, h('b', null, provLabel(x.by)), x.pass ? h('span', { class: 'muted' }, ` (${x.pass})`) : null,
          h('span', { class: `badge vd vd-${cls(x.verdict, VERDICT)}` }, VERDICT[x.verdict] ?? String(x.verdict ?? '')),
          x.confidence ? h('span', { class: 'muted' }, `${x.confidence} confidence`) : null),
        h('p', null, x.reason ?? ''),
        arr(x.evidence).length ? h('ul', { class: 'ev-locs' }, arr(x.evidence).map((l) => h('li', null, mono(loc(l)), ` (${sideLabel(l.side)})`, l.note ? h('span', { class: 'muted' }, ` — ${l.note}`) : null))) : null,
        x.suggestedSeverity ? h('p', { class: 'muted' }, `Suggests severity: ${sevLabel(x.suggestedSeverity)}`) : null)))
        : h('p', { class: 'muted' }, 'No independent verifier has checked this finding yet.'),
      f.staleVerdicts ? h('p', { class: 'notice' }, icon('info'), `${plural(f.staleVerdicts, 'earlier verdict')} judged a different version of this finding and ${f.staleVerdicts === 1 ? 'is' : 'are'} not counted.`) : null,
      h('h3', { class: 'label' }, 'Who found it'),
      h('dl', { class: 'kv' },
        h('dt', null, 'Reviewers'), h('dd', null, arr(f.sources).map(provLabel).join(', ') || '—'),
        h('dt', null, 'Stages'), h('dd', null, arr(f.stages).map((x) => STAGE_LABEL[x] ?? x).join(', ') || '—'),
        h('dt', null, 'Passes'), h('dd', null, arr(f.foundIn).map((id) => { const p = passById[id]; return p ? `${id} (${provLabel(p.provider)}${p.model ? ` ${p.model}` : ''}, ${STAGE_LABEL[p.kind] ?? p.kind})` : String(id); }).join(' · ') || '—'),
        f.confidence ? [h('dt', null, 'Reviewer confidence'), h('dd', null, String(f.confidence))] : null),
      f.singleSource ? h('p', { class: 'muted' }, 'Found by only one reviewer. That is informative, not a reason to dismiss it: different reviewers notice different things.') : null,
      merged.length ? [h('h3', { class: 'label' }, 'Also reported as'), h('ul', { class: 'rows' }, merged.map((m) => h('li', null,
        h('div', { class: 'row-main' }, h('span', { class: 'll-id' }, m.id ?? ''), h('span', null, m.title ?? '')),
        h('div', { class: 'row-sub' }, `by ${arr(m.sources).map(provLabel).join(', ') || '?'} · `, mono(loc(m.where))))))] : null,
    ];
  }
  function resolution(f) {
    const gaps = arr(M.gaps).length;
    return h('section', { class: 'resolution', 'aria-label': 'Resolution' },
      h('div', { class: 'res-box fix' }, h('h2', null, 'Suggested resolution'), h('p', null, f.fix ?? 'No fix was suggested.')),
      h('div', { class: 'res-box unsure' }, h('h2', null, 'What remains uncertain'), h('p', null, f.uncertainty ?? 'Nothing specific was noted for this finding.'),
        gaps ? h('p', { class: 'muted' }, `The review as a whole also has ${plural(gaps, 'coverage gap')}. `, h('button', { type: 'button', class: 'linkish', onclick: () => showOverviewSection('ov-gaps') }, 'See what was not covered')) : null));
  }
  function showOverviewSection(id) {
    location.hash = 'overview';
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
  }

  // ---- feedback panel ------------------------------------------------------------------------------------------
  function feedbackPanel(f, i) {
    const e = entry(f);
    const others = ORDER.filter((k) => k !== i);
    const dup = h('select', { 'aria-label': 'Duplicate of which finding' }, h('option', { value: '' }, 'Choose the finding…'),
      others.map((k) => h('option', { value: F[k].id, selected: e.duplicateOf === F[k].id }, `${KEYS[k]} · ${clip(String(F[k].title ?? ''), 70)}`)));
    const sev = h('select', { 'aria-label': 'Correct severity' }, h('option', { value: '' }, 'Choose…'),
      SEVERITIES.map((sv) => h('option', { value: sv, selected: e.correctedSeverity === sv, disabled: sv === f.severity }, SEV_LABEL[sv] + (sv === f.severity ? ' (current)' : ''))));
    const dupBox = h('label', { class: 'picker', hidden: e.outcome !== 'duplicate' }, h('span', null, 'Duplicate of'), dup);
    const sevBox = h('label', { class: 'picker', hidden: e.outcome !== 'incorrect-severity' }, h('span', null, 'Correct severity'), sev);
    const note = h('textarea', { rows: '4', maxlength: '2000', placeholder: 'Why? What did you check? (optional)', id: 'fb-note' });
    note.value = e.note;
    const counter = h('span', { class: 'counter', 'aria-live': 'off' }, `${e.note.length} / 2000`);
    const clear = h('button', { type: 'button', class: 'linkish', hidden: e.outcome === 'open' }, 'Clear rating');
    const groups = OUTCOME_GROUPS.map(([title, opts]) => h('fieldset', { class: 'fb-group' }, h('legend', null, title),
      opts.map(([value, label]) => h('label', { class: 'opt' }, h('input', { type: 'radio', name: 'fb-outcome', value, checked: e.outcome === value }), h('span', null, label)))));
    const panel = h('aside', { class: 'feedback', 'aria-label': 'Your assessment' },
      h('h2', null, 'Your assessment'),
      h('p', { class: 'muted small' }, `What is ${KEYS[i]}, in your judgment? Saved in this browser only, until you export.`),
      groups, dupBox, sevBox,
      h('label', { class: 'note', for: 'fb-note' }, 'Note'), note, h('div', { class: 'note-foot' }, counter, clear));
    panel.addEventListener('change', (ev) => {
      const t = ev.target;
      if (t.name === 'fb-outcome') {
        change(f, { outcome: t.value });
        dupBox.hidden = t.value !== 'duplicate';
        sevBox.hidden = t.value !== 'incorrect-severity';
        clear.hidden = false;
      } else if (t === dup) change(f, { duplicateOf: dup.value || null });
      else if (t === sev) change(f, { correctedSeverity: sev.value || null });
    });
    note.addEventListener('input', () => { counter.textContent = `${note.value.length} / 2000`; change(f, { note: note.value.slice(0, 2000) }); });
    clear.addEventListener('click', () => {
      change(f, { outcome: 'open', duplicateOf: null, correctedSeverity: null });
      for (const r of panel.querySelectorAll('input[type=radio]')) r.checked = false;
      dupBox.hidden = sevBox.hidden = clear.hidden = true;
    });
    return panel;
  }

  // ---- missed-defect dialog ------------------------------------------------------------------------------------
  function missDialog() {
    const cat = h('select', { id: 'miss-cat' }, CATEGORIES.map((c) => h('option', { value: c }, catLabel(c))));
    const sev = h('select', { id: 'miss-sev' }, h('option', { value: '' }, 'Choose…'), SEVERITIES.map((sv) => h('option', { value: sv }, SEV_LABEL[sv])));
    const where = h('input', { id: 'miss-loc', type: 'text', maxlength: '300', placeholder: 'e.g. src/payments/retry.mjs:30 (optional)' });
    const note = h('textarea', { id: 'miss-note', rows: '3', maxlength: '2000', placeholder: 'What should the review have found?' });
    const err = h('p', { class: 'form-err', role: 'alert' });
    ui.missList = h('div', { class: 'miss-list' });
    const addBtn = h('button', { type: 'button', class: 'btn btn-primary' }, 'Add missed defect');
    const close = h('button', { type: 'button', class: 'btn' }, 'Done');
    ui.dialog = h('dialog', { class: 'dlg', 'aria-labelledby': 'miss-h' },
      h('h2', { id: 'miss-h' }, 'Report a missed defect'),
      h('p', { class: 'muted' }, 'Something the review should have found but did not. It is included in your feedback export.'),
      h('div', { class: 'form' },
        h('label', { for: 'miss-cat' }, 'Category'), cat,
        h('label', { for: 'miss-sev' }, 'Severity'), sev,
        h('label', { for: 'miss-loc' }, 'Location'), where,
        h('label', { for: 'miss-note' }, 'What was missed'), note),
      err, h('div', { class: 'dlg-actions' }, close, addBtn), ui.missList);
    addBtn.addEventListener('click', () => {
      if (!sev.value) { err.textContent = 'Choose a severity.'; sev.focus(); return; }
      err.textContent = '';
      fb.misses.push(cleanMiss({ category: cat.value, severity: sev.value, location: where.value.trim(), note: note.value.trim() }));
      fb.dirty = true;
      persist();
      where.value = note.value = sev.value = '';
      renderMissList();
      toast('Missed defect added.');
    });
    close.addEventListener('click', () => ui.dialog.close());
    ui.missList.addEventListener('click', (e) => {
      const b = e.target.closest('[data-remove]');
      if (!b) return;
      fb.misses.splice(Number(b.dataset.remove), 1);
      fb.dirty = true;
      persist();
      renderMissList();
    });
    return ui.dialog;
  }
  function renderMissList() {
    if (!ui.missList) return;
    ui.missList.replaceChildren(h('h3', null, `Reported so far (${fb.misses.length})`),
      fb.misses.length ? h('ul', { class: 'rows' }, fb.misses.map((m, n) => h('li', null,
        h('div', { class: 'row-main' }, sevBadge(m.severity, true), h('span', null, catLabel(m.category)),
          h('button', { type: 'button', class: 'linkish danger', 'data-remove': n, 'aria-label': `Remove missed defect ${n + 1}` }, 'Remove')),
        m.location || m.note ? h('div', { class: 'row-sub' }, m.location ? mono(m.location) : null, m.location && m.note ? ' · ' : null, m.note) : null)))
        : h('p', { class: 'muted' }, 'None yet.'));
    updateStatus();
  }
  function openMissDialog() {
    renderMissList();
    ui.dialog.showModal();
  }

  // ---- keyboard, unload, start ---------------------------------------------------------------------------------
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || ui.dialog.open) return;
    const t = e.target;
    if (t.closest?.('textarea, select, input:not([type=radio]):not([type=checkbox]), [contenteditable]')) return;
    if (e.key === 'j' || e.key === 'k') step(e.key === 'j' ? 1 : -1, !!t.closest?.('.queue'));
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && t.closest?.('.queue')) { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1, true); }
  });
  window.addEventListener('beforeunload', (e) => { if (fb.dirty && hasFeedback()) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('hashchange', route);

  restore();
  shell();
  ui.queue.addEventListener('click', (e) => { if (e.target.closest('.qi') && state.queueOpen) setQueueOpen(false); });
  ui.filters.addEventListener('click', (e) => { const c = e.target.closest('[data-chip]'); if (c) setFilter(c.dataset.chip, state.evidence); });
  ui.main.addEventListener('toggle', (e) => { const k = e.target.dataset?.key; if (k) state.open[k] = e.target.open; }, true);
  route();
})();
