// 人气雷达 by 空闲 · 数据转发（Cloudflare Pages 高级模式）
// 拖拽上传不支持 functions 文件夹，但支持 _worker.js，所以转发逻辑放这里，这个文件不能少。
// GET /api/hot-sources      -> 热点榜上游接口，边缘缓存 15 秒
// GET /api/hot-money-radar  -> 龙虎榜上游接口（可带 ?date=YYYY-MM-DD），边缘缓存 1 小时，历史日期 7 天
// GET /api/yidong?type=hot|index|many|zdjk -> 异动提醒：开盘啦偏离值四接口，边缘缓存 30 秒
// 其余请求交给静态资源。上游是未公开接口、无跨域支持，靠这里转发+缓存，不要改成高频刷新。
const HOT_UPSTREAM = "https://ashareradar.com/api/hot-sources";
const LONGHU_UPSTREAM = "https://ashareradar.com/api/hot-money-radar";
const YIDONG_BASE =
  "https://apphq.longhuvip.com/w1/api/index.php?c=StockBidYiDong&apiv=w34&PhoneOSNew=1&VerSion=5.15.0.2&Token=0&UserID=0&a=";
const YIDONG_METHODS = {
  hot: "GetPianLiZhi_Hot",
  index: "GetPianLiZhi_Index",
  many: "GetPianLiZhi_Many",
  zdjk: "GetYDTP_ZDJK_Today",
};
const STATS_PW_HASH = "aee9d983cb413e03ec97e4e361931fe9414d6cebca1b6327c1250edac26d049c";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// CPU 优化（2026-12-26）：免费版 10ms CPU/请求。非交易时段数据不变，
// 缓存拉长到分钟级；缓存键带交易时段桶，开盘自动切桶不会吃到盘前旧缓存。
const SH_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai",
  weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
let _tradingMemo = { min: -1, val: false };
function inTrading() {
  const min = Math.floor(Date.now() / 60000);
  if (_tradingMemo.min === min) return _tradingMemo.val;
  const p = SH_FMT.formatToParts(new Date());
  const g = (k) => (p.find((x) => x.type === k) || {}).value || "";
  const hm = g("hour") + g("minute");
  const val = g("weekday") !== "Sat" && g("weekday") !== "Sun" &&
    ((hm >= "0915" && hm <= "1130") || (hm >= "1300" && hm <= "1505"));
  _tradingMemo = { min, val };
  return val;
}
function ttl(tradingSec, offSec) { return inTrading() ? tradingSec : offSec; }
function tb() { return inTrading() ? "1" : "0"; }

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/stats/")) {
      const statsResp = await handleStats(request, env, url, ctx);
      if (statsResp) return statsResp;
    }
    if (url.pathname === "/api/hot-sources") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      return proxy(request, ctx, {
        upstream: HOT_UPSTREAM,
        referer: "https://ashareradar.com/?tab=hot",
        cacheSeconds: ttl(60, 300),
        staleSeconds: 60,
        cachePath: "/api/hot-sources?tb=" + tb(),
        checkText: (t) => /"sources"\s*:\s*\[\s*\{/.test(t) ? null : "数据源返回空数据",
      });
    }
    if (url.pathname === "/api/hot-money-radar") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      return handleLonghu(request, url, ctx);
    }
    if (url.pathname === "/api/ztpool") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const date = url.searchParams.get("date") || "";
      if (!isValidDate(date)) return json({ error: "日期格式不对，要 2026-12-22 这样" }, 400);
      const isHistory = date < shanghaiToday();
      return proxy(request, ctx, {
        upstream: "https://push2ex.eastmoney.com/getTopicZTPool?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=10000&sort=fbt%3Aasc&date=" + date.replace(/-/g, ""),
        referer: "https://quote.eastmoney.com/",
        cacheSeconds: isHistory ? 7 * 24 * 3600 : ttl(120, 600),
        staleSeconds: isHistory ? 3600 : 120,
        cachePath: "/api/ztpool?date=" + date + "&tb=" + tb(),
        checkText: (t) => /"pool"\s*:\s*\[/.test(t) ? null : "涨停池没返回数据",
        skipCacheText: (t) => /"pool"\s*:\s*\[\s*\]/.test(t),
      });
    }
    if (url.pathname === "/api/zbpool") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const date = url.searchParams.get("date") || "";
      if (!isValidDate(date)) return json({ error: "日期格式不对，要 2026-12-22 这样" }, 400);
      const isHistory = date < shanghaiToday();
      return proxy(request, ctx, {
        upstream: "https://push2ex.eastmoney.com/getTopicZBPool?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=10000&sort=fbt%3Aasc&date=" + date.replace(/-/g, ""),
        referer: "https://quote.eastmoney.com/",
        cacheSeconds: isHistory ? 7 * 24 * 3600 : ttl(120, 600),
        staleSeconds: isHistory ? 3600 : 120,
        cachePath: "/api/zbpool?date=" + date + "&tb=" + tb(),
        checkText: (t) => /"pool"\s*:\s*\[/.test(t) ? null : "炸板池没返回数据",
        skipCacheText: (t) => /"pool"\s*:\s*\[\s*\]/.test(t),
      });
    }
    if (url.pathname === "/api/dtpool") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const date = url.searchParams.get("date") || "";
      if (!isValidDate(date)) return json({ error: "日期格式不对，要 2026-12-22 这样" }, 400);
      const isHistory = date < shanghaiToday();
      return proxy(request, ctx, {
        upstream: "https://push2ex.eastmoney.com/getTopicDTPool?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=10000&sort=fund%3Aasc&date=" + date.replace(/-/g, ""),
        referer: "https://quote.eastmoney.com/",
        cacheSeconds: isHistory ? 7 * 24 * 3600 : ttl(120, 600),
        staleSeconds: isHistory ? 3600 : 120,
        cachePath: "/api/dtpool?date=" + date + "&tb=" + tb(),
        checkText: (t) => /"pool"\s*:\s*\[/.test(t) ? null : "跌停池没返回数据",
        skipCacheText: (t) => /"pool"\s*:\s*\[\s*\]/.test(t),
      });
    }
    if (url.pathname === "/api/market") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      return handleMarket(request, ctx);
    }
    if (url.pathname === "/api/quotes") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const codes = (url.searchParams.get("codes") || "").split(",").filter(Boolean);
      if (!codes.length || codes.length > 200 || codes.some(c => !/^\d{6}$/.test(c)))
        return json({ error: "codes 要逗号分隔的6位代码，最多200个" }, 400);
      const secids = codes.map(c => (/^[69]/.test(c) ? "1." : "0.") + c).join(",");
      return proxy(request, ctx, {
        upstream: "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&fields=f2,f3,f6,f8,f12,f14,f15,f16,f17,f18,f62,f184&secids=" + secids,
        referer: "https://quote.eastmoney.com/",
        cacheSeconds: ttl(120, 600),
        staleSeconds: 120,
        cachePath: "/api/quotes?codes=" + codes.slice().sort().join(",") + "&tb=" + tb(),
        checkText: (t) => /"diff"\s*:\s*\[/.test(t) ? null : "行情没返回数据",
        skipCacheText: (t) => /"diff"\s*:\s*\[\s*\]/.test(t),
      });
    }
    if (url.pathname === "/api/zt-reason") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const date = url.searchParams.get("date") || "";
      if (!isValidDate(date)) return json({ error: "日期格式不对，要 2026-12-22 这样" }, 400);
      return handleZtReason(request, ctx, date);
    }
    if (url.pathname === "/api/concepts") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const codes = (url.searchParams.get("codes") || "").split(",").filter(Boolean);
      if (!codes.length || codes.length > 100 || codes.some(c => !/^\d{6}$/.test(c)))
        return json({ error: "codes 要逗号分隔的6位代码，最多100个" }, 400);
      return handleConcepts(request, ctx, codes);
    }
    if (url.pathname === "/api/yidong") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const type = url.searchParams.get("type") || "";
      const method = YIDONG_METHODS[type];
      if (!method) return json({ error: "参数不对：type 只能是 hot/index/many/zdjk" }, 400);
      return proxy(request, ctx, {
        upstream: YIDONG_BASE + method,
        // 上游接口按 UA 过滤，浏览器 UA 返回空数据，必须带 App 的 UA
        ua: "okhttp/3.12.0",
        cacheSeconds: ttl(60, 300),
        staleSeconds: 60,
        cachePath: "/api/yidong?type=" + type + "&tb=" + tb(),
        checkText: (t) => /"List"\s*:\s*\[/.test(t) ? null : "数据源返回的异动数据不完整",
        skipCacheText: (t) => /"List"\s*:\s*\[\s*\]/.test(t),
      });
    }
    if (url.pathname === "/api/plates") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const end = url.searchParams.get("end") || "";
      if (end && !/^\d{4}$/.test(end)) return json({ error: "end 要 1120 这样的四位时间" }, 400);
      return handlePlates(request, ctx, end);
    }
    if (url.pathname === "/api/tradedays") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      return handleTradedays(request, ctx);
    }
    if (url.pathname === "/api/fengxiang") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const date = url.searchParams.get("date") || "";
      if (date && !/^\d{8}$/.test(date)) return json({ error: "date 要 20261223 这样" }, 400);
      return handleFengxiang(request, ctx, date);
    }
    if (url.pathname === "/api/tidui") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const date = url.searchParams.get("date") || "";
      if (date && !/^\d{8}$/.test(date)) return json({ error: "date 要 20261223 这样" }, 400);
      return handleTidui(request, ctx, date);
    }
    if (url.pathname === "/api/kuaixun") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      return handleKuaixun(request, ctx);
    }
    if (url.pathname === "/api/plate-members") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      const plate = url.searchParams.get("plate") || "";
      const end = url.searchParams.get("end") || "";
      if (!/^8\d{5}$/.test(plate)) return json({ error: "plate 要 801046 这样的板块代码" }, 400);
      if (!/^\d{4}$/.test(end)) return json({ error: "end 要带排行返回的 Max 时间" }, 400);
      return handlePlateMembers(request, ctx, plate, end);
    }
    return env.ASSETS.fetch(request);
  },
};

