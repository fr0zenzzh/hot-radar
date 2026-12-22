// 突然空闲热点雷达 · 热点榜数据转发（Cloudflare Pages Functions，Git 部署用）
// 与根目录 _worker.js 里 /api/hot-sources 是同一份逻辑，改一处记得同步另一处。
// GET /api/hot-sources -> 上游接口，边缘缓存 15 秒，防刷。
// 上游是未公开接口、无跨域支持，靠这里转发+缓存，不要改成高频刷新。
const UPSTREAM = "https://ashareradar.com/api/hot-sources";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function onRequestGet(context) {
  const cache = caches.default;
  const cacheKey = new Request(
    new URL("/api/hot-sources", context.request.url),
    context.request
  );
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  let upstream;
  try {
    upstream = await fetch(UPSTREAM, {
      headers: {
        "User-Agent": UA,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: "https://ashareradar.com/?tab=hot",
      },
      cf: { cacheTtl: 15, cacheEverything: true },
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
  if (!Array.isArray(data.sources) || !data.sources.length) {
    return json({ error: "数据源返回空数据" }, 502);
  }
  const resp = new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control":
        "public, max-age=15, s-maxage=15, stale-while-revalidate=30",
      "X-Content-Type-Options": "nosniff",
    },
  });
  context.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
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
