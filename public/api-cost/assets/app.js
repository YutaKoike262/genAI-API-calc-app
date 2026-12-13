import { loadData } from './data.js?v=20261213-nanobanana3';
import { createEngine } from './core.js?v=20261028-omni';
import { initTelemetry, sendEvent } from './telemetry.js?v=20261028-omni';
import { CONFIG } from '../config.js?v=20261028-omni';
import { setupTheme } from './theme.js?v=20261028-omni';
setupTheme();
const $ = id => document.getElementById(id);
async function main() {
const { data: DATA, fallback } = await loadData(CONFIG);
const {limits,normalizeValues,rowsFor,effortRow,defaults,estTokens,num,usd,yen,maxOut,calc,buildRequest,genCode,shareUrl,parseShare} = createEngine(DATA);
const modelById = id => DATA.models.find(m => m.id === id);
const state = {model:modelById(DATA.default_model),vals:{},lang:'python',generated:null,withPrompt:false};
const track = (name, params) => sendEvent(name, {dataset_version:DATA.meta.dataset_version,...params});
$('dataStatus').textContent = (fallback ? '公開CSVを読み込めないため、予備データを表示しています。' : '公開CSVから料金データを読み込みました。') + (DATA.meta.data_note || '');
$('dataStatus').className = fallback ? 'note warn' : 'note info';

/* ======================================================================
   7. 描画
   ====================================================================== */
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => { if (k === "on") Object.entries(v).forEach(([ev, fn]) => e.addEventListener(ev, fn)); else if (v !== null && v !== undefined) e.setAttribute(k, v); });
  kids.forEach(k => e.append(k));
  return e;
}
function fieldFor(p) { // params の ui_type から入力部品を作る
  const id = "p-" + p.id, v = state.vals[p.id], bounds = limits(state.model, p);
  if (p.ui === "number") {
    const input = el("input", { id, type: "number", min: bounds.min, max: bounds.max, step: 1, inputmode: "numeric" });
    input.value = v;
    input.addEventListener("input", () => { state.vals = normalizeValues(state.model, {...state.vals, [p.id]: input.value}); update(); });
    input.addEventListener("change", () => { input.value = state.vals[p.id]; track("change_param", { param: p.id, value: state.vals[p.id] }); });
    return el("div", { class: "row" }, el("label", { for: id }, p.id === 'max_output' && state.model.kind === 'image' ? '追加のテキスト・思考トークン / 回' : p.label), input, el("span", { class: "unit" }, p.unit || ""));
  }
  if (p.ui === "select") {
    const er = rowsFor(state.model).find(r => r.param === p.id), sel = el("select", { id });
    er.values.split("|").forEach(x => { const o = el("option", { value: x }, x + (x === er.def ? "（初期値）" : "")); sel.append(o); });
    sel.value = v;
    sel.addEventListener("change", () => { state.vals = normalizeValues(state.model, {...state.vals,[p.id]:sel.value}); update(); track("change_param", { param: p.id, value: sel.value }); });
    return el("div", { class: "row" }, el("label", { for: id }, p.label), sel);
  }
  if (p.ui === "textarea" || p.ui === "text") {
    const ta = el(p.ui === "text" ? "input" : "textarea", { id, placeholder: p.placeholder || "" }); ta.value = v || "";
    ta.addEventListener("input", () => { state.vals[p.id] = ta.value; update(); });
    ta.addEventListener("change", () => track("change_param", {param:p.id}));
    return el("div", { class: "area" }, el("label", { class: "lbl", for: id }, p.label), ta);
  }
  if (p.ui === "toggle") {
    const sw = el("button", { type: "button", class: "sw", role: "switch", "aria-checked": String(!!v), "aria-labelledby": "l-" + p.id });
    if (p.id === "batch" && !state.model.batch_tiers.length) { sw.disabled = true; sw.title = "このモデルのバッチ料金は未登録です"; }
    sw.addEventListener("click", () => { state.vals[p.id] = !state.vals[p.id]; sw.setAttribute("aria-checked", String(state.vals[p.id])); update(); track("change_param", { param: p.id, value: state.vals[p.id] }); });
    return el("div", { class: "row" }, el("span", { class: "lbl", id: "l-" + p.id }, p.label), sw);
  }
}
function visibleParams(m) {
  if (m.kind === 'image') return ['image_count','image_size','requests_per_day','max_output','batch'];
  if (m.kind === 'video') return ['video_duration','requests_per_day'];
  if (m.kind === 'speech') return ['speech_seconds','requests_per_day','batch'];
  return DATA.params.filter(p => !['image_count','image_size','video_duration','video_resolution','speech_seconds'].includes(p.id)).map(p => p.id);
}
function renderForm() {
  const prov = $("providers"); prov.textContent = "";
  Object.entries(DATA.providers).filter(([k]) => DATA.models.some(m => m.p === k)).forEach(([k, pv]) => {
    const b = el("button", { type: "button", role: "tab", "aria-selected": String(state.model.p === k) }, pv.name);
    b.addEventListener("click", () => { selectModel(DATA.models.find(m => m.p === k)); track("select_provider", { provider: k }); });
    prov.append(b);
  });
  const sel = $("model"); sel.textContent = "";
  DATA.models.filter(m => m.p === state.model.p).forEach(m => {
    const rate = m.kind === 'video' ? `$${m.video_prices.find(r => r.resolution === '720p').price} / 秒から` : m.kind === 'image' ? `$${m.image_prices.find(r => r.image_size === '1K' && r.mode === 'standard').price} / 枚から` : m.kind === 'speech' ? `$${m.tiers[0].output} / 100万音声トークン` : `$${m.tiers[0].input} / $${m.tiers[0].output}`;
    sel.append(el("option", { value: m.id }, `${m.label}${m.needs_review ? "（要確認）" : ""}　${rate}`));
  });
  sel.value = state.model.id;
  const m = state.model;
  $("modelFtr").textContent = m.kind === 'video' ? `${m.id}・720p動画の生成秒数と入力文で概算` : m.kind === 'speech' ? `${m.id}・入力テキストと生成音声のトークン数から概算` : m.kind === 'image' ? `${m.id}・入力テキスト、画像の枚数とサイズで概算` : m.id + "・単価は入力 / 出力、USD / 100万トークン" + (m.tiers.length > 1 ? "・入力 " + m.tiers[0].upTo.toLocaleString() + " トークン超は高料金" : "") + (m.future ? "・" + m.future.from + " から料金変更予定" : "");
  $("promptTitle").textContent = m.kind === 'video' ? '動画の説明' : m.kind === 'speech' ? '読み上げる文章' : m.kind === 'image' ? '画像の説明' : 'プロンプト';
  $("p-prompt").setAttribute('aria-label', $("promptTitle").textContent);
  $("p-prompt").value = state.vals.prompt;
  const visible = visibleParams(m);
  const basic = $("basic"); basic.textContent = "";
  DATA.params.filter(p => visible.includes(p.id) && p.group === 'basic' && !(m.kind === 'image' && p.id === 'max_output')).forEach(p => basic.append(fieldFor(p), ...(p.help ? [el("div",{class:"ftr"},p.help)] : [])));
  const adv = $("advBody"); adv.textContent = "";
  const advanced = DATA.params.filter(p => visible.includes(p.id) && (p.group === 'advanced' || m.kind === 'image' && p.id === 'max_output'));
  advanced.forEach(p => adv.append(fieldFor(p), ...(p.help ? [el("div",{class:"ftr"},p.help)] : [])));
  $("advSection").hidden = !advanced.length;
  $("usageNote").hidden = m.kind !== 'text';
  $("advNote").hidden = m.kind !== 'text';
  const codeAvailable = m.kind === 'text';
  $("genBtn").hidden = $("barGen").hidden = $("codeCard").hidden = !codeAvailable;
}
function selectModel(m) {
  const previousDaily = state.vals.requests_per_day;
  const dailyWasDefault = previousDaily === defaults(state.model).requests_per_day;
  state.vals = m.kind === state.model.kind ? normalizeValues(m, state.vals) : normalizeValues(m, {...defaults(m), ...(dailyWasDefault ? {} : {requests_per_day:previousDaily})});
  state.model = m; renderForm(); update();
}