// 情绪风向股：同花顺情绪风向标 + 交易日历（均免登录公开 JSON，无写死凭据/sign）。
// date 是观察交易日：高位/前期高位名单按前一收盘定，板块龙头/异动是当日盘中；
// 未来交易日上游会给预生成名单，这里直接拒绝，避免误当当日数据。
// 当日边缘缓存30秒（前端3秒刷新只读缓存，不高频打上游），历史日期缓存10分钟。
// 上游从云端偶发慢/超时：交易日历与数据并行取，数据失败重试一次。
// 交易日历：同花顺公开日历，近45天交易日升序。涨停时间轴用它判定最近交易日，
// 节假日/周末/盘前回退上一交易日并在页面显示数据日期，绝不把上一交易日当今天。
async function handleTradedays(request, ctx) {
  const today = shanghaiToday().replace(/-/g, "");
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/tradedays?d=" + today, request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const start = new Date(Date.now() - 45 * 86400000);
  const startStr = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(start).replace(/-/g, "");
  let dj = null;
  try {
    const r = await fetch("https://dsfwt.10jqka.com.cn/bidding/api/tradingday/startdate/" + startStr + "/",
      { headers: { "User-Agent": UA, Accept: "application/json, text/plain, */*",
          Referer: "https://data.10jqka.com.cn/" }, signal: AbortSignal.timeout(15000) });
    if (r.ok) dj = await r.json();
  } catch (e) { dj = null; }
  const days = dj && Array.isArray(dj.data)
    ? dj.data.filter(d => /^\d{8}$/.test(d) && d <= today) : [];
  if (!days.length) return json({ error: "交易日历暂时没返回" }, 502);
  const resp = new Response(JSON.stringify({ today, days }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=3600, stale-while-revalidate=300",
      "X-Content-Type-Options": "nosniff" },
  });
  ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}
