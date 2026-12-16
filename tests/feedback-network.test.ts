import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { FeedbackNetwork, IDATA_PROBE, W3_PROBE } from '../electron/feedback-network';
import { FEEDBACK_ORIGIN } from '../electron/feedback-service';

type Ping = NonNullable<ConstructorParameters<typeof FeedbackNetwork>[5]>;
const reply = 'Reply from 10.1.2.4: bytes=32 time<1ms TTL=64';
const ping: Ping = (_file, _args, _options, done) => done(null, reply, '');
const blocked: Ping = (_file, _args, _options, done) => done(null, 'Reply from 10.1.2.1: Destination host unreachable.', '');
const noNetwork = async () => { throw new Error('isolated offline fixture'); };
const interfaces = (...addresses: string[]) => ({ wifi: addresses.map(address => ({ address, family: 'IPv4',
  internal: false, mac: '00:00:00:00:00:01', netmask: '255.0.0.0', cidr: `${address}/8` } as NetworkInterfaceInfo)) });
const nic = () => interfaces('10.1.2.3');
const external: typeof fetch = async url => String(url).startsWith(IDATA_PROBE) ? Response.json({}) : Response.json({ ok: true });
function directory(t: { after(fn: () => void): void }) {
  const path = mkdtempSync(join(tmpdir(), 'feedback-network-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('W3 echo confirmation takes priority even when public feedback is also healthy; detection only performs probes', async t => {
  let pings = 0, requests = 0;
  const network = new FeedbackNetwork(directory(t), async (url, init) => {
    requests++;
    assert.ok([IDATA_PROBE + '?ip=10.1.2.3', FEEDBACK_ORIGIN + '/health'].includes(String(url)));
    assert.equal(init?.method, 'GET');
    return external(url, init);
  }, () => true, Date.now, nic, (file, args, options, done) => {
    pings++;
    assert.match(file, /[\\/]System32[\\/]PING\.EXE$/);
    assert.deepEqual(args, ['-4', '-n', '1', '-w', '1000', W3_PROBE]);
    assert.equal(options.windowsHide, true); assert.equal(options.shell, false);
    assert.equal(options.timeout, 2500); assert.equal(options.maxBuffer, 16384);
    done(null, reply, '');
  });
  const result = await network.read();
  assert.equal(pings, 1); assert.equal(requests, 2);
  assert.equal(result.channel, 'welink'); assert.equal(result.company, true); assert.equal(result.online, true);
  assert.equal(result.receiver, 'z00545972'); assert.equal(result.cliAvailable, true);
});

test('iData confirms intranet when ICMP is blocked, without interpreting or exposing network zones or the local IP', async t => {
  for (const network_l1 of ['g', 'y', 'unclassified']) {
    const network = new FeedbackNetwork(directory(t), async (_url, init) => {
      assert.equal(init?.credentials, 'omit'); assert.equal(init?.redirect, 'error');
      assert.equal(init?.cache, 'no-store'); assert.equal(init?.signal?.aborted, false);
      assert.deepEqual(init?.headers, { Accept: 'application/json' });
      return Response.json({ code: 0, network_l1 });
    }, () => false, Date.now, nic, blocked);
    const result = await network.read();
    assert.equal(result.channel, 'welink'); assert.equal(result.company, true);
    assert.equal('zone' in result, false); assert.equal('network_l1' in result, false);
    assert.equal(JSON.stringify(result).includes('10.1.2.3'), false);
  }
});

test('exit-zero unreachable responses, missing TTL, invalid TTL and process errors never confirm W3', async t => {
  for (const [error, stdout] of [[null, 'Destination host unreachable.'], [null, 'Request timed out.'],
    [null, 'TTL=0'], [null, 'TTL=256'], [Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), reply]] as const) {
    const network = new FeedbackNetwork(directory(t), external, () => false, Date.now, nic,
      (_file, _args, _options, done) => done(error, stdout, ''));
    const result = await network.read();
    assert.equal(result.company, false); assert.equal(result.channel, 'online');
  }
  const failed = new FeedbackNetwork(directory(t), external, () => false, Date.now, nic, () => { throw new Error('cannot start'); });
  assert.equal((await failed.read()).company, false);
});