function update() {
  const m = state.model, v = state.vals, pv = DATA.providers[m.p], r = calc(m, v, m.tiers);
  $("mLabel").textContent = m.label;
  $("monthly").textContent = $("barMonthly").textContent = usd(r.monthly);
  $("monthlyJpy").textContent = yen(r.monthly);
  $("perReq").textContent = usd(r.perReq); $("perReqJpy").textContent = '約' + Math.round(r.perReq * DATA.meta.fx_usdjpy).toLocaleString('ja-JP') + '円 / 回';
  $("requestCount").textContent = r.monthReq.toLocaleString('ja-JP') + ' 回'; $("perK").textContent = usd(r.perReq * 1000);
  let rows;
  if (m.kind === 'video') rows = [["入力テキスト", `$${r.t.input} / 100万トークン`, r.cIn],[`動画生成（${r.videoSeconds}秒・720p）`, `$${r.videoRate.price} / 秒`, r.cVideo]];
  else if (m.kind === 'speech') rows = [["入力テキスト", `$${r.t.input} / 100万トークン`, r.cIn], [`生成音声（${r.speechSeconds}秒）`, `$${r.t.output} / 100万音声トークン`, r.cOut]];
  else if (m.kind === 'image') rows = [["入力テキスト", `$${r.t.input} / 100万トークン`, r.cIn], [`画像生成（${r.imageRate.image_size} × ${r.imageCount}枚）`, `$${r.imageRate.price} / 枚`, r.cImage]];
  else rows = [["入力", `$${r.t.input} / 100万`, r.cIn], ["キャッシュ読み出し", `$${r.t.cache} / 100万`, r.cCache], ["出力（思考込み）", `$${r.t.output} / 100万`, r.cOut],
    ["Web検索", `$${pv.web_search_per_1k} / 1,000回` + (pv.web_search_free ? `・月${pv.web_search_free.toLocaleString()}回無料` : ""), r.cSearch]];
  if (m.kind === 'image' && num(v.max_output)) rows.push(["追加テキスト・思考", `$${r.t.output} / 100万トークン`, r.cOut]);
  $("breakdown").replaceChildren(...rows.map(([k, rate, val]) => el("div", {}, el("span", {}, k + " ", el("small", {}, rate)), el("span", {}, usd(val)))));
  const showFuture = m.future && (!v.batch || m.future.batch_tiers.length);
  $("future").hidden = !showFuture;
  if (showFuture) { const r2 = calc(m, v, m.future.tiers, m.future.batch_tiers); $("future").textContent = `${m.future.from} 以降の公表価格では月額 ${usd(r2.monthly)}（${yen(r2.monthly)}）`; }
  $("longNote").hidden = m.kind !== 'text' || !r.long;
  if (r.long) $("longNote").textContent = `入力が ${m.tiers[0].upTo.toLocaleString()} トークンを超えるため、長い入力向けの料金で計算しています。`;
  const source = el('a',{href:r.t.source_url || pv.pricing_url,target:'_blank',rel:'noopener noreferrer'},pv.vendor + ' 公式料金ページ');
  $('source').replaceChildren('出典: ', source, `（${m.checked_at || '確認日未登録'} 確認）` + (m.needs_review ? '・要確認（30日以上経過または確認日未登録）' : '') + (v.batch ? '・バッチ料金適用' : ''));
  $("tokFtr").textContent = m.kind === 'video' ? `動画 ${r.videoSeconds}秒・${r.videoRate.resolution}を1回に1本生成。` : m.kind === 'speech' ? `音声出力 ${r.speechSeconds}秒 × ${m.audio_tokens_per_second}トークン/秒 = ${r.speechSeconds * m.audio_tokens_per_second}トークン / 回。入力文章は約${r.inTok}トークンとして概算。` : m.kind === 'image' ? `画像 ${r.imageCount}枚・${r.imageRate.image_size}。説明文は約${r.inTok}トークンとして概算。` : `入力トークン概算 / 回: プロンプト ${estTokens(v.prompt).toLocaleString()} + システム ${estTokens(v.system).toLocaleString()} + その他 ${num(v.extra_input).toLocaleString()} = ${r.inTok.toLocaleString()}（目安）`;
  $("resultNote").textContent = m.kind === 'video' ? '公式料金の720p出力トークン換算値（$0.10136/秒）と入力文を含む目安です。実際のトークン使用量で請求額は変わります。' : m.kind === 'speech' ? '音声トークンは生成秒数からの概算です。実際の使用量で請求額は変わります。' : m.kind === 'image' ? '画像生成の単価に加え、説明文の入力トークンを概算しています。' : '';
  $("resultNote").hidden = m.kind === 'text';
  const bits = m.kind === 'video' ? [`${r.videoSeconds}秒`, '720p'] : m.kind === 'speech' ? [`${r.speechSeconds}秒`, ...(v.batch ? ['バッチ'] : [])] : m.kind === 'image' ? [`${r.imageCount}枚`,r.imageRate.image_size,...(num(v.max_output) ? ['追加出力あり'] : []),...(v.batch ? ['バッチ'] : [])] : [v.effort];
  if (m.kind === 'text') { if (String(v.system || "").trim()) bits.push("システム"); if (num(v.cache)) bits.push(`キャッシュ ${v.cache}%`); if (num(v.web_search)) bits.push(`検索 ×${Math.floor(num(v.web_search))}`); if (v.batch) bits.push("バッチ"); }
  $("advSum").textContent = bits.join("・");
  $("shareUrl").textContent = shareUrl(m, v, state.withPrompt);
  $("shareNote").textContent = state.withPrompt ? "プロンプトもURLに入ります。社内情報や個人情報が含まれていないか確認してください。" : "URLには設定値だけが入ります。金額は開いた時点の料金で計算し直されます。";
  const shared = new URL($('shareUrl').textContent);
  const fields = DATA.params.filter(p => p.share_key && shared.searchParams.has(p.share_key)).map(p => p.label);
  $('shareFields').textContent = '共有する項目: モデル・料金データの版' + (fields.length ? '・' + fields.join('・') : '') + '（省略した設定は初期値）';
  const omitted = DATA.params.filter(p => p.share_optin && Array.from(state.vals[p.id] || '').length > 1000);
  if (state.withPrompt && omitted.length) $('shareNote').textContent += ' 1,000文字を超える ' + omitted.map(p => p.label).join('・') + ' は含めません。';
  const g = state.generated;
  $('stale').hidden = !g || g.snap === snapshot();
  update.monthly = r.monthly;
  clearTimeout(update.t); update.t = setTimeout(() => track("view_estimate", { model: m.id, monthly_usd: Math.round(r.monthly * 100) / 100, mode: v.batch ? "batch" : "standard" }), 1200);
}
const snapshot = () => JSON.stringify({ m: state.model.id, v: state.vals });

