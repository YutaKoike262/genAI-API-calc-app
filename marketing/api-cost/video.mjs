#!/usr/bin/env node
// 実サイトをスマホ枠に入れて縦型(1080x1920)で録画し、TikTok風の日本語テロップを重ねて mp4 で保存する。
// 使い方: node video.mjs [出力先ディレクトリ]   (playwright-core / ローカルChrome / ffmpeg が必要。フォント取得にネット接続)
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const SITE = 'https://zinsei-lab.com/api-cost/';
const OUT = process.argv[2] ?? join(homedir(), 'Downloads');
const TMP = join(tmpdir(), `api-cost-rec-${Date.now()}`);
mkdirSync(TMP, { recursive: true }); mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'ja-JP' });
await ctx.addInitScript(() => {   // 全フレームに効く(サイト側のオリジンの localStorage)
  localStorage.setItem('api-meter-consent-v1', JSON.stringify({ version: 1, analytics: false, ads: false }));
  localStorage.setItem('api-meter-theme', 'dark');
});
const p = await ctx.newPage();

// 外側ページ: 背景 + テロップ + スマホ枠(中にサイトを iframe で表示。360x640 のモバイルレイアウトのまま縮小)
const SHELL = `<!doctype html><meta name="viewport" content="width=360,initial-scale=1"><style>
  @import url('https://fonts.googleapis.com/css2?family=Dela+Gothic+One&display=swap');
  html,body{margin:0;height:100%;overflow:hidden;background:#070b16}
  body{background:radial-gradient(120% 70% at 50% 0%,#2a1a5e 0%,#101a3a 45%,#070b16 100%);font-family:-apple-system,"Hiragino Sans",sans-serif}
  #cap{position:absolute;left:0;right:0;top:0;height:112px;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:0 14px;transition:opacity .2s}
  #cap .s{display:inline-block;background:#fe2c55;color:#fff;font-size:12px;font-weight:800;padding:3px 11px;border-radius:999px;margin-bottom:5px;letter-spacing:.04em}
  #cap .m{font-family:"Dela Gothic One","Hiragino Sans",sans-serif;font-size:25px;line-height:1.28;color:#fff;letter-spacing:.02em;-webkit-text-stroke:9px #000;paint-order:stroke fill}
  #cap .y{color:#ffe14d}
  #phone{position:absolute;left:50%;top:116px;transform:translateX(-50%);padding:6px;border-radius:32px;background:#1b2030;
         box-shadow:0 0 0 2px #3a4160,0 18px 50px rgba(0,0,0,.65),0 0 60px rgba(70,120,255,.25)}
  #screen{width:281px;height:499px;overflow:hidden;border-radius:26px;background:#000;position:relative}
  iframe{position:absolute;left:0;top:0;width:360px;height:640px;border:0;transform:scale(.78);transform-origin:0 0}
</style><div id="cap"></div><div id="phone"><div id="screen"><iframe src="${SITE}"></iframe></div></div>`;
// 外側もサイトと同一オリジンに置く(別オリジンだと iframe 内の localStorage が効かず同意ダイアログが出る)
await p.goto(SITE + 'privacy.html', { waitUntil: 'domcontentloaded' });
await p.evaluate(h => { document.open(); document.write(h); document.close(); }, SHELL);
await p.waitForLoadState('networkidle');
let fr; for (let i = 0; i < 50 && !fr; i++) { fr = p.frames().find(f => f !== p.mainFrame() && f.url().startsWith(SITE)); await p.waitForTimeout(100); }
await fr.waitForLoadState('networkidle'); await fr.waitForSelector('#perReq', { state: 'attached' });
await fr.addStyleTag({ content: `#dataStatus,ins.adsbygoogle,.ad{display:none!important}
  .hl{outline:3px solid #3b9dff!important;outline-offset:4px;border-radius:12px;animation:pulse 1s ease-in-out infinite}
  @keyframes pulse{50%{outline-color:#9fd0ff;box-shadow:0 0 24px #3b9dff88}}` });
await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(400);