test('iData rejects login pages, HTTP or business errors, arbitrary JSON and malformed lookup results', async t => {
  const responses = [new Response('<html>login</html>'), Response.json({ network_l1: 'g' }, { status: 401 }),
    Response.json({ network_l1: 'g' }, { status: 503 }), new Response(null, { status: 302, headers: { location: 'https://login.example.test/' } }),
    Response.json({ code: 401, network_l1: 'g' }), Response.json({ success: false, network_l1: 'g' }),
    Response.json({ ok: false, network_l1: 'g' }), Response.json({ code: 0, data: { records: [] } }),
    Response.json({ code: 0, network_l1: '' }), Response.json({ network_l1: '  ' }), Response.json({ network_l1: 1 }),
    Response.json([{ network_l1: 'g' }]), Response.json(null), Response.json({}),
    new Response('{', { headers: { 'content-type': 'application/json' } })];
  for (const response of responses) {
    const network = new FeedbackNetwork(directory(t), async url => String(url).startsWith(IDATA_PROBE) ? response : Response.json({ ok: true }),
      () => false, Date.now, nic, blocked);
    const result = await network.read();
    assert.equal(result.company, false); assert.equal(result.channel, 'online');
  }
});

test('TLS errors, redirects and timeouts cannot confirm iData; unavailable public service leaves the network unconfirmed', async t => {
  for (const code of ['CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'redirect', 'TimeoutError']) {
    const network = new FeedbackNetwork(directory(t), async () => { throw new Error(code); }, () => false, Date.now, nic, blocked);
    const result = await network.read();
    assert.equal(result.company, false); assert.equal(result.online, false); assert.equal(result.channel, 'unavailable');
  }
  for (const response of [Response.json({ ok: false }), Response.json({ ok: true }, { status: 503 }), new Response('<html>login</html>')]) {
    const network = new FeedbackNetwork(directory(t), async url => String(url).startsWith(IDATA_PROBE) ? Response.json({}) : response,
      () => false, Date.now, nic, blocked);
    assert.equal((await network.read()).channel, 'unavailable');
  }
});

test('iData uses a valid active IPv4, prefers private corporate addresses and skips invalid or unavailable addresses', async t => {
  const network = new FeedbackNetwork(directory(t), async url => {
    if (String(url).startsWith(IDATA_PROBE)) assert.equal(String(url), IDATA_PROBE + '?ip=172.20.1.2');
    return Response.json({ network_l1: 'g' });
  }, () => false, Date.now, () => ({ ...interfaces('127.0.0.1', '169.254.2.3', '0.0.0.0', '239.1.1.1', 'invalid',
    '192.168.1.2', '172.20.1.2'), loopback: [{ ...nic().wifi[0], internal: true, address: '10.2.3.4' }] }), blocked);
  assert.equal((await network.read()).company, true);
  for (const addresses of [[], ['127.0.0.1', '169.254.2.3', 'invalid']]) {
    let requests = 0;
    const absent = new FeedbackNetwork(directory(t), async url => {
      requests++; assert.equal(url, FEEDBACK_ORIGIN + '/health'); return Response.json({ ok: true });
    }, () => false, Date.now, () => interfaces(...addresses), blocked);
    assert.equal((await absent.read()).channel, 'online'); assert.equal(requests, 1);
  }
});

test('manual routing is persisted and independent of automatic detection, without triggering a new probe', async t => {
  const path = directory(t);
  let pings = 0;
  const network = new FeedbackNetwork(path, external, () => false, Date.now, nic, (...args) => { pings++; return ping(...args); });
  await network.read();
  assert.equal(network.setMode('online').channel, 'online');
  const restarted = new FeedbackNetwork(path, noNetwork, () => false, Date.now, nic, blocked);
  assert.equal((await restarted.read()).channel, 'online');
  assert.equal(network.setMode('intranet').channel, 'welink');
  assert.equal(network.setMode('auto').channel, 'welink'); assert.equal(pings, 1);
  assert.throws(() => network.setMode({ mode: 'online' }));
});

test('all three probes run concurrently, share in-flight work and cache for exactly thirty seconds', async t => {
  let requests = 0, pings = 0, time = Date.now(), ip = '10.1.2.3';
  const waits: Array<() => void> = [];
  const network = new FeedbackNetwork(directory(t), () => {
    requests++; return new Promise(resolve => waits.push(() => resolve(Response.json({ ok: true }))));
  }, () => false, () => time, () => interfaces(ip), (_file, _args, _options, done) => { pings++; waits.push(() => done(null, '', '')); });
  const first = network.read(), duplicate = network.read(true);
  assert.equal(first, duplicate); assert.equal(requests, 2); assert.equal(pings, 1);
  waits.splice(0).forEach(resolve => resolve()); await first;
  time += 29999; await network.read(); assert.equal(requests, 2);
  time++; const expired = network.read(); assert.equal(requests, 4);
  waits.splice(0).forEach(resolve => resolve()); await expired;
  ip = '10.2.3.4'; const changed = network.read(); assert.equal(requests, 6);
  waits.splice(0).forEach(resolve => resolve()); await changed;
  const forced = network.read(true); assert.equal(requests, 8); assert.equal(pings, 4);
  waits.splice(0).forEach(resolve => resolve()); await forced;
});

test('an old topology cannot return stale results while a new probe is running or undo a manual choice', async t => {
  const waits: Array<(value: Response) => void> = [];
  let ip = '10.1.2.3';
  const network = new FeedbackNetwork(directory(t), () => new Promise(resolve => waits.push(resolve)), () => false, Date.now, () => interfaces(ip), blocked);
  const old = network.read(); ip = '10.2.3.4'; const fresh = network.read();
  network.setMode('online');
  waits[0](Response.json({ network_l1: 'g' })); waits[1](Response.json({ ok: false }));
  let completed = false; void old.then(() => { completed = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(completed, false);
  waits[2](Response.json({})); waits[3](Response.json({ ok: true }));
  const [oldResult, current] = await Promise.all([old, fresh]);
  assert.deepEqual(oldResult, current); assert.equal(current.company, false); assert.equal(current.online, true);
  assert.equal(current.mode, 'online'); assert.equal((await network.read()).company, false); assert.equal(waits.length, 4);
});

test('a topology change during an unobserved request triggers fresh probes and hides previously cached confirmation', async t => {
  let ip = '10.1.2.3';
  const waits: Array<(value: Response) => void> = [];
  const network = new FeedbackNetwork(directory(t), () => new Promise(resolve => waits.push(resolve)), () => false, Date.now, () => interfaces(ip), blocked);
  const first = network.read(); waits[0](Response.json({ network_l1: 'g' })); waits[1](Response.json({ ok: true })); await first;
  const pending = network.read(true); ip = '10.2.3.4';
  const snapshot = network.setMode('auto');
  assert.equal(snapshot.company, false); assert.equal(snapshot.checkedAt, undefined); assert.equal(snapshot.channel, 'unavailable');
  waits[2](Response.json({ network_l1: 'g' })); waits[3](Response.json({ ok: true }));
  await new Promise(resolve => setImmediate(resolve)); assert.equal(waits.length, 6);
  waits[4](Response.json({})); waits[5](Response.json({ ok: true }));
  assert.equal((await pending).channel, 'online'); assert.equal((await network.read()).company, false);
});

test('switching away and back cannot reuse the earlier topology cache while another check is pending', async t => {
  let ip = '10.1.2.3';
  const waits: Array<(value: Response) => void> = [];
  const network = new FeedbackNetwork(directory(t), () => new Promise(resolve => waits.push(resolve)), () => false, Date.now, () => interfaces(ip), blocked);
  const first = network.read(); waits[0](Response.json({ network_l1: 'g' })); waits[1](Response.json({ ok: true })); await first;
  ip = '10.2.3.4'; const away = network.read();
  ip = '10.1.2.3'; const back = network.read();
  const requests = waits.length;
  waits.slice(2).forEach(resolve => resolve(Response.json({ ok: true })));
  await Promise.all([away, back]);
  assert.equal(requests, 6); assert.equal((await network.read()).company, false);
});