function renderLangs() {
  $("langs").replaceChildren(...[["python", "Python"], ["curl", "curl"], ["js", "JS"]].map(([k, n]) => {
    const b = el("button", { type: "button", role: "tab", "aria-selected": String(state.lang === k) }, n);
    b.addEventListener("click", () => { state.lang = k; renderLangs(); renderCode(); track("switch_lang", { lang: k, model: state.model.id }); });
    return b;
  }));
}
function renderCode() {
  const g = state.generated; if (!g) return;
  const m = modelById(g.m);
  $("code").textContent = genCode(state.lang, m, g.v);
  $("codeMeta").textContent = `${m.id}・${g.at} 生成`;
  const on = (b, t) => el("span", { class: b ? "chip on" : "chip" }, t);
  $("included").replaceChildren(on(true, "推論 " + g.v.effort), on(true, "上限 " + maxOut(m, g.v).toLocaleString() + " トークン"), on(!!String(g.v.system || "").trim(), "システムプロンプト"),
    on(num(g.v.cache) > 0, "キャッシュ"), on(num(g.v.web_search) > 0, "Web検索"), on(!!g.v.batch, "バッチ"));
  $("copyBtn").disabled = false;
}
function generate(source) {
  state.generated = { m: state.model.id, v: JSON.parse(JSON.stringify(state.vals)), at: new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }), snap: snapshot() };
  renderCode(); update();
  const v = state.vals;
  track("generate_code", { provider: state.model.p, model: state.model.id, lang: state.lang, mode: v.batch ? "batch" : "standard", system: !!String(v.system || "").trim(), cache: num(v.cache) > 0, search: num(v.web_search) > 0, source });
  if (source === "bar") $("code").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
}
async function copyText(text, btn, done) {
  try { await navigator.clipboard.writeText(text); const o = btn.textContent; btn.textContent = done; setTimeout(() => btn.textContent = o, 1800); return true; } catch (e) { $("restoreNote").hidden=false; $("restoreNote").textContent="コピーできませんでした。表示されているテキストを選択してコピーしてください。"; return false; }
}
function applyShare(url, source) {
  const r = parseShare(url);
  if (!r) { $("restoreNote").hidden = false; $("restoreNote").textContent = "URLを読み取れませんでした。"; return; }
  state.model = r.m; state.vals = r.vals; renderForm(); update();
  $("restoreNote").hidden = false;
  $("restoreNote").textContent = `共有された見積もりを表示しています（復元 ${r.ok} 件` + (r.bad ? `、無効な値 ${r.bad} 件は初期値に戻しました` : "") + "）。" + (r.stale ? "料金データが更新されたため、共有時と金額が異なる場合があります。" : "");
  track("open_shared", { model: r.m.id, restored_count: r.ok, ignored_count: r.bad, source });
}

