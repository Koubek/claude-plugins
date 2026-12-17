// One self-contained, offline HTML file. A strict CSP allows only the bundled script (by hash) and inline styles:
// no network, no forms, no external resources. Review data travels as JSON with "<" escaped, and the script renders
// every model- or code-derived string as text.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const asset = (name) => readFileSync(new URL(`../report/${name}`, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** A readable fallback for browsers without JavaScript: outcome, then each finding's essentials. */
function fallback(m) {
  const f = m.findings.map((x) => `<section><h2>${esc(x.id)} · ${esc(x.severity)} · ${esc(x.title)}</h2>
<p>${esc(x.impact)}</p>${x.decision ? `<p><strong>Human decision (${esc(x.decision.owner)}):</strong> ${esc(x.decision.question)}</p>` : ''}
<p><strong>Where:</strong> ${esc(x.where.path)}:${esc(x.where.line)} · <strong>Evidence:</strong> ${esc(x.evidenceSummary)} · <strong>Verification:</strong> ${esc(x.disposition)}</p>
<ol>${x.flow.map((s) => `<li>${esc(s)}</li>`).join('')}</ol><p><strong>Suggested fix:</strong> ${esc(x.fix)}</p></section>`).join('\n');
  return `<noscript><main class="noscript"><p><strong>${esc(m.outcome.headline)}</strong></p>${m.outcome.reasons.map((r) => `<p>${esc(r)}</p>`).join('')}
<p>Open this file with JavaScript enabled for navigation, code, evidence and feedback.</p>${f}</main></noscript>`;
}

export function html(model) {
  const script = asset('report.js');
  const sha = createHash('sha256').update(script).digest('base64');
  const data = JSON.stringify(model).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${sha}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc(model.title)} · Review Lens</title>
<style>${asset('report.css')}</style></head>
<body>
<div id="app"></div>
${fallback(model)}
<script id="review-data" type="application/json">${data}</script>
<script>${script}</script>
</body></html>
`;
}
