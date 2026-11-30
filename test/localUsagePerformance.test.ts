// DESIGN: v2-test-design.md#local-usage-performance
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodexLocalParser } from '../src/providers/codex/localParser';
import { LocalUsageService } from '../src/services/localUsageService';
import { CacheService } from '../src/services/cacheService';
import { ConfigService } from '../src/config';
import { ClaudeLocalParser } from '../src/providers/claude/localParser';
import { KimiLocalParser } from '../src/providers/kimi/localParser';

describe('Local usage performance regressions', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-performance-')); });
  afterEach(() => { sinon.restore(); fs.rmSync(root, { recursive: true, force: true }); });
  const row = (input: number, pct = 12) => JSON.stringify({
    timestamp: new Date(Date.parse('2026-11-30T00:00:00Z') + input * 1000).toISOString(), type: 'event_msg', payload: {
      type: 'token_count', rate_limits: { primary: { used_percent: pct, window_minutes: 300 } },
      info: { total_token_usage: { input_tokens: input, output_tokens: 2 } },
    },
  });
  function parserFor(file: string) {
    const parser = new CodexLocalParser();
    sinon.stub(parser as any, 'enumerateJsonlFiles').resolves([file]);
    sinon.stub(parser as any, 'scanDir').resolves([file]);
    return parser;
  }
  it('never reopens unchanged Codex logs, including rate-limit fallback', async () => {
    const file = path.join(root, 'session.jsonl');
    fs.writeFileSync(file, row(10) + '\n');
    const parser = parserFor(file);
    await parser.scanSessions();
    const read = sinon.spy(LocalUsageService, 'readJsonl');
    await parser.scanSessions();
    expect((await parser.getRateLimits())?.primary?.used_percent).to.equal(12);
    expect((await parser.getRateLimits())?.primary?.used_percent).to.equal(12);
    expect(read.callCount).to.equal(0);
  });
  it('reads only appended bytes while retaining cumulative totals and the session model', async () => {
    const file = path.join(root, 'session.jsonl');
    fs.writeFileSync(file, JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-5' } }) + '\n' + row(10) + '\n');
    const parser = parserFor(file);
    await parser.scanSessions();
    const size = fs.statSync(file).size;
    fs.appendFileSync(file, row(25, 24) + '\n');
    const read = sinon.spy(LocalUsageService, 'readJsonl');
    const entries = await parser.scanSessions();
    expect(entries.map(e => e.inputOther)).to.deep.equal([10, 15]);
    expect(entries.map(e => e.model)).to.deep.equal(['gpt-5', 'gpt-5']);
    expect(read.firstCall.args[3]).to.deep.include({ start: size });
    expect((await parser.getRateLimits())?.primary?.used_percent).to.equal(24);
  });
  it('retries a partial final record without duplicating the preceding usage', async () => {
    const file = path.join(root, 'session.jsonl');
    const next = row(25);
    fs.writeFileSync(file, row(10) + '\n' + next.slice(0, 80));
    const parser = parserFor(file);
    expect((await parser.scanSessions()).map(e => e.inputOther)).to.deep.equal([10]);
    fs.appendFileSync(file, next.slice(80) + '\n');
    expect((await parser.scanSessions()).map(e => e.inputOther)).to.deep.equal([10, 15]);
  });
  it('replaces truncated files and removes deleted files from cached rate limits', async () => {
    const file = path.join(root, 'session.jsonl');
    fs.writeFileSync(file, row(10) + '\n' + row(25) + '\n');
    const parser = parserFor(file);
    await parser.scanSessions();
    fs.writeFileSync(file, row(4, 3) + '\n');
    expect((await parser.scanSessions()).map(e => e.inputOther)).to.deep.equal([4]);
    expect((await parser.getRateLimits())?.primary?.used_percent).to.equal(3);
    fs.unlinkSync(file);
    expect(await parser.getRateLimits()).to.equal(null);
  });
  it('reparses a larger rewrite instead of treating it as an append', async () => {
    const file = path.join(root, 'session.jsonl');
    fs.writeFileSync(file, row(10) + '\n');
    const parser = parserFor(file); await parser.scanSessions();
    fs.writeFileSync(file, row(30) + '\n' + row(50) + '\n');
    expect((await parser.scanSessions()).map(e => e.inputOther)).to.deep.equal([30, 20]);
  });
  it('does not inherit a model from another session file', async () => {
    const a = path.join(root, 'a.jsonl'), b = path.join(root, 'b.jsonl');
    fs.writeFileSync(a, JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-5' } }) + '\n' + row(10) + '\n');
    fs.writeFileSync(b, row(20) + '\n');
    const parser = new CodexLocalParser();
    expect((await (parser as any).updateFileState(a)).entries[0].model).to.equal('gpt-5');
    expect((await (parser as any).updateFileState(b)).entries[0].model).to.equal(undefined);
  });
  for (const kind of ['claude', 'kimi']) {
    it(`reads only appended ${kind} records and keeps earlier deduplication state`, async () => {
      const file = path.join(root, kind === 'kimi' ? 'wire.jsonl' : 'session.jsonl');
      const line = (id: string, input: number) => JSON.stringify(kind === 'kimi'
        ? { type: 'usage.record', time: Date.now(), model: 'kimi-k3', usage: { inputOther: input } }
        : { type: 'assistant', timestamp: new Date().toISOString(), requestId: id,
          message: { model: 'claude-sonnet-4', usage: { input_tokens: input } } });
      const a = line('a', 10);
      fs.writeFileSync(file, a + '\n');
      const parser = kind === 'claude' ? new ClaudeLocalParser('claude', root)
        : new KimiLocalParser([root], { scanSessions: async () => [], getRateLimits: async () => null, invalidate() {} });
      await parser.scanSessions();
      const size = fs.statSync(file).size;
      fs.appendFileSync(file, (kind === 'claude' ? a + '\n' : '') + line('b', 20) + '\n');
      const read = sinon.spy(LocalUsageService, 'readJsonl');
      expect((await parser.scanSessions()).map(e => e.inputOther)).to.deep.equal([10, 20]);
      expect(read.firstCall.args[3]).to.deep.include({ start: size });
    });
  }
  function provider(entries: any[]) {
    return { id: 'codex', localUsage: { scanSessions: sinon.stub().resolves(entries),
      getRateLimits: sinon.stub().resolves(null), invalidate() {} },
      pricing: { defaultModelName: 'gpt-5', getPricing: sinon.stub().returns({}),
        calculateCost: sinon.stub().returns(2) } } as any;
  }
  const entry = () => ({ timestamp: Date.now(), model: 'gpt-5', inputOther: 10,
    output: 2, inputCacheRead: 0, inputCacheCreation: 0, cost: 0, messageId: 'one' });
  it('reuses priced entries and sorted history but recalculates moving windows', async () => {
    const clock = sinon.useFakeTimers({ now: Date.now() });
    const p = provider([entry()]);
    const service = new LocalUsageService([]); service.setProvider(p);
    const first = await service.getLocalUsage();
    clock.tick(25 * 3600000);
    const next = await service.getLocalUsage();
    expect(next.costToday).to.equal(0);
    expect(next.entries).to.equal(first.entries);
    expect(p.pricing.getPricing.callCount).to.equal(1);
    clock.restore();
  });
  it('refreshes historical prices when pricing configuration changes', async () => {
    let revision = 'initial';
    sinon.stub(ConfigService.getInstance(), 'localUsagePricingSignature').get(() => revision);
    const p = provider([entry()]);
    const service = new LocalUsageService([]); service.setProvider(p);
    await service.getLocalUsage();
    p.pricing.calculateCost.returns(3);
    revision = 'changed';
    expect((await service.getLocalUsage()).costToday).to.equal(3);
  });
  it('resolves configuration prices once per model instead of once per historical record', async () => {
    const e = entry();
    const p = provider(Array.from({ length: 1000 }, (_, i) => ({ ...e, messageId: String(i), timestamp: e.timestamp - i })));
    const service = new LocalUsageService([]); service.setProvider(p);
    expect((await service.getLocalUsage()).entries.length).to.equal(1000);
    expect(p.pricing.getPricing.callCount).to.equal(1);
  });
  it('shares one collection between two windows, including quota fallback', async () => {
    const cacheFile = path.join(root, 'cache.json');
    const e = entry();
    const p1 = provider([e]), p2 = provider([e]);
    p1.localUsage.getRateLimits.resolves({ primary: { used_percent: 20 } });
    p2.localUsage.getRateLimits.resolves({ primary: { used_percent: 20 } });
    const a = new (LocalUsageService as any)([], new CacheService(cacheFile)); a.setProvider(p1);
    const b = new (LocalUsageService as any)([], new CacheService(cacheFile)); b.setProvider(p2);
    const [x, y] = await Promise.all([a.getLocalUsage(), b.getLocalUsage()]);
    expect(x.entries).to.deep.equal(y.entries);
    expect(p1.localUsage.scanSessions.callCount + p2.localUsage.scanSessions.callCount).to.equal(1);
    const limits = await b.getRateLimits();
    expect(limits?.primary?.used_percent).to.equal(20);
  });
  it('does not share results across providers or routing/retention configurations', async () => {
    const cache = new CacheService(path.join(root, 'cache.json')) as any;
    const load = sinon.stub().resolves({ entries: [], rateLimits: null });
    await cache.collectLocalUsage('codex:A', load, 5000);
    await cache.collectLocalUsage('kimi:A', load, 5000);
    await cache.collectLocalUsage('codex:B', load, 5000);
    expect(load.callCount).to.equal(3);
  });
  it('refreshes expired local quota fallback after waiting for an API response', async () => {
    let now = Date.now(); sinon.stub(Date, 'now').callsFake(() => now);
    const p = provider([entry()]);
    p.localUsage.getRateLimits.resolves({ primary: { used_percent: 10 } });
    const service = new LocalUsageService([], new CacheService(path.join(root, 'cache.json')));
    service.setProvider(p); await service.getLocalUsage({ dataRetentionDays: 30, force: true });
    p.localUsage.getRateLimits.resolves({ primary: { used_percent: 20 } }); now += 15000;
    expect((await service.getRateLimits())?.primary?.used_percent).to.equal(20);
    expect(p.localUsage.scanSessions.callCount).to.equal(2);
    expect(p.localUsage.scanSessions.secondCall.args[0]).to.include({ dataRetentionDays: 30, force: false });
  });
  it('recollects expired snapshots and releases ownership after a scan failure', async () => {
    const cache = new CacheService(path.join(root, 'cache.json')) as any;
    let failed = false;
    try { await cache.collectLocalUsage('key', async () => { throw new Error('fixture'); }, 0); }
    catch { failed = true; }
    expect(failed).to.equal(true);
    const load = sinon.stub().resolves({ entries: [], rateLimits: null });
    await cache.collectLocalUsage('key', load, 0);
    await cache.collectLocalUsage('key', load, 0);
    expect(load.callCount).to.equal(2);
  });
  it('bypasses a fresh shared snapshot after explicit invalidation', async () => {
    const p = provider([entry()]);
    const service = new (LocalUsageService as any)([], new CacheService(path.join(root, 'cache.json')));
    service.setProvider(p); await service.getLocalUsage();
    p.localUsage.scanSessions.resolves([]);
    service.invalidate();
    expect((await service.getLocalUsage()).entries).to.have.length(0);
    expect(p.localUsage.scanSessions.callCount).to.equal(2);
  });
  it('keeps the living collector preferred when a follower observes a slightly expired snapshot', async () => {
    const cache = new CacheService(path.join(root, 'cache.json')) as any;
    const load = sinon.stub().resolves({ entries: [], rateLimits: null });
    await cache.collectLocalUsage('key', load, 5000);
    const file = path.join(root, fs.readdirSync(root).find(name => name.endsWith('.json'))!) + '.heartbeat';
    const payloadFile = file.slice(0, -'.heartbeat'.length);
    const payload = JSON.parse(fs.readFileSync(payloadFile, 'utf8'));
    payload.updatedAt = Date.now() - 20000;
    fs.writeFileSync(payloadFile, JSON.stringify(payload));
    const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
    snapshot.owner = 123456;
    snapshot.updatedAt = Date.now() - 5100;
    fs.writeFileSync(file, JSON.stringify(snapshot));
    sinon.stub(process, 'kill').returns(true);
    await new CacheService(path.join(root, 'cache.json')).collectLocalUsage('key', load, 5000);
    expect(load.callCount).to.equal(1);
    snapshot.updatedAt = Date.now() - 11000;
    fs.writeFileSync(file, JSON.stringify(snapshot));
    await new CacheService(path.join(root, 'cache.json')).collectLocalUsage('key', load, 5000);
    expect(load.callCount).to.equal(2);
  });
  it('recovers a lock left by an exited collector', async () => {
    const cache = new CacheService(path.join(root, 'cache.json')) as any;
    const load = sinon.stub().resolves({ entries: [], rateLimits: null });
    await cache.collectLocalUsage('key', load, 0);
    const snapshot = fs.readdirSync(root).find(name => name.startsWith('ai-status-hub-local-') && name.endsWith('.json'))!;
    expect(snapshot).to.be.a('string');
    fs.writeFileSync(path.join(root, snapshot + '.lock'), JSON.stringify({ pid: 2147483647 }));
    await cache.collectLocalUsage('key', load, 0);
    expect(load.callCount).to.equal(2);
  });
  it('recovers when a process exits while reclaiming another abandoned lock', async () => {
    const cache = new CacheService(path.join(root, 'cache.json')) as any;
    const load = sinon.stub().resolves({ entries: [], rateLimits: null });
    await cache.collectLocalUsage('key', load, 0);
    const snapshot = fs.readdirSync(root).find(name => name.startsWith('ai-status-hub-local-') && name.endsWith('.json'))!;
    for (const suffix of ['.lock', '.lock.reap']) {
      fs.writeFileSync(path.join(root, snapshot + suffix), JSON.stringify({ pid: 2147483647 }));
    }
    let now = Date.now();
    sinon.stub(Date, 'now').callsFake(() => now += 5000);
    await cache.collectLocalUsage('key', load, 0);
    expect(load.callCount).to.equal(2);
  });
  it('caches unchanged Cline message files without rereading JSON payloads', async () => {
    const task = path.join(root, 'task'); fs.mkdirSync(task);
    fs.writeFileSync(path.join(task, 'ui_messages.json'), JSON.stringify([{ say: 'api_req_started', ts: Date.now(),
      modelInfo: { modelId: 'kimi-k3' }, text: JSON.stringify({ tokensIn: 10, tokensOut: 2 }) }]));
    const p = provider([]); p.id = 'kimi';
    const service = new LocalUsageService([root]); service.setProvider(p);
    expect((await service.getLocalUsage()).entries).to.have.length(1);
    const read = sinon.spy(require('fs/promises'), 'readFile');
    await service.getLocalUsage();
    expect(read.callCount).to.equal(0);
  });
});