/* ======================================================================
   8. イベント
   ====================================================================== */
$("checked").textContent = DATA.meta.updated_at;
$("fxText").textContent = DATA.meta.fx_usdjpy;
$("model").addEventListener("change", e => { selectModel(modelById(e.target.value)); track("select_model", { provider: state.model.p, model: state.model.id }); });
$("p-prompt").addEventListener("input", e => { state.vals.prompt = e.target.value; update(); });
$("p-prompt").addEventListener("change", () => track("change_param", {param:"prompt"}));
$("advBtn").addEventListener("click", () => {
  const open = $("advBtn").getAttribute("aria-expanded") !== "true";
  $("advBtn").setAttribute("aria-expanded", String(open)); $("advBody").hidden = !open;
  if (open) track("open_advanced", { model: state.model.id });
});
$("genBtn").addEventListener("click", () => generate("main"));
$("barGen").addEventListener("click", () => generate("bar"));
$("regen").addEventListener("click", () => generate("stale_banner"));
$("copyBtn").addEventListener("click", async () => {
  const g = state.generated; if (!g) return;
  if (!await copyText($("code").textContent, $("copyBtn"), "コピー済み")) return;
  track("copy_snippet", { provider: modelById(g.m).p, model: g.m, lang: state.lang, mode: g.v.batch ? "batch" : "standard" });
});
$("optin").addEventListener("click", () => { state.withPrompt = !state.withPrompt; $("optin").setAttribute("aria-checked", String(state.withPrompt)); update(); });
$("shareBtn").addEventListener("click", async () => {
  const url = shareUrl(state.model, state.vals, state.withPrompt);
  let shared = false;
  if (navigator.share && matchMedia("(max-width: 939px)").matches) { try { await navigator.share({ title: "API料金の見積もり", url }); shared = true; } catch (e) { if (e.name === "AbortError") return; } }
  if (!shared) shared = await copyText(url, $("shareBtn"), "コピーしました");
  if (!shared) return;
  track("share_estimate", { model: state.model.id, monthly_usd: Math.round(update.monthly * 100) / 100, with_prompt: state.withPrompt });
});
$("pasteBtn").addEventListener("click", () => applyShare($("pasteIn").value || shareUrl(state.model, state.vals, state.withPrompt), "paste"));

/* 初期化: URLに m= があれば共有された見積もりとして復元 */
const incomingUrl = location.href;
initTelemetry(CONFIG);
state.vals = defaults(state.model);
renderForm(); renderLangs(); update();
if (new URL(incomingUrl).searchParams.has("m")) applyShare(incomingUrl, "url");
$('genBtn').disabled = $('barGen').disabled = false;
}
main().catch(error => { console.error(error); $('dataStatus').textContent='料金データを読み込めませんでした。接続を確認してページを再読み込みしてください。'; $('dataStatus').className='note warn'; });
