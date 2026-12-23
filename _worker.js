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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const statsResp = await handleStats(request, env, url, ctx);
    if (statsResp) return statsResp;
    if (url.pathname === "/api/hot-sources") {
      if (request.method !== "GET") return json({ error: "只支持 GET 请求" }, 405);
      return proxy(request, ctx, {
        upstream: HOT_UPSTREAM,
        referer: "https://ashareradar.com/?tab=hot",
        cacheSeconds: 15,
        staleSeconds: 30,
        cachePath: "/api/hot-sources",
        check: (data) =>
          Array.isArray(data.sources) && data.sources.length
            ? null
            : "数据源返回空数据",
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
        cacheSeconds: isHistory ? 7 * 24 * 3600 : 60,
        staleSeconds: isHistory ? 3600 : 120,
        cachePath: "/api/ztpool?date=" + date,
        check: (data) => data && data.data && Array.isArray(data.data.pool) ? null : "涨停池没返回数据",
        skipCache: (data) => !data.data.pool.length,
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
        cacheSeconds: isHistory ? 7 * 24 * 3600 : 60,
        staleSeconds: isHistory ? 3600 : 120,
        cachePath: "/api/zbpool?date=" + date,
        check: (data) => data && data.data && Array.isArray(data.data.pool) ? null : "炸板池没返回数据",
        skipCache: (data) => !data.data.pool.length,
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
        cacheSeconds: isHistory ? 7 * 24 * 3600 : 60,
        staleSeconds: isHistory ? 3600 : 120,
        cachePath: "/api/dtpool?date=" + date,
        check: (data) => data && data.data && Array.isArray(data.data.pool) ? null : "跌停池没返回数据",
        skipCache: (data) => !data.data.pool.length,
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
        cacheSeconds: 60,
        staleSeconds: 120,
        cachePath: "/api/quotes?codes=" + codes.slice().sort().join(","),
        check: (data) => data && data.data && Array.isArray(data.data.diff) ? null : "行情没返回数据",
        skipCache: (data) => !data.data.diff.length,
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
        cacheSeconds: 30,
        staleSeconds: 60,
        cachePath: "/api/yidong?type=" + type,
        check: (data) =>
          Array.isArray(data.List) ? null : "数据源返回的异动数据不完整",
        skipCache: (data) => !data.List.length,
      });
    }
    return env.ASSETS.fetch(request);
  },
};

