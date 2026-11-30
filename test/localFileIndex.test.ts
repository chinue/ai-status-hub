// DESIGN: v2-test-design.md#local-file-discovery
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { LocalUsageService } from '../src/services/localUsageService';
import { KimiLocalParser } from '../src/providers/kimi/localParser';
import { ClaudeLocalParser } from '../src/providers/claude/localParser';
import { CodexLocalParser } from '../src/providers/codex/localParser';

const nativeFs = require('fs');
const fsp = require('fs/promises');
const nativeRecursiveWatch = process.platform === 'win32' || process.platform === 'darwin';

describe('Local session file discovery', () => {
  let root: string;
  let now: number;
  let handles: Array<{ root: string; listener: Function; emitter: EventEmitter; close: sinon.SinonSpy }>;
  const indexes: any[] = [];
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-file-index-'));
    now = Date.now();
    sinon.stub(process, 'platform').value('win32');
    sinon.stub(Date, 'now').callsFake(() => now);
    handles = [];
    sinon.stub(nativeFs, 'watch').callsFake((dir: string, _options: unknown, listener: Function) => {
      const emitter = new EventEmitter();
      const close = sinon.spy();
      handles.push({ root: dir, listener, emitter, close });
      return Object.assign(emitter, { close, unref() {} });
    });
  });
  afterEach(() => {
    for (const index of indexes.splice(0)) index.dispose?.();
    sinon.restore(); fs.rmSync(root, { recursive: true, force: true });
  });
  function index(roots = [root], name = 'wire.jsonl') {
    const value = (LocalUsageService as any).createFileIndex(roots, name);
    indexes.push(value); return value;
  }
  function write(name: string, text = '{}\n') {
    const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text); return file;
  }
  it('reuses the file list with zero directory reads on unchanged ticks', async () => {
    const file = write('project/session/agents/main/wire.jsonl');
    write('project/session/other.jsonl');
    const value = index();
    expect(await value.scan()).to.deep.equal([file]);
    const read = sinon.spy(fsp, 'readdir');
    expect(await value.scan()).to.deep.equal([file]);
    expect(read.callCount).to.equal(0);
    expect(handles).to.have.length(1);
  });
  it('discovers new nested sessions and removes renamed or deleted sessions', async () => {
    const old = write('old/wire.jsonl'); const value = index(); await value.scan();
    const added = write('nested/new/wire.jsonl');
    handles[0].listener('rename', 'nested');
    expect(handles[0].close.calledOnce).to.equal(true);
    expect(await value.scan()).to.have.members([old, added]);
    fs.unlinkSync(old); handles[handles.length - 1].listener('rename', 'old/wire.jsonl');
    expect(await value.scan()).to.deep.equal([added]);
  });
  it('does not rebuild the directory list for ordinary file content changes', async () => {
    const file = write('session/wire.jsonl'); const value = index(); await value.scan();
    fs.appendFileSync(file, '{}\n'); handles[0].listener('change', 'session/wire.jsonl');
    const read = sinon.spy(fsp, 'readdir');
    await value.scan(); expect(read.callCount).to.equal(0);
  });
  it('reconciles periodically even if an operating system event was lost', async () => {
    const value = index(); await value.scan(); const added = write('new/wire.jsonl');
    now += 60000;
    expect(await value.scan()).to.deep.equal([added]);
  });
  it('uses a bounded polling fallback when recursive watching is unsupported', async () => {
    (nativeFs.watch as sinon.SinonStub).throws(new Error('unsupported'));
    const value = index(); await value.scan(); const added = write('new/wire.jsonl');
    const read = sinon.spy(fsp, 'readdir');
    expect(await value.scan()).to.deep.equal([]); expect(read.callCount).to.equal(0);
    now += 30000;
    expect(await value.scan()).to.deep.equal([added]);
  });
  it('avoids recursive watcher emulation on platforms without native recursive events', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    const value = index(); await value.scan();
    expect((nativeFs.watch as sinon.SinonStub).callCount).to.equal(0);
    const added = write('new/wire.jsonl'); now += 30000;
    expect(await value.scan()).to.deep.equal([added]);
  });
  it('recovers a failed watcher and treats unknown events as directory changes', async () => {
    const value = index(); await value.scan(); write('first/wire.jsonl');
    handles[0].emitter.emit('error', new Error('fixture'));
    expect(await value.scan()).to.have.length(1);
    expect(handles[0].close.calledOnce).to.equal(true);
    expect(handles).to.have.length(2);
    write('second/wire.jsonl'); handles[1].listener('change', null);
    expect(await value.scan()).to.have.length(2);
  });
  it('keeps invalidation that arrives during enumeration for the next scan', async () => {
    const value = index();
    const original = fsp.readdir;
    let fired = false;
    sinon.stub(fsp, 'readdir').callsFake(async (...args: any[]) => {
      const result = await original(...args);
      if (!fired) { fired = true; write('late/wire.jsonl'); handles[0].listener('rename', 'late'); }
      return result;
    });
    expect(await value.scan()).to.deep.equal([]);
    expect(await value.scan()).to.have.length(1);
  });
  it('closes watchers on disposal and can resume discovery when reenabled', async () => {
    const value = index(); await value.scan(); value.dispose();
    expect(handles[0].close.calledOnce).to.equal(true);
    write('new/wire.jsonl'); expect(await value.scan()).to.have.length(1);
    expect(handles).to.have.length(2);
  });
  it('refreshes immediately on explicit invalidation without waiting for a watcher', async () => {
    const value = index(); await value.scan(); write('new/wire.jsonl'); value.invalidate();
    expect(await value.scan()).to.have.length(1);
  });
  for (const kind of ['kimi', 'claude']) {
    it(`keeps ${kind} content polling live while directory discovery is cached`, async () => {
      const line = (id: string, input: number) => JSON.stringify(kind === 'kimi'
        ? { type: 'usage.record', time: now, model: 'kimi-k3', usage: { inputOther: input } }
        : { type: 'assistant', timestamp: new Date(now).toISOString(), requestId: id,
          message: { model: 'claude-sonnet-4', usage: { input_tokens: input } } }) + '\n';
      const file = write('session/' + (kind === 'kimi' ? 'wire.jsonl' : 'session.jsonl'), line('a', 10));
      const parser = kind === 'kimi' ? new KimiLocalParser([root],
        { scanSessions: async () => [], getRateLimits: async () => null, invalidate() {} }) : new ClaudeLocalParser('claude', root);
      indexes.push(parser);
      expect(await parser.scanSessions()).to.have.length(1);
      const read = sinon.spy(fsp, 'readdir');
      expect(await parser.scanSessions()).to.have.length(1); expect(read.callCount).to.equal(0);
      fs.appendFileSync(file, line('b', 20));
      expect(await parser.scanSessions()).to.have.length(2);
      fs.unlinkSync(file);
      expect(await parser.scanSessions()).to.have.length(0);
    });
  }
  it('manual service refresh invalidates discovery without invalidating parsed records', () => {
    const refresh = sinon.spy(), invalidate = sinon.spy();
    const service = new LocalUsageService([]);
    service.setProvider({ localUsage: { refresh, invalidate } } as any);
    service.refresh();
    expect(refresh.calledOnce).to.equal(true); expect(invalidate.callCount).to.equal(0);
  });
  it('closes discovery reopened by a pending scan after disposal and allows a later restart', async () => {
    const discovery = index();
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    const service = new LocalUsageService([]); indexes.push(service);
    service.setProvider({ id: 'codex', localUsage: {
      scanSessions: async () => { await blocked; await discovery.scan(); return []; },
      invalidate() {}, dispose: () => discovery.dispose(),
    }, pricing: {} } as any);
    const pending = service.getLocalUsage();
    service.dispose(); finish(); await pending;
    expect(handles).to.have.length(1);
    expect(handles.every(h => h.close.called)).to.equal(true);
    await service.getLocalUsage();
    expect(handles).to.have.length(2);
    expect(handles[1].close.called).to.equal(false);
  });
  for (const kind of ['claude', 'kimi', 'codex']) {
    it(`preserves cached ${kind} usage on temporary stat failures but clears real deletions`, async () => {
      const row = kind === 'kimi' ? { type: 'usage.record', time: now, model: 'kimi-k3', usage: { inputOther: 10 } }
        : kind === 'codex' ? { type: 'event_msg', timestamp: new Date(now).toISOString(), payload: {
          type: 'token_count', info: { total_token_usage: { input_tokens: 10 } } } }
          : { type: 'assistant', timestamp: new Date(now).toISOString(), requestId: 'a',
            message: { model: 'claude-sonnet-4', usage: { input_tokens: 10 } } };
      const file = write('session/' + (kind === 'kimi' ? 'wire.jsonl' : 'session.jsonl'), JSON.stringify(row) + '\n');
      const parser = kind === 'kimi' ? new KimiLocalParser([root],
        { scanSessions: async () => [], getRateLimits: async () => null, invalidate() {} })
        : kind === 'codex' ? new CodexLocalParser(root, path.join(root, 'archive')) : new ClaudeLocalParser('claude', root);
      indexes.push(parser);
      expect((await parser.scanSessions()).map(e => e.inputOther)).to.deep.equal([10]);
      const original = fsp.stat;
      const stat = sinon.stub(fsp, 'stat').callsFake(async (name: string, ...args: any[]) => {
        if (name === file) throw Object.assign(new Error('temporarily unavailable'), { code: 'EACCES' });
        return original(name, ...args);
      });
      expect((await parser.scanSessions()).map(e => e.inputOther)).to.deep.equal([10]);
      stat.restore(); fs.unlinkSync(file);
      expect(await parser.scanSessions()).to.deep.equal([]);
    });
  }
  it('shares cached Codex discovery with quota fallback while keeping archives out of quotas', async () => {
    const row = (pct: number) => JSON.stringify({ type: 'event_msg', timestamp: new Date(now + pct).toISOString(),
      payload: { type: 'token_count', rate_limits: { primary: { used_percent: pct } },
        info: { total_token_usage: { input_tokens: 10, output_tokens: 2 } } } }) + '\n';
    write('active/year/month/session.jsonl', row(10));
    write('archive/old.jsonl', row(90));
    const parser = new (CodexLocalParser as any)(path.join(root, 'active'), path.join(root, 'archive'));
    indexes.push(parser); expect(await parser.scanSessions()).to.have.length(2);
    const read = sinon.spy(fsp, 'readdir');
    await parser.scanSessions();
    expect((await parser.getRateLimits())?.primary?.used_percent).to.equal(10);
    expect(read.callCount).to.equal(0);
    write('active/year/new.jsonl', row(20)); parser.refresh();
    expect((await parser.getRateLimits())?.primary?.used_percent).to.equal(20);
    parser.dispose(); expect(handles.every(h => h.close.called)).to.equal(true);
  });
  it('indexes only Cline storage, reuses discovery, and clears a silently deleted task', async () => {
    const message = (id: number) => JSON.stringify([{ say: 'api_req_started', ts: now + id,
      modelInfo: { modelId: 'glm-5.3' }, text: JSON.stringify({ tokensIn: 10, tokensOut: 2 }) }]);
    const file = write('globalStorage/saoudrizwan.claude-dev/tasks/first/ui_messages.json', message(1));
    write('globalStorage/other-extension/ui_messages.json', message(99));
    write('node_modules/fixture/ui_messages.json', message(98));
    const service = new LocalUsageService([root]); indexes.push(service);
    service.setProvider({ id: 'glm', localUsage: { scanSessions: async () => [], getRateLimits: async () => null, invalidate() {} },
      pricing: { defaultModelName: 'glm-5.3', getPricing: () => ({}), calculateCost: () => 1 } } as any);
    expect((await service.getLocalUsage()).entries).to.have.length(1);
    const read = sinon.spy(fsp, 'readdir');
    expect((await service.getLocalUsage()).entries).to.have.length(1); expect(read.callCount).to.equal(0);
    const originalStat = fsp.stat;
    const stat = sinon.stub(fsp, 'stat').callsFake(async (name: string, ...args: any[]) => {
      if (name === file) throw Object.assign(new Error('temporarily unavailable'), { code: 'EACCES' });
      return originalStat(name, ...args);
    });
    expect((await service.getLocalUsage()).entries).to.have.length(1);
    stat.restore();
    write('globalStorage/saoudrizwan.claude-dev/tasks/second/ui_messages.json', message(2));
    service.refresh(); expect((await service.getLocalUsage()).entries).to.have.length(2);
    fs.unlinkSync(file); expect((await service.getLocalUsage()).entries).to.have.length(1);
    service.dispose(); expect(handles.every(h => h.close.called)).to.equal(true);
  });
  it('releases the old provider discovery resources when switching providers', () => {
    const dispose = sinon.spy();
    const service = new LocalUsageService([]);
    service.setProvider({ localUsage: { dispose, invalidate() {} } } as any);
    service.setProvider({ localUsage: { invalidate() {} } } as any);
    expect(dispose.calledOnce).to.equal(true);
  });
  if (nativeRecursiveWatch) {
    it('discovers real native directory events and releases a deleted root', async () => {
      (nativeFs.watch as sinon.SinonStub).restore();
      const value = index(); await value.scan();
      const file = write('new/deep/wire.jsonl');
      let files: string[] = [];
      for (let attempt = 0; attempt < 100 && files.length === 0; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        files = await value.scan();
      }
      expect(files).to.deep.equal([file]);
      fs.rmSync(root, { recursive: true });
      for (let attempt = 0; attempt < 100 && files.length > 0; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        files = await value.scan();
      }
      expect(files).to.deep.equal([]);
      value.dispose();
    });
  }
});
