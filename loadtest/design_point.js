import http from 'k6/http';
import sse from 'k6/x/sse';
import exec from 'k6/execution';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

const base = (__ENV.BASE_URLS || '').split(',');
if (base.length !== 3 || !base.every((url) => /^http:\/\/127\.0\.0\.1:\d+$/.test(url))) {
  throw new Error('The load harness requires exactly three loopback HTTP instances');
}
const tenants = new SharedArray('Synthetic tenant fixtures', () => JSON.parse(open(__ENV.FIXTURE_FILE)).tenants);
const watched = tenants.flatMap((t) => t.accounts.filter((a) => a.session_id));
const smoke = __ENV.LOAD_PROFILE !== 'full';
const progressMS = new Trend('sse_first_progress_ms', true);
const cardCount = new Counter('sse_cards_received');
const unscoped = new Counter('tenant_leakage');
const watchers = new Counter('sse_watch_opened');
const requestsOK = http.expectedStatuses({ min: 200, max: 299 });
const notFound = http.expectedStatuses(404);
const topics = ['E33', 'LOAD1234', 'contactor voltage', 'evaporator airflow', 'defrost controller'];

function work(fn, peak, unit, preAllocatedVUs) {
  return smoke
    ? { executor: 'constant-arrival-rate', exec: fn, rate: peak, timeUnit: unit, duration: '12s', preAllocatedVUs, gracefulStop: '5s' }
    : { executor: 'ramping-arrival-rate', exec: fn, startRate: 1, timeUnit: unit, preAllocatedVUs,
        stages: [{ duration: '3m', target: peak }, { duration: '15m', target: peak }], gracefulStop: '10s' };
}