const FX_CATS = ["高位股", "前期高位", "板块龙头", "异动股"];
async function handleFengxiang(request, ctx, date) {
  const today = shanghaiToday().replace(/-/g, "");
  if (date && date > today) return json({ error: "不能看未来日期" }, 400);
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/fengxiang?date=" + (date || "latest") + "&d=" + today + "&tb=" + tb(), request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const headers = { "User-Agent": UA, Accept: "application/json, text/plain, */*",
    Referer: "https://data.10jqka.com.cn/" };
  const getJson = async (u) => {
    const r = await fetch(u, { headers, signal: AbortSignal.timeout(15000), cf: { cacheTtl: 60, cacheEverything: true } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  };
  const windUrl = (d) =>
    "https://data.10jqka.com.cn/mobileapi/hotspot_focus/market_state/v1/get_wind_vane_stock?date=" + d;
  const getWind = async (d) => {
    try { return await getJson(windUrl(d)); }
    catch (e) { return getJson(windUrl(d)); } // 上游偶发超时，重试一次
  };
  // 交易日历：往前约45天，升序，只保留不晚于今天的
  const start = new Date(Date.now() - 45 * 86400000);
  const startStr = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(start).replace(/-/g, "");
  // 日历与数据并行取：指定日期直接取该日；没指定先按今天取，周末/盘前再补取最近交易日
  const [dj, wjFirst] = await Promise.all([
    getJson("https://dsfwt.10jqka.com.cn/bidding/api/tradingday/startdate/" + startStr + "/").catch(() => null),
    getWind(date || today).catch((e) => ({ __err: e })),
  ]);
  const days = dj && Array.isArray(dj.data)
    ? dj.data.filter(d => /^\d{8}$/.test(d) && d <= today) : [];
  let cur = date;
  if (!cur) {
    if (!days.length) return json({ error: "交易日历暂时没返回" }, 502);
    cur = days[days.length - 1];
    // 今天是交易日但还没开盘（09:15前）先看上一交易日
    if (cur === today && days.length > 1 && shanghaiHHMM() < "0915") cur = days[days.length - 2];
  } else if (days.length && !days.includes(cur)) {
    return json({ error: cur + " 不是交易日（或超出近45天可查范围）" }, 400);
  }
  let wj = wjFirst;
  if (cur !== (date || today)) {
    wj = await getWind(cur).catch((e) => ({ __err: e }));
  }
  if (wj && wj.__err) {
    const e = wj.__err;
    return json({ error: "情绪风向股数据源连接失败：" + (e && e.message ? e.message : e) }, 502);
  }
  if (!wj || wj.status_code !== 0 || !wj.data || !Array.isArray(wj.data.tab_list)) {
    return json({ error: "情绪风向股数据源没返回数据" + (wj && wj.status_msg ? "：" + wj.status_msg : "") }, 502);
  }
  // 按 tab_name 建字典，不靠数组下标（上游调序也不会串列）
  const byName = {};
  for (const t of wj.data.tab_list) if (t && t.tab_name) byName[t.tab_name] = t;
  const tabs = FX_CATS.map((name) => {
    const t = byName[name] || {};
    const stocks = (Array.isArray(t.stock_list) ? t.stock_list : []).map((s) => ({
      code: String(s.stock_code || ""), name: String(s.stock_name || ""),
      price: numOrNull(s.price), change: numOrNull(s.change), fiveRise: numOrNull(s.fiveRise),
      reason: String(s.reason || ""),
      tags: (Array.isArray(s.tags) ? s.tags : []).map((g) => ({
        text: String(g.text || ""), sign: String(g.sign ?? ""),
      })).filter((g) => g.text),
    })).filter((s) => /^\d{6}$/.test(s.code));
    return { name, desc: String(t.desc || ""), stocks };
  });
  const total = tabs.reduce((a, t) => a + t.stocks.length, 0);
  const isLatest = days.length ? cur === days[days.length - 1] : cur === today;
  const cacheSeconds = isLatest ? ttl(60, 600) : 600;
  const resp = new Response(JSON.stringify({ date: cur, days, tabs, total }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}, stale-while-revalidate=60`,
      "X-Content-Type-Options": "nosniff" },
  });
  if (total) ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

// 连板梯队：按拆解口径，同花顺涨停池/连板高度/冲板/开板池直连（免登录），
// 大面回撤榜走拆解里的聚合口（只此一路，服务端转发无 Origin，无写死凭据）。
// 梯队归属用 continuous_limit_up.height，不用 high_days；开板回封从涨停池 open_num>=1 派生。
// 当日边缘缓存10秒（前端冲板3秒刷新只读缓存），历史10分钟。
async function handleTidui(request, ctx, date) {
  const today = shanghaiToday().replace(/-/g, "");
  if (date && date > today) return json({ error: "不能看未来日期" }, 400);
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/tidui?date=" + (date || "latest") + "&d=" + today + "&tb=" + tb(), request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const headers = { "User-Agent": UA, Accept: "application/json, text/plain, */*",
    Referer: "https://data.10jqka.com.cn/" };
  // 超时分级（2026-12-29 修复刷不出来）：此前每个子源15秒超时+重试一次，
  // 冲板/大面两个可选源失败就把整页拖满30秒。核心源8秒重试一次，
  // 可选源只试一次4秒，失败标 gaps 先返回梯队主体，不拖整页。
  const getJsonOnce = async (u, h, ms) => {
    // 不带 cf 上游缓存：本接口已有60秒边缘缓存，上游缓存会把偶发错误/慢响应钉住
    const r = await fetch(u, { headers: h || headers, signal: AbortSignal.timeout(ms || 8000) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  };
  const getJson = async (u, h) => { // 核心源上游偶发520，重试一次
    try { return await getJsonOnce(u, h, 8000); } catch (e) { return getJsonOnce(u, h, 8000); }
  };
  const getOptional = (u, h) => getJsonOnce(u, h, 4000).catch(() => null);
  const start = new Date(Date.now() - 45 * 86400000);
  const startStr = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(start).replace(/-/g, "");
  const dj = await getJsonOnce("https://dsfwt.10jqka.com.cn/bidding/api/tradingday/startdate/" + startStr + "/", null, 6000).catch(() => null);
  let days = dj && Array.isArray(dj.data) ? dj.data.filter(d => /^\d{8}$/.test(d) && d <= today) : [];
  let cur = date;
  if (!cur) {
    if (!days.length) {
      // 日历单次取不到时按工作日兜底先出数据（节假日可能为空，gaps.calendar 标注），不整页502
      const d = new Date(shanghaiToday() + "T12:00:00+08:00");
      if (shanghaiHHMM() < "0915") d.setDate(d.getDate() - 1);
      while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1);
      cur = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai",
        year: "numeric", month: "2-digit", day: "2-digit" }).format(d).replace(/-/g, "");
      days = [cur];
    } else {
      cur = days[days.length - 1];
      if (cur === today && days.length > 1 && shanghaiHHMM() < "0915") cur = days[days.length - 2];
    }
  } else if (days.length && !days.includes(cur)) {
    return json({ error: cur + " 不是交易日（或超出近45天可查范围）" }, 400);
  }
  if (!days.length) days = [cur];
  const isLatestDay = days.length ? cur === days[days.length - 1] : cur === today;
  const dParam = isLatestDay && cur === today ? "" : cur;
  const B = "https://data.10jqka.com.cn/dataapi/limit_up/";
  const POOL_F = "199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004";
  const OPEN_F = "199112,9002,48,1968584,19,3475914,9003,10,9004";
  const CBB_F = "199112,10,48,1968584,19,3475914,9003,9004";
  const ddUrl = "http://wzslinker.top/companys/api-proxy.php?type=ext&endpoint=ths_drawdown_stocks" +
    "&cate=limit_up&sort_field=max_drawdown&sort_dir=asc&page=1&size=200&date=" + cur;
  const [poolJ, contJ, cbbJ, openJ, ddJ] = await Promise.all([
    getJsonOnce(B + "limit_up_pool?page=1&limit=200&field=" + POOL_F + "&filter=HS,GEM2STAR&order_field=330323&order_type=1&date=" + dParam, null, 6000).catch(e => ({ __err: e })),
    getJsonOnce(B + "continuous_limit_up?filter=HS,GEM2STAR&date=" + dParam, null, 6000).catch(() => null),
    getOptional(B + "limit_up?page=1&limit=200&field=" + CBB_F + "&filter=HS,GEM2STAR&order_field=199112&order_type=0&date=" + dParam),
    getOptional(B + "open_limit_pool?page=1&limit=50&field=" + OPEN_F + "&filter=HS,GEM2STAR&date=" + dParam),
    getOptional(ddUrl, { "User-Agent": UA, Accept: "application/json, text/plain, */*", Referer: "http://wzslinker.top/" }),
  ]);
  let pool = poolJ && poolJ.data && Array.isArray(poolJ.data.info) ? poolJ.data.info : null;
  if (pool && poolJ.data.page && Number(poolJ.data.page.total) > pool.length) {
    const p2 = await getJsonOnce(B + "limit_up_pool?page=2&limit=200&field=" + POOL_F + "&filter=HS,GEM2STAR&order_field=330323&order_type=1&date=" + dParam, null, 6000).catch(() => null);
    if (p2 && p2.data && Array.isArray(p2.data.info)) pool = pool.concat(p2.data.info);
  }
  // 同花顺从云端出口间歇超时（2026-12-29 实测）：核心池失败时用东财涨停池兜底，
  // lbc=连板数、fund=封单额、zbc=炸板次数、fbt/lbt=首末封时间，梯队口径一致。
  let emRows = null;
  if (!pool) {
    const emJ = await getJsonOnce("https://push2ex.eastmoney.com/getTopicZTPool?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=10000&sort=fbt%3Aasc&date=" + cur,
      { "User-Agent": UA, Accept: "application/json, text/plain, */*", Referer: "https://quote.eastmoney.com/" }, 6000).catch(() => null);
    const emPool = emJ && emJ.data && Array.isArray(emJ.data.pool) ? emJ.data.pool : null;
    if (emPool) {
      const tsOf = (v) => {
        const s = String(v || "").padStart(6, "0");
        const t = Date.parse(cur.slice(0, 4) + "-" + cur.slice(4, 6) + "-" + cur.slice(6, 8) +
          "T" + s.slice(0, 2) + ":" + s.slice(2, 4) + ":" + s.slice(4, 6) + "+08:00");
        return isFinite(t) ? Math.floor(t / 1000) : null;
      };
      emRows = emPool.map(s => ({
        code: String(s.c || ""), name: String(s.n || ""),
        price: numOrNull(s.p) != null ? s.p / 1000 : null, change: numOrNull(s.zdp),
        orderAmount: numOrNull(s.fund), firstTime: tsOf(s.fbt), lastTime: tsOf(s.lbt),
        reason: String(s.hybk || ""), openNum: numOrNull(s.zbc),
        highDays: "", boardType: "", height: Number(s.lbc) || 1,
      })).filter(s => /^\d{6}$/.test(s.code) && (s.change ?? 0) > -50);
    }
  }
  if (!pool && !emRows) return json({ error: "连板梯队数据源连接失败：" +
    ((poolJ && poolJ.__err && (poolJ.__err.message || poolJ.__err)) || (poolJ && poolJ.status_msg) || "没返回数据") }, 502);
  const heightOf = {};
  let maxH = 0;
  if (contJ && Array.isArray(contJ.data)) for (const g of contJ.data) {
    const h = Number(g.height) || 0;
    if (h > maxH) maxH = h;
    for (const s of (g.code_list || [])) if (s && s.code) heightOf[s.code] = h;
  }
  const row = (s) => ({
    code: String(s.code || ""), name: String(s.name || ""),
    price: numOrNull(s.latest), change: numOrNull(s.change_rate),
    orderAmount: numOrNull(s.order_amount),
    firstTime: numOrNull(s.first_limit_up_time), lastTime: numOrNull(s.last_limit_up_time),
    reason: String(s.reason_type || ""), openNum: numOrNull(s.open_num),
    highDays: String(s.high_days || ""), boardType: String(s.limit_up_type || ""),
    height: heightOf[s.code] || 1,
  });
  const rows = emRows || pool.map(row).filter(s => /^\d{6}$/.test(s.code));
  if (!maxH) maxH = rows.reduce((a, s) => Math.max(a, s.height), 0);
  const byFirst = (a, b) => (a.firstTime ?? 1e18) - (b.firstTime ?? 1e18);
  const tiers = [
    { key: "g5", name: "更高", sub: "最高 " + maxH + " 板", stocks: rows.filter(s => s.height >= 5).sort(byFirst) },
    { key: "g4", name: "四板", sub: "4 连板", stocks: rows.filter(s => s.height === 4).sort(byFirst) },
    { key: "g3", name: "三板", sub: "3 连板", stocks: rows.filter(s => s.height === 3).sort(byFirst) },
    { key: "g2", name: "二板", sub: "2 连板", stocks: rows.filter(s => s.height === 2).sort(byFirst) },
    { key: "g1", name: "首板", sub: "首封时间从早到晚", stocks: rows.filter(s => s.height <= 1).sort(byFirst) },
  ];
  const reseal = rows.filter(s => (s.openNum || 0) >= 1).sort(byFirst);
  const cbbInfo = cbbJ && cbbJ.data && Array.isArray(cbbJ.data.info) ? cbbJ.data.info : [];
  const cbb = cbbInfo.map(s => ({
    code: String(s.code || ""), name: String(s.name || ""),
    change: numOrNull(s.change_rate), rise: numOrNull(s.rise_rate),
    turnoverRate: numOrNull(s.turnover_rate), turnover: numOrNull(s.turnover),
    mktCap: numOrNull(s.currency_value),
  })).filter(s => /^\d{6}$/.test(s.code)).sort((a, b) => (b.change ?? -1e9) - (a.change ?? -1e9));
  const openInfo = openJ && openJ.data && Array.isArray(openJ.data.info) ? openJ.data.info : [];
  const openTotal = openJ && openJ.data && openJ.data.page ? Number(openJ.data.page.total) || openInfo.length : openInfo.length;
  const ddList = ddJ && ddJ.data && Array.isArray(ddJ.data.stock_list) ? ddJ.data.stock_list : [];
  const damian = ddList.map(s => ({
    code: String(s.stock_code || ""), name: String(s.stock_name || ""),
    price: numOrNull(s.price), change: numOrNull(s.change),
    drawdown: numOrNull(s.max_drawdown), industry: String(s.industry_block || ""),
    amplitude: numOrNull(s.amplitude),
  })).filter(s => /^\d{6}$/.test(s.code)).sort((a, b) => (a.drawdown ?? 1e9) - (b.drawdown ?? 1e9));
  const stats = {
    zt: rows.length,
    lianban: rows.length - tiers[4].stocks.length,
    maxH, zb: openTotal, damian: damian.length, cbb: cbb.length,
  };
  const cacheSeconds = isLatestDay ? ttl(60, 600) : 600;
  const resp = new Response(JSON.stringify({ date: cur, days, stats, tiers, cbb, reseal, damian,
    gaps: { cont: !contJ, cbb: !cbbJ, open: !openJ, damian: !ddJ, poolFallback: !!emRows, calendar: !(dj && Array.isArray(dj.data) && dj.data.length) } }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}, stale-while-revalidate=30`,
      "X-Content-Type-Options": "nosniff" },
  });
  if (rows.length) ctx.waitUntil(cache.put(cacheKey, resp.clone())); // 子源缺失也缓存（gaps 已标注），否则3秒轮询反复全量聚合撞 CPU
  return resp;
}

// 7×24快讯：免登录公开快讯接口服务端聚合，边缘缓存45秒。
// 科创板日报/时报快讯/上证快讯/中证快讯/界面网/e公司走公开聚合接口补齐；
// 选股宝上游聚合里没有该来源、自家接口要 token，前端标注暂无数据。
function kxText(v){
  return String(v ?? "").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}
function kxSplit(title, body){
  title = kxText(title); body = kxText(body);
  const m = body.match(/^【([^】]{2,80})】\s*(.*)$/);
  if (m) { if (!title) title = m[1]; body = m[2] || body; }
  if (title && body.startsWith(title)) body = body.slice(title.length).replace(/^[：:，,。\s]+/, "");
  if (!title) title = body.slice(0, 60);
  return { title, body };
}
async function kxFetch(url, referer){
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json, text/plain, */*",
      ...(referer ? { Referer: referer } : {}) },
    signal: AbortSignal.timeout(7000),
    cf: { cacheTtl: ttl(120, 180), cacheEverything: true },
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}
async function kxCls(){
  // 财联社公开签名算法：参数排序后 sha1 再 md5（无写死密钥，现场计算）
  const params = { app: "CailianpressWeb", last_time: "", os: "web", refresh_type: "1", rn: "30", sv: "8.4.6" };
  const qs = Object.keys(params).sort().map(k => k + "=" + params[k]).join("&");
  const sha = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(qs));
  const shaHex = [...new Uint8Array(sha)].map(b => b.toString(16).padStart(2, "0")).join("");
  const md5 = await crypto.subtle.digest("MD5", new TextEncoder().encode(shaHex));
  const sign = [...new Uint8Array(md5)].map(b => b.toString(16).padStart(2, "0")).join("");
  const j = await kxFetch("https://www.cls.cn/v1/roll/get_roll_list?" + qs + "&sign=" + sign, "https://www.cls.cn/telegraph");
  const list = j && j.data && j.data.roll_data;
  if (!Array.isArray(list) || !list.length) throw new Error("财联社返回空");
  return list.map(it => ({ id: "cls-" + it.id, source: "财联社", time: Number(it.ctime) || 0,
    ...kxSplit(it.title, it.content || it.brief) }));
}
const KX_AGG_SOURCES = { 2: "科创板日报", 3: "时报快讯", 5: "上证快讯",
  6: "中证快讯", 12: "界面网", 13: "e公司" };
async function kxAgg(){
  // 公开聚合 JSON 接口（无 cookie/token）：POST stime 返回此前100条含子稿。
  // 稀疏来源一页窗口里可能0条，并行取4个时点窗口合并去重，只取缺的6家，
  // 其余来源已有自家接口，避免同条重复。品牌名不进页面。
  const now = Math.floor(Date.now() / 1000);
  const pages = await Promise.allSettled([60, -3600].map(off =>
    fetch("https://724.guzhang.com/index", {
      method: "POST",
      headers: { "User-Agent": UA, "Content-Type": "application/json",
        Referer: "https://724.guzhang.com/" },
      body: JSON.stringify({ stime: String(now + off) }),
      signal: AbortSignal.timeout(15000),
    }).then(async r => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      if (!j || !Array.isArray(j.data)) throw new Error("聚合返回异常");
      return j.data;
    })));
  const seen = new Set(), bySource = {};
  let okPages = 0;
  for (const p of pages) {
    if (p.status !== "fulfilled") continue;
    okPages++;
    for (const it of p.value) {
      const source = KX_AGG_SOURCES[it.categoryId];
      if (!source || !it.aid || seen.has(it.aid)) continue;
      seen.add(it.aid);
      (bySource[source] ||= []).push({ id: "agg-" + it.aid, source,
        time: Number(it.ptime_show) || Number(it.ctime) || 0,
        ...kxSplit(it.title, it.content) });
    }
  }
  if (!okPages) throw new Error("聚合接口没返回");
  for (const k of Object.keys(bySource))
    bySource[k] = bySource[k].sort((a, b) => b.time - a.time).slice(0, 30);
  return bySource;
}
async function handleKuaixun(request, ctx){
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/kuaixun?tb=" + tb(), request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const jobs = [
    ["财联社", kxCls()],
    ["东方财富", kxFetch("https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=30&req_trace=" + Date.now(), "https://kuaixun.eastmoney.com/")
      .then(j => (j.data.fastNewsList || []).map(it => ({ id: "em-" + it.code, source: "东方财富",
        time: Math.floor(Date.parse(String(it.showTime).replace(" ", "T") + "+08:00") / 1000) || 0,
        ...kxSplit(it.title, it.summary) })))],
    ["新浪财经", kxFetch("https://zhibo.sina.com.cn/api/zhibo/feed?page=1&page_size=30&zhibo_id=152&tag_id=0&dire=f&dpc=1", "https://finance.sina.com.cn/7x24/")
      .then(j => (j.result.data.feed.list || []).map(it => ({ id: "sina-" + it.id, source: "新浪财经",
        time: Math.floor(Date.parse(String(it.create_time).replace(" ", "T") + "+08:00") / 1000) || 0,
        ...kxSplit("", it.rich_text) })))],
    ["同花顺", kxFetch("https://news.10jqka.com.cn/tapp/news/push/stock/?page=1&tag=&track=website&pagesize=30", "https://news.10jqka.com.cn/")
      .then(j => (j.data.list || []).map(it => ({ id: "ths-" + it.id, source: "同花顺",
        time: Number(it.ctime) || 0, ...kxSplit(it.title, it.digest) })))],
    ["华尔街见闻", kxFetch("https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=30", "https://wallstreetcn.com/live/global")
      .then(j => (j.data.items || []).map(it => ({ id: "wscn-" + it.id, source: "华尔街见闻",
        time: Number(it.display_time) || 0, ...kxSplit(it.title, it.content_text) })))],
    ["格隆汇", kxFetch("https://www.gelonghui.com/api/live-channels/all/lives/v3?count=30", "https://www.gelonghui.com/live")
      .then(j => (j.result || []).map(it => ({ id: "glh-" + it.id, source: "格隆汇",
        time: Number(it.createTime) || 0, ...kxSplit(it.title, it.content) })))],
  ];
  jobs.push(["__agg", kxAgg()]);
  const settled = await Promise.allSettled(jobs.map(j => j[1]));
  const items = [], sources = [];
  settled.forEach((r, i) => {
    if (jobs[i][0] === "__agg") {
      const bySource = r.status === "fulfilled" ? r.value : {};
      for (const name of Object.values(KX_AGG_SOURCES)) {
        const list = (bySource[name] || []).filter(x => x.title || x.body);
        sources.push({ name, ok: r.status === "fulfilled", count: list.length });
        items.push(...list);
      }
      return;
    }
    const ok = r.status === "fulfilled" && Array.isArray(r.value) && r.value.length > 0;
    sources.push({ name: jobs[i][0], ok, count: ok ? r.value.length : 0 });
    if (ok) items.push(...r.value.filter(x => x.title || x.body));
  });
  if (!items.length) return json({ error: "快讯数据源都没返回，稍后重试", sources }, 502);
  items.sort((a, b) => b.time - a.time);
  const resp = json({ items: items.slice(0, 200), sources,
    updated: new Date().toISOString() });
  const kxTtl = ttl(120, 300);
  resp.headers.set("Cache-Control", `public, max-age=${kxTtl}, s-maxage=${kxTtl}, stale-while-revalidate=60`);
  ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

// 板块资金流向：开盘啦板块排行 + 成分股（接口认 App UA，浏览器改不了 UA，靠这里转发）
// 排行 Index 是偏移量不是页码，按 0/60/120/180/240 并行抓全 244 个；
// 带 RStart/REnd 可回溯当日累计净流入（实测确定性返回），趋势图用它逐时点取真数据，不编曲线。
const KPL_UA = "longhuvip/6.2.1 (iPhone; iOS 17.0; Scale/3.00)";
const KPL_BASE = "https://apphwhq.longhuvip.com/w1/api/index.php";
async function kplJson(query) {
  const r = await fetch(KPL_BASE + "?" + query, {
    headers: { "User-Agent": KPL_UA, Accept: "application/json, text/plain, */*" },
    signal: AbortSignal.timeout(12000), cf: { cacheTtl: 60, cacheEverything: true },
  });
  if (!r.ok) throw new Error("数据源返回 HTTP " + r.status);
  return r.json();
}
function shanghaiHHMM() {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date()).replace(":", "");
}
async function handlePlates(request, ctx, end) {
  const today = shanghaiToday();
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/plates?d=" + today + "&end=" + end + "&tb=" + tb(), request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  let pages;
  try {
    pages = await Promise.all([0, 60, 120, 180, 240].map((idx) =>
      kplJson("Order=1&a=RealRankingInfo&st=60&Type=1&c=ZhiShuRanking&PhoneOSNew=1&Index=" + idx +
        "&ZSType=7" + (end ? "&RStart=0925&REnd=" + end : ""))));
  } catch (e) {
    return json({ error: "板块数据源连接失败：" + (e && e.message ? e.message : e) }, 502);
  }
  const seen = new Set();
  const plates = [];
  for (const p of pages) {
    for (const r of (p && p.list) || []) {
      if (!r || seen.has(r[0])) continue;
      seen.add(r[0]);
      plates.push({ code: String(r[0]), name: String(r[1] || ""), change: numOrNull(r[3]), net: numOrNull(r[6]) });
    }
  }
  if (!plates.length) return json({ error: "板块数据源返回空数据" }, 502);
  const first = pages[0] || {};
  // 历史时点（比现在早 3 分钟以上）的累计值不会再变，长缓存；当前时点 60 秒
  const isHistoryPoint = end && end < shanghaiHHMM() && minutesOf(shanghaiHHMM()) - minutesOf(end) >= 3;
  const cacheSeconds = isHistoryPoint ? 6 * 3600 : ttl(120, 600);
  const resp = new Response(JSON.stringify({
    day: Array.isArray(first.Day) ? first.Day[0] : today,
    max: first.Max || "",
    time: first.Time || null,
    count: first.Count || plates.length,
    end: end || first.Max || "",
    plates,
  }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}, stale-while-revalidate=120`,
      "X-Content-Type-Options": "nosniff",
    },
  });
  ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}
