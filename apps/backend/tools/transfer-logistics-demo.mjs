import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const main = JSON.parse(await readFile('.env.matching-demo.json', 'utf8'));
const port = process.env.TRANSFER_QA_WEB_PORT ?? '5175';
if (!/^\d{4,5}$/.test(port) || Number(port) > 65535) throw new Error('Use a local Vite port');
const web = 'http://127.0.0.1:' + port;
const api = web + '/api';
async function call(path, token, body) {
  const response = await fetch(api + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(path + ' returned ' + response.status);
  return response.json();
}
async function login(role) {
  const user = main.users.find(person => person.role === role);
  assert.ok(user, 'Fixture lacks ' + role);
  const profile = await call('/auth/login', undefined, { email: user.email, password: user.password });
  return profile.accessToken;
}
const [manager, driver, approver] = await Promise.all([login('manager'), login('driver'), login('approver')]);
for (const scenario of ['19 Transfer logistics demo', '20 Driver GPS and arrival', '21 Partial and damaged receipt', '22 Cancel or reject a plan']) {
  const item = main.examples[scenario].itemId;
  const path = '/transfer-logistics/request-items/' + item;
  let workspace = await call(path, manager);
  if (!workspace.sources.length && !workspace.transfers.length) {
    const match = await call('/material-matching/request-items/' + item + '/run', manager, {});
    await call('/material-matching/results/' + match.id + '/confirm', manager, {});
    workspace = await call(path, manager);
  }
  assert.ok(workspace.sources.length || workspace.transfers.length);
  console.log(scenario + ' | ' + web + '/transfer-logistics/' + item +
    ' | routes: ' + [...new Set(workspace.sources.map(row => row.route.provider))].join(', '));
}
assert.ok((await call('/approvals/context', approver)).operationTypes.includes('TRANSFER'));
assert.ok(Array.isArray(await call('/transfer-logistics/driver/shipments', driver)));
assert.equal((await fetch(web + '/driver')).status, 200);
console.log('Manager, approver and driver paths verified through local Vite.');

if (process.argv.includes('--stage-driver')) {
  const item = main.examples['20 Driver GPS and arrival'].itemId;
  const itemPath = '/transfer-logistics/request-items/' + item;
  const workspace = await call(itemPath, manager);
  const candidate = workspace.sources.find(row => row.canPlan);
  let shipment = workspace.transfers[0];
  if (!shipment && candidate) {
    shipment = await call(itemPath + '/transfers', manager, {
      reservationId: candidate.id, quantity: candidate.quantity,
    });
  }
  assert.ok(shipment, 'No shipment or eligible hold found');
  const path = '/transfer-logistics/transfers/' + shipment.id;
  let detail = await call(path, manager);
  if (detail.status === 'DRAFT') detail = await call(path + '/actions', manager, { action: 'READY' });
  if (detail.status === 'PENDING_APPROVAL') {
    const decision = '/approvals/requests/' + detail.approval.id;
    const review = await call(decision, approver);
    const active = review.stages.find(step => step.status === 'ACTIVE');
    assert.ok(active);
    await call(decision + '/decisions', approver, { stepId: active.id, decision: 'APPROVED' });
    detail = await call(path, manager);
  }
  if (detail.status === 'APPROVED') detail = await call(path + '/actions', manager, { action: 'READY' });
  if (detail.status === 'READY_TO_DISPATCH') {
    const drivers = await call(path + '/drivers', manager);
    const assigned = drivers.find(person => person.lastName === 'driver');
    assert.ok(assigned, 'Seeded driver is not eligible');
    await call(path + '/driver', manager, { driverId: assigned.id });
    const jobs = await call('/transfer-logistics/driver/shipments', driver);
    assert.ok(jobs.some(job => job.id === detail.id && job.canStartTrip));
    assert.equal((await call(path, manager)).dispatchedQuantity, '0');
    console.log('Approved, ready and assigned. Driver link: ' + web + '/driver?shipment=' + detail.id);
  } else {
    console.log('Existing driver scenario remains in state ' + detail.status);
  }
}
