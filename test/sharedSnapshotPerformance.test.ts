// DESIGN: v2-test-design.md#shared-local-snapshots
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CacheService } from '../src/services/cacheService';

describe('Shared local snapshot efficiency', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-local-snapshot-')); });
  afterEach(() => { sinon.restore(); fs.rmSync(root, { recursive: true, force: true }); });
  function value(count = 1, pct = 10) {
    return { entries: Array.from({ length: count }, (_, i) => ({ timestamp: 1700000000000 + i, inputOther: 10,
      output: 2, inputCacheRead: 0, inputCacheCreation: 0, cost: 0, model: 'gpt-5', messageId: String(i) })),
      rateLimits: { primary: { used_percent: pct } } };
  }
  const snapshotFile = (root: string) => path.join(root, fs.readdirSync(root).find(name => name.endsWith('.json'))!);
  it('renews freshness without serializing or rewriting unchanged historical entries', async () => {
    const cache = new CacheService(path.join(root, 'cache.json'));
    const data = value(1000); await cache.collectLocalUsage('key', async () => data, 0);
    const file = snapshotFile(root), before = fs.readFileSync(file, 'utf8');
    const write = sinon.spy(require('fs/promises'), 'writeFile');
    const original = JSON.stringify;
    const stringify = sinon.stub(JSON, 'stringify').callsFake((v: any, ...rest: any[]) => {
      if (v === data || v?.data === data) throw new Error('Unchanged history must not be serialized');
      return (original as any)(v, ...rest);
    });
    const result = await cache.collectLocalUsage('key', async () => data, 0);
    expect(result).to.deep.equal(data);
    expect(write.getCalls().every(call => String(call.args[0]).includes('.heartbeat'))).to.equal(true);
    expect(write.callCount).to.equal(1);
    expect(fs.readFileSync(file, 'utf8')).to.equal(before);
    stringify.restore();
  });
  it('accepts equal records from a new collector without rewriting the payload', async () => {
    const a = new CacheService(path.join(root, 'cache.json')); await a.collectLocalUsage('key', async () => value(10), 0);
    const write = sinon.spy(require('fs/promises'), 'writeFile');
    const b = new CacheService(path.join(root, 'cache.json')); await b.collectLocalUsage('key', async () => value(10), 0);
    expect(write.getCalls().every(call => String(call.args[0]).includes('.heartbeat'))).to.equal(true);
  });
  it('lets warmed followers refresh freshness without rereading historical payloads', async () => {
    const a = new CacheService(path.join(root, 'cache.json')), b = new CacheService(path.join(root, 'cache.json'));
    const data = value(); await a.collectLocalUsage('key', async () => data, 0);
    const first = await b.collectLocalUsage('key', async () => { throw new Error('Unexpected scan'); }, 5000);
    await a.collectLocalUsage('key', async () => data, 0);
    const read = sinon.spy(require('fs/promises'), 'readFile');
    const second = await b.collectLocalUsage('key', async () => { throw new Error('Unexpected scan'); }, 5000);
    expect(second).to.equal(first);
    expect(read.getCalls().every(call => String(call.args[0]).endsWith('.heartbeat'))).to.equal(true);
  });
  it('publishes appended records and quota-only changes to followers', async () => {
    const a = new CacheService(path.join(root, 'cache.json')), b = new CacheService(path.join(root, 'cache.json'));
    await a.collectLocalUsage('key', async () => value(), 0);
    await b.collectLocalUsage('key', async () => value(), 5000);
    await a.collectLocalUsage('key', async () => value(2, 30), 0);
    expect(await b.collectLocalUsage('key', async () => value(), 5000)).to.deep.equal(value(2, 30));
    await a.collectLocalUsage('key', async () => value(2, 40), 0);
    expect(await b.collectLocalUsage('key', async () => value(), 5000)).to.deep.equal(value(2, 40));
  });
  it('ignores a heartbeat for a different payload revision', async () => {
    const cache = new CacheService(path.join(root, 'cache.json')); await cache.collectLocalUsage('key', async () => value(), 0);
    const file = snapshotFile(root);
    fs.writeFileSync(file + '.heartbeat', JSON.stringify({ revision: 'old', updatedAt: Date.now() + 10000, owner: process.pid }));
    const read = await new CacheService(path.join(root, 'cache.json')).collectLocalUsage('key', async () => value(2), 5000);
    expect(read.entries).to.have.length(1);
  });
  it('ignores a heartbeat older than the payload publication', async () => {
    const cache = new CacheService(path.join(root, 'cache.json')); await cache.collectLocalUsage('key', async () => value(), 0);
    const file = snapshotFile(root), snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file + '.heartbeat', JSON.stringify({ revision: snapshot.revision, owner: process.pid, updatedAt: snapshot.updatedAt - 10000 }));
    const result = await new CacheService(path.join(root, 'cache.json')).collectLocalUsage('key', async () => value(2), 5000);
    expect(result.entries).to.have.length(1);
  });
  it('publishes corrections to existing records and removes deleted history', async () => {
    const a = new CacheService(path.join(root, 'cache.json')), b = new CacheService(path.join(root, 'cache.json'));
    await a.collectLocalUsage('key', async () => value(2), 0);
    await b.collectLocalUsage('key', async () => value(), 5000);
    const edited = value(2); edited.entries[0].inputOther = 99;
    await a.collectLocalUsage('key', async () => edited, 0);
    expect(await b.collectLocalUsage('key', async () => value(), 5000)).to.deep.equal(edited);
    await a.collectLocalUsage('key', async () => value(0), 0);
    expect((await b.collectLocalUsage('key', async () => value(), 5000)).entries).to.have.length(0);
  });
  it('recovers missing or malformed heartbeat metadata on the next collection', async () => {
    const cache = new CacheService(path.join(root, 'cache.json')); await cache.collectLocalUsage('key', async () => value(), 0);
    const file = snapshotFile(root); fs.writeFileSync(file + '.heartbeat', '{incomplete');
    expect((await cache.collectLocalUsage('key', async () => value(2), 0)).entries).to.have.length(2);
    fs.unlinkSync(file + '.heartbeat');
    expect((await cache.collectLocalUsage('key', async () => value(3), 0)).entries).to.have.length(3);
  });
  it('republishes unchanged data after a clock rollback so followers can use fresh metadata', async () => {
    const cache = new CacheService(path.join(root, 'cache.json'));
    await cache.collectLocalUsage('key', async () => value(), 0);
    const now = Date.now(); sinon.stub(Date, 'now').returns(now - 10000);
    await cache.collectLocalUsage('key', async () => value(), 0);
    const follower = new CacheService(path.join(root, 'cache.json'));
    expect((await follower.collectLocalUsage('key', async () => value(2), 5000)).entries).to.have.length(1);
  });
});
