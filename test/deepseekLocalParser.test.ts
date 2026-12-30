import { expect } from 'chai';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { DeepseekLocalParser, isOfficialDeepseekDshSource, parseDshAssistantLine } from '../src/providers/deepseek/localParser';

const hasZstd = typeof (zlib as unknown as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync === 'function';
const zstdCompress = (text: string): Buffer =>
  (zlib as unknown as { zstdCompressSync: (b: Buffer) => Buffer }).zstdCompressSync(Buffer.from(text, 'utf8'));

describe('DeepseekLocalParser (DeepSeek Harness)', () => {
  it('accepts only official DeepSeek providers and excludes local llama models', () => {
    expect(isOfficialDeepseekDshSource({ provider: 'deepseek-account' })).to.equal(true);
    expect(isOfficialDeepseekDshSource({ provider: 'deepseek' })).to.equal(true);
    expect(isOfficialDeepseekDshSource({ provider: 'deepseek-official' })).to.equal(true);
    expect(isOfficialDeepseekDshSource({ provider: 'llama' })).to.equal(false);
    expect(isOfficialDeepseekDshSource({ provider: 123 })).to.equal(false);
    expect(isOfficialDeepseekDshSource(Object.create(null))).to.equal(false);
    expect(isOfficialDeepseekDshSource(null)).to.equal(false);
  });

  it('parses official assistant/message usage and rejects llama, zero-token, malformed, and invalid timestamps', () => {
    const now = Date.now();
    const official = JSON.stringify({
      type: 'assistant/message',
      seq: 1,
      time: now,
      data: {
        message: { id: 'm-1', source: { provider: 'deepseek-account', model: 'deepseek-flash' } },
        usage: { inputTokens: '1e3', outputTokens: 446, cacheReadTokens: 14335, cacheWriteTokens: '12abc' },
      },
    });
    expect(parseDshAssistantLine(official)).to.deep.equal({
      timestamp: now,
      inputOther: 1000,
      output: 446,
      inputCacheRead: 14335,
      inputCacheCreation: 0,
      cost: 0,
      messageId: 'dsh:m-1',
      model: 'deepseek-flash',
    });

    const llama = JSON.stringify({
      type: 'assistant/message',
      seq: 2,
      time: now,
      data: {
        message: { id: 'm-2', source: { provider: 'llama', model: 'local-deepseek-v4.1-flash' } },
        usage: { inputTokens: 5000, outputTokens: 500 },
      },
    });
    expect(parseDshAssistantLine(llama)).to.equal(null);

    const zero = JSON.stringify({
      type: 'assistant/message',
      seq: 3,
      time: now,
      data: {
        message: { id: 'm-3', source: { provider: 'deepseek-account', model: 'deepseek-flash' } },
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    });
    expect(parseDshAssistantLine(zero)).to.equal(null);

    const badTime = JSON.stringify({
      type: 'assistant/message',
      seq: 4,
      time: 'invalid',
      data: {
        message: { id: 'm-4', source: { provider: 'deepseek-account', model: 'deepseek-flash' } },
        usage: { inputTokens: 100, outputTokens: 10 },
      },
    });
    expect(parseDshAssistantLine(badTime)).to.equal(null);

    // seq fallback is scoped by session key to avoid cross-file collisions
    const noId = (seq: number) => JSON.stringify({
      type: 'assistant/message',
      seq,
      time: now,
      data: {
        message: { source: { provider: 'deepseek-account', model: 'deepseek-flash' } },
        usage: { inputTokens: 10, outputTokens: 5 },
      },
    });
    expect(parseDshAssistantLine(noId(1), 'sess-a')?.messageId).to.equal('dsh:sess-a:1');
    expect(parseDshAssistantLine(noId(1), 'sess-b')?.messageId).to.equal('dsh:sess-b:1');
    expect(parseDshAssistantLine(noId(Number.NaN), 'sess-a')?.messageId).to.equal(null);
  });

  it('decodes multi-frame zstd, retries partial trailing magic headers, handles truncation, and merges claudeUsage', async function () {
    if (!hasZstd) return this.skip();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ash-dsh-'));
    const sessionDir1 = path.join(dir, 'proj', 'session-1');
    const sessionDir2 = path.join(dir, 'proj', 'session-2');
    await fs.mkdir(sessionDir1, { recursive: true });
    await fs.mkdir(sessionDir2, { recursive: true });
    const file1 = path.join(sessionDir1, 'session.v4.jsonl.zstd');
    const file2 = path.join(sessionDir2, 'session.v4.jsonl.zstd');
    const now = Date.now();
    const msg = (id: string | undefined, seq: number, provider: string, input: number) => JSON.stringify({
      type: 'assistant/message',
      seq,
      time: now,
      data: {
        message: { ...(id ? { id } : {}), source: { provider, model: 'deepseek-flash' } },
        usage: { inputTokens: input, outputTokens: 50, cacheReadTokens: 100 },
      },
    }) + '\n';

    const claudeMock = {
      scanSessions: async () => [{
        timestamp: now, inputOther: 10, output: 5, inputCacheRead: 0, inputCacheCreation: 0,
        cost: 0, messageId: 'claude-1', model: 'deepseek-flash',
      }],
      getRateLimits: async () => null,
      invalidate() {},
    };
    const parser = new DeepseekLocalParser([dir], claudeMock);
    try {
      const f1 = zstdCompress(msg('a1', 1, 'deepseek-account', 200));
      const f2 = zstdCompress(msg('a2', 2, 'deepseek-account', 300));
      const llama = zstdCompress(msg('l1', 3, 'llama', 9999));

      // Write frame 1 + llama + ONLY the first 2 bytes of frame 2's 4-byte magic header
      await fs.writeFile(file1, Buffer.concat([f1, llama, f2.subarray(0, 2)]));
      const first = await parser.scanSessions({ dataRetentionDays: 365 });
      expect(first.map(e => e.messageId)).to.deep.equal(['dsh:a1', 'claude-1']);

      // Complete frame 2: must NOT lose frame 2 even though its partial header was seen earlier
      await fs.appendFile(file1, f2.subarray(2));
      const second = await parser.scanSessions({ dataRetentionDays: 365 });
      expect(second.map(e => e.messageId)).to.deep.equal(['dsh:a1', 'dsh:a2', 'claude-1']);

      // Partial trailing frame (>= 4 bytes) must preserve preceding frames and retry once completed
      const f3 = zstdCompress(msg('a3', 4, 'deepseek-account', 400));
      const splitAt = Math.min(f3.length - 1, Math.max(6, Math.floor(f3.length / 2)));
      await fs.appendFile(file1, f3.subarray(0, splitAt));
      const mid = await parser.scanSessions({ dataRetentionDays: 365 });
      expect(mid.map(e => e.messageId)).to.deep.equal(['dsh:a1', 'dsh:a2', 'claude-1']);
      await fs.appendFile(file1, f3.subarray(splitAt));
      const done = await parser.scanSessions({ dataRetentionDays: 365 });
      expect(done.map(e => e.messageId)).to.deep.equal(['dsh:a1', 'dsh:a2', 'dsh:a3', 'claude-1']);

      // Truncate & rewrite file1 with new content: must reset instead of keeping stale entries
      await fs.writeFile(file1, zstdCompress(msg('fresh', 1, 'deepseek-account', 50)));
      const third = await parser.scanSessions({ dataRetentionDays: 365 });
      expect(third.map(e => e.messageId)).to.deep.equal(['dsh:fresh', 'claude-1']);

      // Two files with identical seq=1 and no message.id must not collide
      await fs.writeFile(file1, zstdCompress(msg(undefined, 1, 'deepseek-account', 11)));
      await fs.writeFile(file2, zstdCompress(msg(undefined, 1, 'deepseek-account', 22)));
      const fourth = await parser.scanSessions({ dataRetentionDays: 365 });
      expect(fourth.map(e => e.messageId).sort()).to.deep.equal(['claude-1', 'dsh:session-1:1', 'dsh:session-2:1']);
    } finally {
      parser.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
