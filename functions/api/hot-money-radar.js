// 突然空闲热点雷达 · 龙虎榜数据转发（Cloudflare Pages Functions，Git 部署用）
// 与根目录 _worker.js 里 /api/hot-money-radar 是同一份逻辑，改一处记得同步另一处。
// GET /api/hot-money-radar（可带 ?date=YYYY-MM-DD）-> 上游接口。
// 龙虎榜一天一更、单次约 2MB：最新一期边缘缓存 1 小时，历史日期缓存 7 天，不要高频刷。
// 上游是未公开接口、无跨域支持，靠这里转发+缓存。
const UPSTREAM = "https://ashareradar.com/api/hot-money-radar";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  // 只允许一个 date 参数，且必须是合法的 YYYY-MM-DD，防止任意参数透传到上游
  const keys = [...url.searchParams.keys()];
  if (keys.some((k) => k !== "date") || keys.length > 1) {
    return json({ error: "参数不对：只允许带一个 date 日期参数" }, 400);
  }
  const date = url.searchParams.get("date") || "";
  if (date && !isValidDate(date)) {
    return json({ error: "日期格式不对，要 2026-12-21 这样" }, 400);
  }
  const isHistory = date && date < shanghaiToday();
  const cacheSeconds = isHistory ? 7 * 24 * 3600 : 3600;
  const staleSeconds = isHistory ? 24 * 3600 : 3600;

  const cache = caches.default;
  const cacheKey = new Request(
    new URL(
      "/api/hot-money-radar" + (date ? "?date=" + date : ""),
      context.request.url
    ),
    context.request
  );
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  let upstream;
  try {
    upstream = await fetch(
      UPSTREAM + (date ? "?date=" + encodeURIComponent(date) : ""),
      {
        headers: {
          "User-Agent": UA,
          Accept: "application/json, text/plain, */*",
          "Accept-Language": "zh-CN,zh;q=0.9",
          Referer: "https://ashareradar.com/?tab=smart",
        },
        cf: { cacheTtl: cacheSeconds, cacheEverything: true },
      }
    );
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
  if (!Array.isArray(data.stocks)) {
    return json({ error: "数据源返回的龙虎榜数据不完整" }, 502);
  }
  // 这一天没数据（非交易日/未披露）时不缓存，免得把空结果钉死
  const noCache = !data.stocks.length;
  const resp = new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": noCache
        ? "no-store"
        : `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}, stale-while-revalidate=${staleSeconds}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
  if (!noCache) context.waitUntil(cache.put(cacheKey, resp.clone()));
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
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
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
