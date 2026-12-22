import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const report = JSON.parse(await readFile('.env.matching-demo.json', 'utf8'));
const backend = 'http://127.0.0.1:3015';
const frontend = 'http://127.0.0.1:5174';
const tokens = new Map();
async function call(base, path, { role, body, method = 'GET', status = 200 } = {}) {
  const headers = {};
  if (role) headers.authorization = 'Bearer ' + tokens.get(role);
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(35_000),
  });
  const value = await response.json();
  assert.equal(response.status, status, `${method} ${path}: ${value.message ?? response.status}`);
  return value;
}

for (const { role, email, password } of report.users) {
  const login = await call(backend, '/auth/login', { method: 'POST', body: { email, password }, status: 201 });
  assert.ok(login.accessToken, `Missing token for ${role}`);
  tokens.set(role, login.accessToken);
  const sites = await call(frontend, '/api/material-matching/context', { role });
  const site = sites.find(row => row.name === report.site && row.project.company.id === report.companyId);
  if (role === 'restricted') assert.equal(sites.length, 0);
  else {
    assert.ok(site, `${role} could not see its destination`);
    assert.equal(site.capabilities.includes('material_matching.run'), role !== 'confirmer');
    assert.equal(site.capabilities.includes('material_matching.confirm'), role !== 'requester');
  }
}
const itemId = report.examples['Smoke clock and authentication'].itemId;
const endpoint = `/material-matching/request-items/${itemId}`;
const requestRun = (mode) => call(backend, endpoint + '/run', { role: 'requester', method: 'POST', body: { mode }, status: 201 });
const standard = await requestRun('STANDARD');
const ai = await requestRun('AI_ASSISTED');
assert.equal(standard.status, 'FULL_MATCH');
assert.equal(standard.metadata.actualMode, 'STANDARD');
assert.equal(ai.metadata.actualMode, 'AI_ASSISTED');
assert.equal(ai.metadata.model.state, 'READY');
assert.equal(typeof ai.matchCandidates[0].explanation.semanticCosine, 'number');
assert.ok(ai.advisoryAlternatives.some(row => row.classification === 'PERMITTED_ALTERNATIVE'));
assert.ok(ai.advisoryAlternatives.some(row => row.classification === 'TECHNICALLY_INCOMPATIBLE'));
assert.ok(ai.matchCandidates.every(row => row.explanation.materialMatch === 'EXACT'));
const comparison = await call(backend, endpoint + '/compare', { role: 'requester', method: 'POST', status: 201 });
assert.equal(comparison.standard.id, null);
assert.equal(comparison.aiAssisted.id, null);
const history = await call(backend, endpoint + '/results', { role: 'confirmer' });
assert.equal(history[0].id, ai.id);
assert.ok(history.every(row => !row.matchConfirmation));
await call(backend, endpoint + '/results', { role: 'restricted', status: 403 });
await call(backend, `/material-matching/results/${ai.id}/confirm`, { role: 'requester', method: 'POST', status: 403 });
const workspace = await fetch(frontend + '/material-matching');
assert.equal(workspace.status, 200);
assert.match(await workspace.text(), /<div id="root"><\/div>/);
console.log(JSON.stringify({
  signIns: [...tokens.keys()], standard: { status: standard.status, algorithm: standard.algorithmVersion },
  ai: { status: ai.status, model: ai.metadata.model.model, inferenceMs: ai.metadata.inferenceMs,
    cosine: ai.matchCandidates[0].explanation.semanticCosine },
  history: history.length, comparisonDidNotPersist: true, workspaceRoute: workspace.url,
}, null, 2));
