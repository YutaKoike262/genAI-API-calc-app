#!/usr/bin/env node
// Gemini Omni で動画を生成し ~/Downloads に保存する。使い方は marketing/README.md。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, extname, basename } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';

const MODEL = 'gemini-omni-1.1-flash';
const USD_PER_SEC_720P = 0.10136; // docs/sheets/video_prices.csv
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

try { process.loadEnvFile(new URL('.env', import.meta.url)); } catch {}

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    service: { type: 'string', short: 's' },        // 出力ファイル名の接頭辞(例: api-cost)
    prompt: { type: 'string', short: 'p' },
    'prompt-file': { type: 'string', short: 'f' },
    image: { type: 'string', short: 'i' },           // 画像→動画(スクショ準拠)
    ratio: { type: 'string', default: '9:16' },
    res: { type: 'string', default: '720p' },
    seconds: { type: 'string', default: '8' },       // 費用概算用。実際の長さはプロンプトで誘導
    out: { type: 'string', default: join(homedir(), 'Downloads') },
    yes: { type: 'boolean', short: 'y', default: false },
  },
});

const key = process.env.GEMINI_API_KEY;
if (!key) { console.error('GEMINI_API_KEY が marketing/.env にありません'); process.exit(1); }
const raw = a.prompt ?? (a['prompt-file'] ? readFileSync(a['prompt-file'], 'utf8') : positionals.join(' '));
// "---" だけの行でセグメント分割。2つ目以降は previous_interaction_id による延長(1つ最大10秒・合計40秒まで)。
const segments = raw.split(/^\s*---\s*$/m).map(t => t.trim()).filter(Boolean);
if (!segments.length) { console.error('プロンプトがありません (-p / -f / 引数)'); process.exit(1); }
if (segments.length > 4) { console.error('セグメントは最大4つ(合計40秒)'); process.exit(1); }

let image = null;
if (a.image) {
  if (!existsSync(a.image)) { console.error(`画像が見つかりません: ${a.image}`); process.exit(1); }
  const mime = MIME[extname(a.image).toLowerCase()];
  if (!mime) { console.error('画像は png/jpg/webp'); process.exit(1); }
  image = { type: 'image', data: readFileSync(a.image).toString('base64'), mime_type: mime };
}

const secs = segments.length === 1 ? Number(a.seconds) : segments.length * 10;
console.log(`model=${MODEL} ratio=${a.ratio} res=${a.res} image=${image ? basename(a.image) : '-'} segments=${segments.length}`);
console.log(`概算: 約$${(secs * USD_PER_SEC_720P).toFixed(2)} (最大${secs}秒・720p換算。1080p/4kは別料金の可能性)`);
if (!a.yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ans = await rl.question('生成しますか? [y/N] '); rl.close();
  if (ans.trim().toLowerCase() !== 'y') { console.log('中止'); process.exit(0); }
}

// MP4 の mvhd から長さ(秒)を読む。ffmpeg 不要。
const mp4Seconds = buf => {
  const i = buf.indexOf('mvhd'); if (i < 0) return null;
  const v = buf[i + 4], o = i + 4 + (v === 1 ? 20 : 12);
  return v === 1 ? Number(buf.readBigUInt64BE(o + 4)) / buf.readUInt32BE(o) : buf.readUInt32BE(o + 4) / buf.readUInt32BE(o);
};

async function call(payload) {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ model: MODEL, ...payload }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { console.error(`API error ${res.status}:`, JSON.stringify(body.error ?? body)); process.exit(1); }
  const video = body.steps?.flatMap(s => s.content ?? []).find(c => c.type === 'video');
  if (!video?.data) { console.error('動画が返りませんでした:', JSON.stringify(body).slice(0, 800)); process.exit(1); }
  return { id: body.id, buf: Buffer.from(video.data, 'base64') };
}

mkdirSync(a.out, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const base = join(a.out, `${a.service ?? 'omni'}-${stamp}`);
const fmt = { type: 'video', aspect_ratio: a.ratio, resolution: a.res };
let prev = null, last = null;
for (const [n, text] of segments.entries()) {
  console.log(`[${n + 1}/${segments.length}] ${n ? '延長' : '生成'}中…(数十秒〜数分)`);
  const r = await call(n
    ? { previous_interaction_id: prev, input: text, response_format: fmt }
    : { input: image ? [image, { type: 'text', text }] : text, response_format: fmt });
  prev = r.id; last = r;
  const part = segments.length > 1 ? `${base}-part${n + 1}.mp4` : `${base}.mp4`;
  writeFileSync(part, r.buf);
  console.log(`  保存: ${part} (${mp4Seconds(r.buf)?.toFixed(1) ?? '?'}秒)`);
}
if (segments.length > 1) {
  writeFileSync(`${base}.mp4`, last.buf);
  console.log(`最終(最後の応答): ${base}.mp4 (${mp4Seconds(last.buf)?.toFixed(1) ?? '?'}秒)`);
  console.log('各partが累積長なら最終ファイルが完成版、区間のみなら part1→N を結合してください。');
}