async function handlePlateMembers(request, ctx, plate, end) {
  const today = shanghaiToday();
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/plate-members?d=" + today + "&plate=" + plate + "&end=" + end + "&tb=" + tb(), request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  let d;
  try {
    d = await kplJson("Order=1&a=ZhiShuStockList_W8&st=1200&c=ZhiShuRanking&PhoneOSNew=1&RStart=0925&REnd=" +
      end + "&old=1&apiv=w36&Type=6&PlateID=" + plate);
  } catch (e) {
    return json({ error: "成分股数据源连接失败：" + (e && e.message ? e.message : e) }, 502);
  }
  const list = (d && d.list) || [];
  if (!list.length) return json({ error: "成分股数据源返回空数据（end 要用排行返回的 Max）" }, 502);
  // 列映射实测：0代码 1名称 5最新价 6涨跌幅 8换手率 13主力净额 23连板 24地位 28封单额 30破板标记
  const members = list.map((r) => ({
    code: String(r[0] || ""), name: String(r[1] || ""),
    price: numOrNull(r[5]), change: numOrNull(r[6]), turnover: numOrNull(r[8]),
    net: numOrNull(r[13]), board: String(r[23] || ""), rank: String(r[24] || ""),
    seal: numOrNull(r[28]), broken: String(r[30] || ""),
  })).filter((m) => /^\d{6}$/.test(m.code));
  const resp = new Response(JSON.stringify({
    day: Array.isArray(d.Day) ? d.Day[0] : today,
    max: d.Max || end, count: d.Count || members.length, members,
  }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${ttl(120, 600)}, s-maxage=${ttl(120, 600)}, stale-while-revalidate=120`,
      "X-Content-Type-Options": "nosniff",
    },
  });
  ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}
function numOrNull(v) {
  const n = typeof v === "number" ? v : parseFloat(v);
  return isFinite(n) ? n : null;
}
function minutesOf(hhmm) {
  return parseInt(hhmm.slice(0, 2), 10) * 60 + parseInt(hhmm.slice(2), 10);
}

// 大盘情绪：同花顺市场成交额分时（无鉴权）+ 财联社市场情绪（无 sign 公开方式实测可通）
// 边缘缓存 60 秒；某一路拿不到回 null，页面标注，不编数
async function handleMarket(request, ctx) {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/market?tb=" + tb(), request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const headers = { "User-Agent": UA, Accept: "application/json, text/plain, */*", "Accept-Language": "zh-CN,zh;q=0.9" };
  const getJson = async (u, extra) => {
    const r = await fetch(u, { headers: Object.assign({}, headers, extra || {}), signal: AbortSignal.timeout(8000), cf: { cacheTtl: 60, cacheEverything: true } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  };
  let ths = null, cls = null, indices = null, breadth = null;
  await Promise.all([
    (async () => {
      try {
        const j = await getJson("https://dq.10jqka.com.cn/fuyao/market_analysis_api/chart/v1/get_chart_data?chart_key=turnover_minute",
          { Referer: "https://dq.10jqka.com.cn/" });
        const c = j && j.status_code === 0 && j.data && j.data.charts;
        if (c && Array.isArray(c.point_list)) {
          const head = {};
          (c.header || []).forEach(h => { head[h.key] = h.val; });
          ths = { mtime: c.mtime || "", header: head,
            points: c.point_list.map(p => [p[0], p[1], p[2]]),
            labels: c.x_label_list || [] };
        }
      } catch (e) { ths = null; }
    })(),
    (async () => {
      try {
        const j = await getJson("https://x-quote.cls.cn/v2/quote/a/stock/emotion?app=CailianpressWeb&os=web&sv=8.4.6",
          { Referer: "https://www.cls.cn/", Origin: "https://www.cls.cn" });
        if (j && j.code === 200 && j.data) cls = j.data;
      } catch (e) { cls = null; }
    })(),
    (async () => {
      try {
        const j = await getJson("https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&fields=f2,f3,f4,f6,f12,f14,f104,f105,f106&secids=1.000001,0.399001,0.399006,1.000688",
          { Referer: "https://quote.eastmoney.com/" });
        const diff = j && j.data && j.data.diff;
        if (Array.isArray(diff) && diff.length) {
          indices = diff;
          if (diff.length >= 2 && isFinite(+diff[0].f104) && isFinite(+diff[1].f104)) {
            const up = (+diff[0].f104 || 0) + (+diff[1].f104 || 0);
            const down = (+diff[0].f105 || 0) + (+diff[1].f105 || 0);
            const flat = (+diff[0].f106 || 0) + (+diff[1].f106 || 0);
            if (up + down + flat > 1000) breadth = { up, down, flat, total: up + down + flat, amount: null };
          }
        }
      } catch (e) { indices = null; breadth = null; }
    })(),
  ]);
  if (!ths && !cls && !indices) return json({ error: "大盘情绪数据源暂时没返回" }, 502);
  const resp = json({ ths, cls, indices, breadth });
  const mTtl = ttl(120, 600);
  resp.headers.set("Cache-Control", `public, max-age=${mTtl}, s-maxage=${mTtl}, stale-while-revalidate=60`);
  ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}
async function handleZtReason(request, ctx, date) {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/zt-reason?date=" + date + "&tb=" + tb(), request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const headers = { "User-Agent": UA, Accept: "application/json, text/plain, */*", Referer: "https://data.10jqka.com.cn/" };
  const u = "https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1&limit=300" +
    "&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004" +
    "&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=" + date.replace(/-/g, "");
  let info = null;
  try {
    const r = await fetch(u, { headers, cf: { cacheTtl: 60, cacheEverything: true } });
    if (r.ok) { const j = await r.json(); info = j && j.data && j.data.info; }
  } catch (e) { /* 拿不到回空，页面标 — */ }
  const map = {};
  if (Array.isArray(info)) for (const it of info) {
    if (it && it.code) map[it.code] = { reason: it.reason_type || "", highDays: it.high_days || "", boardType: it.limit_up_type || "" };
  }
  if (!Object.keys(map).length) {
    // 涨停揭秘在云端常被挡，兜底同花顺热点题材归因（该日强势股 reason tags）
    try {
      const r2 = await fetch("https://zx.10jqka.com.cn/event/api/getharden/date/" + date + "/orderby/date/orderway/desc/charset/GBK/",
        { headers: { "User-Agent": UA, Accept: "application/json, text/plain, */*" }, signal: AbortSignal.timeout(9000) });
      if (r2.ok) {
        const j2 = await r2.json();
        const rows = (j2 && j2.data) || [];
        if (Array.isArray(rows)) for (const it of rows) {
          if (it && it.code && it.reason) map[it.code] = { reason: it.reason, highDays: "", boardType: "" };
        }
      }
    } catch (e) { /* 兜底也拿不到，页面标 — */ }
  }
  const isHistory = date < shanghaiToday();
  const resp = new Response(JSON.stringify({ date, map }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=" + (isHistory ? 7 * 24 * 3600 : ttl(120, 600)) + ", s-maxage=" + (isHistory ? 7 * 24 * 3600 : ttl(120, 600)),
      "X-Content-Type-Options": "nosniff" },
  });
  if (Object.keys(map).length) ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

// 东财个股所属板块（概念标签）：逐只 slist，服务端聚合只回前几个标签，缓存6小时
async function handleConcepts(request, ctx, codes) {
  const cache = caches.default;
  const key = codes.slice().sort().join(",");
  const cacheKey = new Request(new URL("/api/concepts?codes=" + key, request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const headers = { "User-Agent": UA, Accept: "application/json, text/plain, */*", Referer: "https://quote.eastmoney.com/" };
  const noise = /^(HS300|CSI|上证|深证|创业板指|科创|融资融券|深股通|沪股通|转融券|标普|富时|MSCI|中证|国证|央企|昨日涨停|昨日触板|机构重仓|QFII重仓|社保重仓|基金重仓|预盈预增|预亏预减|高股息|低价股|小盘股|大盘股|百元股|破净股|摘帽|ST股|次新股|创业板综|深成500|深股通|沪股通)/;
  const map = {};
  await Promise.all(codes.map(async (code) => {
    try {
      const secid = (/^[69]/.test(code) ? "1." : "0.") + code;
      const u = "https://push2.eastmoney.com/api/qt/slist/get?fltt=2&invt=2&secid=" + secid + "&spt=3&pi=0&pz=200&po=1&fields=f12,f14,f3,f128";
      const r = await fetch(u, { headers, cf: { cacheTtl: 21600, cacheEverything: true } });
      if (!r.ok) return;
      const j = await r.json();
      let diff = j && j.data && j.data.diff;
      if (diff && !Array.isArray(diff)) diff = Object.values(diff);
      if (!Array.isArray(diff)) return;
      const names = diff.map(x => x && x.f14).filter(n => n && !noise.test(n) && !/板块$/.test(n) && !/^(白酒|食品饮料)[ⅠⅡⅢⅣ]$/.test(n));
      if (names.length) map[code] = names.slice(0, 6);
    } catch (e) { /* 单只拿不到跳过 */ }
  }));
  const resp = new Response(JSON.stringify({ map }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=21600, s-maxage=21600", "X-Content-Type-Options": "nosniff" },
  });
  if (Object.keys(map).length) ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

async function handleLonghu(request, url, ctx) {
  // 只允许一个 date 参数，且必须是合法的 YYYY-MM-DD，防止任意参数透传到上游
  const keys = [...url.searchParams.keys()];
  if (keys.some((k) => k !== "date") || keys.length > 1) {
    return json({ error: "参数不对：只允许带一个 date 日期参数" }, 400);
  }
  const date = url.searchParams.get("date") || "";
  if (date && !isValidDate(date)) {
    return json({ error: "日期格式不对，要 2026-12-21 这样" }, 400);
  }
  // 龙虎榜一天一更：最新一期缓存 1 小时；过去日期的数据不会再变，缓存 7 天
  const isHistory = date && date < shanghaiToday();
  return proxy(request, ctx, {
    upstream: LONGHU_UPSTREAM + (date ? "?date=" + encodeURIComponent(date) : ""),
    referer: "https://ashareradar.com/?tab=smart",
    cacheSeconds: isHistory ? 7 * 24 * 3600 : 3600,
    staleSeconds: isHistory ? 24 * 3600 : 3600,
    cachePath: "/api/hot-money-radar" + (date ? "?date=" + date : ""),
    checkText: (t) => /"stocks"\s*:\s*\[/.test(t) ? null : "数据源返回的龙虎榜数据不完整",
    // 这一天没数据（非交易日/未披露）时不缓存，免得把空结果钉死；
    // 当日游资 attributions 晚到为空时也不缓存，免得游资页签被钉死1小时
    skipCacheText: (t) => /"stocks"\s*:\s*\[\s*\]/.test(t) || !/"attributions"\s*:\s*\[\s*\{/.test(t),
  });
}

async function proxy(request, ctx, opts) {
  const cache = caches.default;
  const cacheKey = new Request(new URL(opts.cachePath, request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  let upstream;
  try {
    const headers = {
      "User-Agent": opts.ua || UA,
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9",
    };
    if (opts.referer) headers.Referer = opts.referer;
    upstream = await fetch(opts.upstream, {
      headers,
      cf: { cacheTtl: opts.cacheSeconds, cacheEverything: true },
    });
  } catch (e) {
    return json(
      { error: "数据源连接失败：" + (e && e.message ? e.message : e) },
      502
    );
  }
  if (!upstream.ok) {
    return json({ error: "数据源返回 HTTP " + upstream.status }, 502);
  }
  // 不做全量 JSON.parse（大榜单解析是 CPU 大头），只用文本特征校验后原样透传
  const body = await upstream.text();
  if (!body || body[0] !== "{") return json({ error: "数据源返回的不是有效数据" }, 502);
  const problem = opts.checkText ? opts.checkText(body) : null;
  if (problem) return json({ error: problem }, 502);

  const noCache = opts.skipCacheText && opts.skipCacheText(body);
  const resp = new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": noCache
        ? "no-store"
        : `public, max-age=${opts.cacheSeconds}, s-maxage=${opts.cacheSeconds}, stale-while-revalidate=${opts.staleSeconds}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
  if (!noCache) ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

function isValidDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = +m[1],
    mo = +m[2],
    d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
  );
}

function shanghaiToday() {
  // en-CA 格式就是 YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

// ===== 访问统计 =====
// 数据存 Durable Object（AuthStore 类名沿用已部署的迁移，内部只存统计），部署自动建，不用手动建 KV。
// 只记页面访问（/ 和 /index.html），接口请求不计数。统计页 /stats 密码保护。
async function handleStats(request, env, url, ctx) {
  const path = url.pathname;
  if (path === "/stats") return htmlPage(STATS_HTML);
  if (path === "/api/stats/login" && request.method === "POST") {
    const body = await readJson(request);
    const hash = await sha256(String(body.password || ""));
    if (hash !== STATS_PW_HASH) {
      const r = await doCall(env, "/stats-fail", { ip: clientIp(request) });
      return json({ error: r.data.error || "密码不对" }, 401);
    }
    const r = await doCall(env, "/stats-session", {});
    return jsonWithCookie({ ok: true }, 200, cookie("radar_stats", r.data.token, 7 * 86400), true);
  }
  if (path === "/api/stats/logout" && request.method === "POST") {
    const token = getCookie(request, "radar_stats");
    if (token) await doCall(env, "/stats-logout", { token });
    return jsonWithCookie({ ok: true }, 200, cookie("radar_stats", "", 0));
  }
  if (path === "/api/stats/data" && request.method === "GET") {
    const token = getCookie(request, "radar_stats");
    const ok = token && (await doCall(env, "/stats-validate", { token })).data.ok;
    if (!ok) return json({ error: "请先登录" }, 401);
    const r = await doCall(env, "/stats-data", { today: shanghaiToday() });
    return json(r.data, r.status);
  }
  if ((path === "/" || path === "/index.html") && request.method === "GET") {
    ctx.waitUntil(doCall(env, "/visit", {
      ts: Date.now(),
      day: shanghaiToday(),
      ip: clientIp(request),
      ua: (request.headers.get("User-Agent") || "").slice(0, 300),
      path,
      country: (request.cf && request.cf.country) || "",
      city: (request.cf && request.cf.city) || "",
    }).catch(() => {}));
  }
  return null;
}

async function doCall(env, path, body) {
  const stub = env.AUTH.get(env.AUTH.idFromName("main"));
  const resp = await stub.fetch("https://do" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return { status: resp.status, data: await resp.json().catch(() => ({})) };
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}
async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}
function getCookie(request, name) {
  const c = request.headers.get("Cookie") || "";
  const m = new RegExp("(?:^|;\\s*)" + name + "=([^;]*)").exec(c);
  return m ? decodeURIComponent(m[1]) : "";
}
function cookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}
function jsonWithCookie(obj, status, setCookie, stripToken) {
  const data = { ...obj };
  if (stripToken) delete data.token;
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (setCookie) headers["Set-Cookie"] = setCookie;
  return new Response(JSON.stringify(data), { status, headers });
}
function htmlPage(html, status) {
  return new Response(html, {
    status: status || 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randToken() {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class AuthStore {
  constructor(state) { this.storage = state.storage; }
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const body = await request.json().catch(() => ({}));
    try {
      if (path === "/visit") return this.visit(body);
      if (path === "/stats-data") return this.statsData(body);
      if (path === "/stats-session") {
        const token = randToken();
        await this.storage.put("statssess:" + token, { exp: Date.now() + 7 * 864e5 });
        return doJson({ ok: true, token });
      }
      if (path === "/stats-validate") {
        const s = await this.storage.get("statssess:" + body.token);
        return doJson({ ok: !!(s && s.exp > Date.now()) });
      }
      if (path === "/stats-logout") { await this.storage.delete("statssess:" + body.token); return doJson({ ok: true }); }
      if (path === "/stats-fail") return this.rateLimit(body.ip);
      return doJson({ error: "not found" }, 404);
    } catch (e) {
      return doJson({ error: "服务器出错：" + (e && e.message ? e.message : e) }, 500);
    }
  }
  async rateLimit(ip) {
    const key = "fail:" + ip + ":" + Math.floor(Date.now() / 36e5);
    const n = (await this.storage.get(key)) || 0;
    await this.storage.put(key, n + 1);
    return doJson({ error: n >= 20 ? "密码尝试太多次，一小时后再试" : null }, n >= 20 ? 429 : 200);
  }
  async visit(body) {
    const key = "visit:" + String(body.ts).padStart(15, "0") + ":" + randToken().slice(0, 8);
    await this.storage.put(key, {
      ts: body.ts, day: body.day, ip: body.ip, ua: body.ua,
      path: body.path, country: body.country, city: body.city,
    });
    // 只留最近 5000 条，防无限增长
    const all = await this.storage.list({ prefix: "visit:" });
    if (all.size > 5000) {
      const keys = [...all.keys()].slice(0, all.size - 5000);
      await this.storage.delete(keys);
    }
    return doJson({ ok: true });
  }
  async statsData(body) {
    const map = await this.storage.list({ prefix: "visit:" });
    const visits = [...map.values()].sort((a, b) => b.ts - a.ts);
    const todayVisits = visits.filter((v) => v.day === body.today);
    const uniq = (arr) => new Set(arr.map((v) => v.ip)).size;
    return doJson({
      ok: true,
      today: { count: todayVisits.length, ips: uniq(todayVisits) },
      total: { count: visits.length, ips: uniq(visits) },
      recent: visits.slice(0, 100),
    });
  }
}
function doJson(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

const PAGE_STYLE = `*{box-sizing:border-box}body{margin:0;font-family:"Microsoft YaHei",system-ui,sans-serif;background:#f2f2f7;color:#1c1c1e;padding:24px 16px}
.card{max-width:420px;margin:8vh auto;background:#fff;border-radius:14px;padding:28px 24px;box-shadow:0 2px 12px rgba(0,0,0,.06)}
h1{font-size:22px;margin:0 0 8px}p{color:#6e6e73;font-size:14px}
input{width:100%;padding:12px;border:1px solid #d1d1d6;border-radius:10px;font-size:16px;margin:8px 0}
button{background:#0071e3;color:#fff;border:0;border-radius:10px;padding:12px 18px;font-size:15px;cursor:pointer}
button.ghost{background:#e9e9ee;color:#1c1c1e}
.err{color:#d70015;font-size:14px;min-height:20px}`;

const STATS_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>访问统计 · 人气雷达 by 空闲</title>
<style>${PAGE_STYLE}
.wrap{max-width:980px;margin:0 auto}.card{max-width:none;margin:0 0 16px}
.nums{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.num{background:#f2f2f7;border-radius:12px;padding:16px;text-align:center}
.num b{font-size:30px;display:block}.num span{color:#6e6e73;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #eee;vertical-align:top}
.scroll{overflow-x:auto}.ua{color:#6e6e73;word-break:break-all;max-width:320px}
</style></head><body><div class="wrap">
<div class="card" id="loginCard" style="max-width:420px;margin:8vh auto"><h1>访问统计</h1><p>输入密码查看</p>
<input id="pw" type="password" placeholder="密码"><div class="err" id="loginErr"></div>
<button id="loginBtn" style="width:100%">登录</button></div>
<div id="panel" style="display:none">
<div class="card"><h1>访问统计</h1><p>只统计页面打开次数，接口请求不计数。最近 5000 条。</p>
<div class="nums">
<div class="num"><b id="todayCount">-</b><span>今日访问</span></div>
<div class="num"><b id="todayIps">-</b><span>今日独立 IP</span></div>
<div class="num"><b id="totalCount">-</b><span>总访问</span></div>
<div class="num"><b id="totalIps">-</b><span>总独立 IP</span></div>
</div><p><button class="ghost" id="refreshBtn">刷新</button> <button class="ghost" id="logoutBtn">退出</button></p></div>
<div class="card"><h1>最近访问</h1><div class="scroll"><table>
<thead><tr><th>时间</th><th>IP</th><th>地区</th><th>设备</th></tr></thead>
<tbody id="tbody"></tbody></table></div></div>
</div></div>
<script>
var $=function(id){return document.getElementById(id)};
function device(ua){
 if(/iPhone/.test(ua))return "iPhone";
 if(/iPad/.test(ua))return "iPad";
 if(/Android/.test(ua))return "安卓手机";
 if(/Windows/.test(ua))return "Windows 电脑";
 if(/Macintosh/.test(ua))return "Mac 电脑";
 if(/bot|crawler|spider/i.test(ua))return "爬虫";
 return "其他";
}
function esc(s){return String(s||"").replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
async function load(){
 var r=await fetch("/api/stats/data");var j=await r.json().catch(function(){return{}});
 if(!r.ok){$("loginCard").style.display="";$("panel").style.display="none";return}
 $("loginCard").style.display="none";$("panel").style.display="";
 $("todayCount").textContent=j.today.count;$("todayIps").textContent=j.today.ips;
 $("totalCount").textContent=j.total.count;$("totalIps").textContent=j.total.ips;
 $("tbody").innerHTML=j.recent.map(function(v){
  return "<tr><td>"+new Date(v.ts).toLocaleString("zh-CN",{hour12:false})+"</td><td>"+esc(v.ip)+"</td><td>"+
  esc([v.country,v.city].filter(Boolean).join(" "))+"</td><td>"+device(v.ua)+'<div class="ua">'+esc(v.ua)+"</div></td></tr>"
 }).join("")||'<tr><td colspan="4">还没有访问记录</td></tr>';
}
$("loginBtn").onclick=async function(){
 var r=await fetch("/api/stats/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:$("pw").value})});
 var j=await r.json().catch(function(){return{}});
 if(r.ok)load();else $("loginErr").textContent=j.error||"登录失败"};
$("pw").addEventListener("keydown",function(e){if(e.key==="Enter")$("loginBtn").click()});
$("refreshBtn").onclick=load;
$("logoutBtn").onclick=async function(){await fetch("/api/stats/logout",{method:"POST"});load()};
load();
</script></body></html>`;
