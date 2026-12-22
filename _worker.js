// 突然空闲热点雷达 · 数据转发（Cloudflare Pages 高级模式）
// 拖拽上传不支持 functions 文件夹，但支持 _worker.js，所以转发逻辑放这里，这个文件不能少。
// GET /api/hot-sources      -> 热点榜上游接口，边缘缓存 15 秒
// GET /api/hot-money-radar  -> 龙虎榜上游接口（可带 ?date=YYYY-MM-DD），边缘缓存 1 小时，历史日期 7 天
// GET /api/yidong?type=hot|index|many|zdjk -> 热门股异动四类名单，边缘缓存 30 秒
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
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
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