const wait = ms => p.waitForTimeout(ms);
const cap = (m, s = '') => p.evaluate(([m, s]) => new Promise(res => { const c = document.getElementById('cap'); c.style.opacity = 0;
  setTimeout(async () => { c.innerHTML = (s ? `<div class="s">${s}</div>` : '') + `<div class="m">${m}</div>`;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); await document.fonts.ready; c.style.opacity = 1; res(); }, 200); }), [m, s]);
const hl = sel => fr.evaluate(s => { document.querySelectorAll('.hl').forEach(e => e.classList.remove('hl')); if (s) document.querySelector(s)?.classList.add('hl'); }, sel);
const glide = (sel, off = 12, ms = 900) => fr.evaluate(([s, o, d]) => new Promise(res => {
  const y0 = scrollY, y1 = Math.max(0, document.querySelector(s).getBoundingClientRect().top + y0 - o), t0 = performance.now();
  const f = t => { const k = Math.min(1, (t - t0) / d), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; scrollTo(0, y0 + (y1 - y0) * e); k < 1 ? requestAnimationFrame(f) : res(); };
  requestAnimationFrame(f); }), [sel, off, ms]);
const top = () => fr.evaluate(() => scrollTo({ top: 0, behavior: 'smooth' }));
const prov = async n => { await fr.evaluate(() => scrollTo(0, 0)); await wait(150); await fr.getByRole('tab', { name: n }).dispatchEvent('click'); await wait(200); };
const model = async id => { await fr.locator('#model').selectOption(id); await wait(200); await glide('#perReq', 12, 500); };

// 3x(1080x1920)の実解像度スクショを連続取得してフレームにする
const frames = []; let rec = true;
const grab = (async () => { while (rec) { const t = Date.now() / 1000;
  const buf = await p.screenshot({ type: 'jpeg', quality: 92 }).catch(() => null); if (!buf) break;
  const file = join(TMP, `f${String(frames.length).padStart(6, '0')}.jpg`); writeFileSync(file, buf); frames.push({ t, file }); } })();
await wait(300);

// 台本(約15秒)
// 1. フック
await cap('そのAPI、<span class="y">月いくら</span>か<br>即答できる?', 'LLM API 料金メーター'); await wait(1400);
// 2. Claude
await cap('Claude Sonnet 5.5<br>月 <span class="y">約27,090円</span>', '出力800トークン × 1日500回'); await hl('#monthly'); await glide('#perReq', 12, 700); await wait(1000);
// 3. GPT
await cap('GPT-6 Astra<br>月 <span class="y">約135,450円</span>', '同じ条件で切り替えると…');
await prov('ChatGPT'); await model('gpt-6-astra'); await hl('#monthly'); await wait(1000);
// 4. Haiku
await cap('Claude Haiku 5.5<br>月 <span class="y">約1,355円</span>', '桁が違う');
await prov('Claude'); await model('claude-haiku-5-5'); await hl('#monthly'); await wait(1000);
// 5. 動画
await cap('動画8秒でも<br><span class="y">約122円</span>', '画像・動画・音声もOK');
await prov('Gemini'); await model('gemini-omni-1.1-flash'); await hl('#monthly'); await wait(1000);
// 6. CTA
await hl(null); await top(); await cap('<span class="y">無料・登録不要</span><br>プロフィールのリンクから', 'zinsei-lab.com/api-cost'); await wait(2000);

await wait(300); rec = false; await grab; await ctx.close(); await browser.close();
const list = join(TMP, 'list.txt');
writeFileSync(list, frames.map((f, i) => `file '${f.file}'\nduration ${((frames[i + 1]?.t ?? f.t + 0.5) - f.t).toFixed(4)}`).join('\n') + `\nfile '${frames.at(-1).file}'\n`);
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const mp4 = join(OUT, `api-cost-demo-${stamp}.mp4`);
execFileSync('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-movflags', '+faststart', mp4], { stdio: 'ignore' });
rmSync(TMP, { recursive: true, force: true });
console.log(`保存しました: ${mp4}`);