// 大盘情绪：主要指数 + 沪深A股涨跌家数（服务端聚合，只回汇总，不把全市场明细发给页面）
// 边缘缓存 60 秒；某一路拿不到就回 null，页面标注缺口，不编数
async function handleMarket(request, ctx) {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/market", request.url), request);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const headers = { "User-Agent": UA, Accept: "application/json, text/plain, */*", "Accept-Language": "zh-CN,zh;q=0.9", Referer: "https://quote.eastmoney.com/" };
  const getJson = async (u) => {
    const r = await fetch(u, { headers, signal: AbortSignal.timeout(4500), cf: { cacheTtl: 60, cacheEverything: true } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  };
  let indices = null, breadth = null, volume = null;
  await Promise.all([(async () => { try {
    let j = null;
    for (const host of ["push2.eastmoney.com", "82.push2.eastmoney.com", "push2delay.eastmoney.com"]) {
      try { j = await getJson("https://" + host + "/api/qt/ulist.np/get?fltt=2&fields=f2,f3,f4,f6,f12,f14,f104,f105,f106&secids=1.000001,0.399001,0.399006,1.000688"); if (j && j.data) break; } catch (e) { j = null; }
    }
    const diff = j && j.data && j.data.diff;
    if (Array.isArray(diff) && diff.length) indices = diff;
  } catch (e) { /* 指数拿不到，页面标注 */ } })(), (async () => {
  // 全市场涨跌家数 + 涨跌幅分布分桶（沪深 + 北交所尝试合并，北交所拿不到不影响沪深）
  try {
    let up = 0, down = 0, flat = 0, suspended = 0, amount = 0, seen = 0;
    const dist = { up10:0, up8:0, up6:0, up4:0, up2:0, down2:0, down4:0, down6:0, down8:0, down10:0 };
    const eat = (diff) => {
      for (const q of diff) {
        const c = +q.f3;
        if (!isFinite(c)) { suspended++; }
        else if (c > 0) { up++; if (c >= 10) dist.up10++; else if (c >= 8) dist.up8++; else if (c >= 6) dist.up6++; else if (c >= 4) dist.up4++; else if (c >= 2) dist.up2++; }
        else if (c < 0) { down++; if (c <= -10) dist.down10++; else if (c <= -8) dist.down8++; else if (c <= -6) dist.down6++; else if (c <= -4) dist.down4++; else if (c <= -2) dist.down2++; }
        else flat++;
        if (isFinite(+q.f6)) amount += +q.f6;
      }
      seen += diff.length;
    };
    const pages = await Promise.all([1,2,3,4,5,6].map(pn =>
      getJson("https://82.push2.eastmoney.com/api/qt/clist/get?pn=" + pn + "&pz=1000&po=1&np=1&ut=bd1d9ddb04089700cf9c27f6f7426281&fltt=2&invt=2&fid=f3&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23&fields=f3,f6")
        .then(j => (j && j.data && j.data.diff) || []).catch(() => [])));
    for (const diff of pages) if (Array.isArray(diff) && diff.length) eat(diff);
    let bj = false;
    try {
      const j = await getJson("https://82.push2.eastmoney.com/api/qt/clist/get?pn=1&pz=1000&po=1&np=1&ut=bd1d9ddb04089700cf9c27f6f7426281&fltt=2&invt=2&fid=f3&fs=m:0+t:81+s:2048&fields=f3,f6");
      const diff = j && j.data && j.data.diff;
      if (Array.isArray(diff) && diff.length > 50 && diff.length < 1000) { eat(diff); bj = true; }
    } catch (e) { /* 北交所拿不到，只算沪深 */ }
    if (seen > 1000) breadth = { up, down, flat, suspended, total: up + down + flat, amount, dist, bj };
  } catch (e) { /* 涨跌家数拿不到，页面标注 */ } })(), (async () => {
  // 分时量能：上证+深成指数分时成交额逐分钟累计，ndays=2 含上一交易日
  try {
    const byDay = {}; // date -> {time: amountSum}
    const fetchTrend = async secid => {
      for (let attempt = 0; attempt < 2; attempt++)
      for (const host of ["push2his.eastmoney.com", "push2.eastmoney.com", "push2delay.eastmoney.com"]) {
        try {
          const j = await getJson("https://" + host + "/api/qt/stock/trends2/get?secid=" + secid +
            "&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=2&forcect=1");
          if (j && j.data && Array.isArray(j.data.trends) && j.data.trends.length > 50) return j;
        } catch (e) { /* 换下一个域名 */ }
      }
      return null;
    };
    const trendJs = await Promise.all(["1.000001", "0.399001"].map(fetchTrend));
    for (const j of trendJs) {
      const trends = j && j.data && j.data.trends;
      if (!Array.isArray(trends)) continue;
      for (const line of trends) {
        const p = String(line).split(",");
        if (p.length < 7) continue;
        const dt = p[0].trim(), amt = +p[6];
        if (!isFinite(amt)) continue;
        const date = dt.slice(0, 10), time = dt.slice(11, 16);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) continue;
        (byDay[date] = byDay[date] || {})[time] = (byDay[date][time] || 0) + amt;
      }
    }
    const dates = Object.keys(byDay).sort();
    if (dates.length) {
      const mk = (date) => {
        if (!date) return null;
        let cum = 0;
        const pts = Object.keys(byDay[date]).sort().map(t => { cum += byDay[date][t]; return { t, cum }; });
        return { date, pts, total: cum };
      };
      volume = { today: mk(dates[dates.length - 1]), prev: dates.length > 1 ? mk(dates[dates.length - 2]) : null };
    }
  } catch (e) { /* 分时量能拿不到，页面标注 */ } })()]);
  if (!breadth && indices && indices.length >= 2 && isFinite(+indices[0].f104) && isFinite(+indices[1].f104)) {
    const up = (+indices[0].f104 || 0) + (+indices[1].f104 || 0);
    const down = (+indices[0].f105 || 0) + (+indices[1].f105 || 0);
    const flat = (+indices[0].f106 || 0) + (+indices[1].f106 || 0);
    if (up + down + flat > 1000) breadth = { up, down, flat, suspended: null, total: up + down + flat, amount: null, dist: null, bj: false };
  }
  if (!indices && !breadth && !volume) return json({ error: "大盘数据没返回" }, 502);
  const resp = new Response(JSON.stringify({ indices, breadth, volume }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=60, stale-while-revalidate=120",
      "X-Content-Type-Options": "nosniff",
    },
  });
  ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

// 同花顺涨停揭秘：涨停原因题材（免登录），按日期缓存；历史7天、今日60秒
async function handleZtReason(request, ctx, date) {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/zt-reason?date=" + date, request.url), request);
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
      "Cache-Control": "public, max-age=" + (isHistory ? 7 * 24 * 3600 : 60) + ", s-maxage=" + (isHistory ? 7 * 24 * 3600 : 60),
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
    check: (data) =>
      Array.isArray(data.stocks) ? null : "数据源返回的龙虎榜数据不完整",
    // 这一天没数据（非交易日/未披露）时不缓存，免得把空结果钉死
    skipCache: (data) => !data.stocks.length,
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
  const body = await upstream.text();
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return json({ error: "数据源返回的不是有效数据" }, 502);
  }
  const problem = opts.check ? opts.check(data) : null;
  if (problem) return json({ error: problem }, 502);

  const noCache = opts.skipCache && opts.skipCache(data);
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