export const options = {
  scenarios: {
    api_crud: work('api', smoke ? 6 : 20, '2s', 24),
    library_search: work('search', smoke ? 4 : 8, '2s', 20),
    step_latency: work('sampleStep', smoke ? 2 : 5, '2s', 20),
    sse_streams: smoke
      ? { executor: 'constant-vus', exec: 'watchStream', vus: watched.length, duration: '12s', gracefulStop: '5s' }
      : { executor: 'ramping-vus', exec: 'watchStream', startVUs: 0,
          stages: [{ duration: '3m', target: 300 }, { duration: '15m', target: 300 }], gracefulRampDown: '0s', gracefulStop: '10s' },
  },
  thresholds: {
    http_req_failed: ['rate<0.005'],
    'http_req_duration{scenario:api_crud}': ['p(95)<=300'],
    'http_req_duration{scenario:library_search}': ['p(95)<=800'],
    sse_first_progress_ms: ['p(95)<=1500'],
    sse_cards_received: ['count>0'],
    sse_watch_opened: ['count>=' + (smoke ? watched.length : 300)],
    tenant_leakage: ['count==0'],
    dropped_iterations: ['count==0'],
    checks: ['rate==1'],
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max', 'count'],
};

function account(index) {
  const tenantIndex = index % tenants.length;
  const tenant = tenants[tenantIndex];
  return { tenant, tenantIndex, who: tenant.accounts[Math.floor(index / tenants.length) % tenant.accounts.length] };
}
function request(who, name) {
  return {
    headers: { Authorization: 'Bearer ' + who.token, 'Content-Type': 'application/json' },
    tags: { name },
    responseCallback: requestsOK,
  };
}
function uuidv7() {
  const time = Date.now().toString(16).padStart(12, '0');
  let random = '';
  for (let i = 0; i < 18; i++) random += Math.floor(Math.random() * 16).toString(16);
  return time.slice(0, 8) + '-' + time.slice(8) + '-7' + random.slice(0, 3) + '-8' + random.slice(3, 6) + '-' + random.slice(6, 18);
}
function parse(result) {
  try { return result.json(); } catch (_) { return {}; }
}

export function api() {
  const n = exec.scenario.iterationInTest;
  const { who, tenantIndex } = account(n);
  const server = base[n % 3];
  const jobs = http.get(server + '/v1/jobs?assigned=me&limit=20', request(who, 'jobs list'));
  check(jobs, { 'own jobs listed': (r) => r.status === 200 && Array.isArray(parse(r).items) });
  const asset = http.get(server + '/v1/assets/' + who.asset_id, request(who, 'asset own'));
  check(asset, { 'own asset loaded': (r) => r.status === 200 });
  if (n % 3 === 0) {
    const id = uuidv7();
    const created = http.post(server + '/v1/jobs', JSON.stringify({ id, asset_id: who.asset_id, reported_fault: 'Synthetic load exercise' }), request(who, 'job create'));
    if (check(created, { 'job created': (r) => r.status === 201 }) && n % 6 === 0) {
      const patch = request(who, 'job update');
      patch.headers['If-Match'] = JSON.stringify(String(parse(created).version));
      patch.headers['Idempotency-Key'] = uuidv7();
      const updated = http.patch(server + '/v1/jobs/' + id, JSON.stringify({ reported_fault: 'Synthetic observation confirmed' }), patch);
      if (check(updated, { 'job updated': (r) => r.status === 200 && parse(r).reported_fault === 'Synthetic observation confirmed' })) {
        const cancel = request(who, 'job cancel');
        cancel.headers['If-Match'] = JSON.stringify(String(parse(updated).version));
        cancel.headers['Idempotency-Key'] = uuidv7();
        const cancelled = http.post(server + '/v1/jobs/' + id + '/cancel', null, cancel);
        check(cancelled, { 'job cancelled': (r) => r.status === 200 && parse(r).status === 'cancelled' });
      }
    }
  }
  if (n % 4 === 0) {
    const other = tenants[(tenantIndex + 1) % tenants.length].accounts[0];
    const get = request(who, 'asset foreign');
    get.responseCallback = notFound;
    const challenged = http.get(server + '/v1/assets/' + other.asset_id, get);
    unscoped.add(challenged.status === 404 ? 0 : 1);
    check(challenged, { 'foreign asset inaccessible': (r) => r.status === 404 });
    get.tags.name = 'session foreign';
    const foreignSession = http.get(server + '/v1/sessions/' + other.session_id, get);
    unscoped.add(foreignSession.status === 404 ? 0 : 1);
    check(foreignSession, { 'foreign session inaccessible': (r) => r.status === 404 });
  }
}

export function search() {
  const n = exec.scenario.iterationInTest;
  const { who, tenant, tenantIndex } = account(n);
  const term = topics[Math.floor(n / tenants.length + n) % topics.length];
  const server = base[(n+1) % 3];
  const url = server + '/v1/library/search?q=' + encodeURIComponent(term) + '&equipment_model_id=' + tenant.model_id;
  const result = http.get(url, request(who, 'library search'));
  const hits = parse(result).hits || [];
  const title = 'Load-' + String(tenantIndex + 1).padStart(3, '0') + ' ';
  const inScope = hits.every((hit) => (hit.document_title || '').startsWith(title));
  unscoped.add(inScope ? 0 : 1);
  check(result, {
    'tenant search returns evidence': (r) => r.status === 200 && hits.length > 0,
    'search evidence remains in tenant': () => inScope,
  });
}

export function sampleStep() {
  const n = exec.scenario.iterationInTest;
  const who = watched[n % watched.length];
  const writer = base[n % 3];
  const reader = base[(n+1) % 3];
  const url = '/v1/sessions/' + who.session_id;
  const session = http.get(writer + url, request(who, 'session state'));
  const events = parse(session).events || [];
  const cards = events.filter((event) => event.kind === 'step_card');
  const card = cards[cards.length - 1];
  if (!check(session, { 'current diagnostic card exists': (r) => r.status === 200 && !!card })) return;
  const headers = request(who, 'sample stream').headers;
  headers['Last-Event-ID'] = String(card.seq);
  let started, appendOK, sawProgress, sawCard;
  const response = sse.open(reader + url + '/stream', { headers, timeout: '10s', tags: { name: 'sample stream' } }, (client) => {
    client.on('open', () => {
      started = Date.now();
      const reply = { id: uuidv7(), kind: 'answer', payload: { v: 1, for_card_seq: card.seq, text: 'Synthetic measurement observed' } };
      const saved = http.post(writer + url + '/events', JSON.stringify(reply), request(who, 'answer step'));
      appendOK = saved.status === 201;
      if (!appendOK) client.close();
    });
    client.on('event', (frame) => {
      if (frame.name === 'progress' && !sawProgress) {
        sawProgress = true;
        progressMS.add(Date.now() - started);
      }
      if (frame.name === 'card' && Number(frame.id) > card.seq) {
        sawCard = true;
        cardCount.add(1);
        client.close();
      }
    });
  });
  check(response, { 'stream bridged separate writer and reader': (r) => r && r.status === 200 && appendOK && sawProgress && sawCard });
}

export function watchStream() {
  const n = exec.vu.idInTest - 1;
  const who = watched[n % watched.length];
  const reader = base[n % 3];
  const opened = sse.open(reader + '/v1/sessions/' + who.session_id + '/stream', {
    headers: request(who, 'watch stream').headers, timeout: smoke ? '8s' : '65s', tags: { name: 'watch stream' },
  }, (client) => {
    const stopAt = Date.now() + (smoke ? 6000 : 45000);
    client.on('open', () => watchers.add(1));
    client.on('event', (frame) => {
      if (frame.name === 'card') cardCount.add(1);
      if (Date.now() >= stopAt) client.close();
    });
  });
  check(opened, { 'watch stream authenticated': (r) => r && r.status === 200 });
}

export function handleSummary(data) {
  const path = __ENV.ARTIFACT_DIR + '/k6-summary.json';
  const lines = [
    'DuctDelta local load profile ' + __ENV.LOAD_PROFILE,
    'API p95 ms: ' + data.metrics['http_req_duration{scenario:api_crud}']?.values['p(95)'],
    'Search p95 ms: ' + data.metrics['http_req_duration{scenario:library_search}']?.values['p(95)'],
    'First SSE progress p95 ms: ' + data.metrics.sse_first_progress_ms?.values['p(95)'],
    'HTTP failure rate: ' + data.metrics.http_req_failed?.values.rate,
    'Cross-tenant leakage: ' + data.metrics.tenant_leakage?.values.count,
    'SSE watcher openings: ' + data.metrics.sse_watch_opened?.values.count,
    'SSE cards observed: ' + data.metrics.sse_cards_received?.values.count,
    'Detailed metrics: ' + path,
  ];
  return { [path]: JSON.stringify(data, null, 2) + '\n', stdout: lines.join('\n') + '\n' };
}
