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
const ADMIN_PW_HASH = "78d24cac48b362ec46d23d7be09d53dbca458ccc53a8ffaabce7cf603cbad102";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const authResp = await handleAuth(request, env, url);
    if (authResp) return authResp;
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

// ===== 授权码系统 =====
// 数据存 Durable Object（AuthStore），部署自动建，不用手动建 KV。
// 无授权：首页只给激活页，/api/* 数据接口 401。控制台 /admin。
async function handleAuth(request, env, url) {
  const path = url.pathname;
  if (path === "/admin") return htmlPage(ADMIN_HTML);
  if (path.startsWith("/api/admin/")) return handleAdminApi(request, env, path);
  if (path === "/api/auth/activate" && request.method === "POST") {
    const body = await readJson(request);
    const r = await doCall(env, "/activate", { ...body, ip: clientIp(request) });
    return jsonWithCookie(r.data, r.status, r.data && r.data.token ? cookie("radar_sess", r.data.token, 180 * 86400) : null, true);
  }
  if (path === "/api/auth/logout" && request.method === "POST") {
    const token = getCookie(request, "radar_sess");
    if (token) await doCall(env, "/logout", { token });
    return jsonWithCookie({ ok: true }, 200, cookie("radar_sess", "", 0));
  }
  const isDataApi = path.startsWith("/api/");
  const isPage = path === "/" || path === "/index.html";
  if (isDataApi || isPage) {
    const token = getCookie(request, "radar_sess");
    const ok = token && (await doCall(env, "/validate", { token })).data.ok;
    if (!ok) {
      if (isDataApi) return json({ error: "未授权，请先输入授权码激活" }, 401);
      return htmlPage(ACTIVATE_HTML, 401);
    }
  }
  return null;
}

async function handleAdminApi(request, env, path) {
  if (path === "/api/admin/login" && request.method === "POST") {
    const body = await readJson(request);
    const hash = await sha256(String(body.password || ""));
    if (hash !== ADMIN_PW_HASH) {
      const r = await doCall(env, "/admin-fail", { ip: clientIp(request) });
      return json({ error: r.data.error || "密码不对" }, 401);
    }
    const r = await doCall(env, "/admin-session", {});
    return jsonWithCookie({ ok: true }, 200, cookie("radar_admin", r.data.token, 7 * 86400), true);
  }
  const token = getCookie(request, "radar_admin");
  const ok = token && (await doCall(env, "/admin-validate", { token })).data.ok;
  if (!ok) return json({ error: "请先登录控制台" }, 401);
  if (path === "/api/admin/logout" && request.method === "POST") {
    await doCall(env, "/admin-logout", { token });
    return jsonWithCookie({ ok: true }, 200, cookie("radar_admin", "", 0));
  }
  if (path === "/api/admin/codes" && request.method === "GET") {
    const r = await doCall(env, "/list", {});
    return json(r.data, r.status);
  }
  if (path === "/api/admin/codes" && request.method === "POST") {
    const body = await readJson(request);
    const r = await doCall(env, "/create", body);
    return json(r.data, r.status);
  }
  const m = /^\/api\/admin\/codes\/([A-Z0-9-]+)\/action$/.exec(path);
  if (m && request.method === "POST") {
    const body = await readJson(request);
    const r = await doCall(env, "/action", { code: m[1], action: body.action });
    return json(r.data, r.status);
  }
  return json({ error: "接口不存在" }, 404);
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
function randCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  const s = [...a].map((b) => chars[b % chars.length]).join("");
  return s.slice(0, 4) + "-" + s.slice(4, 8) + "-" + s.slice(8, 12);
}

export class AuthStore {
  constructor(state) { this.storage = state.storage; }
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const body = await request.json().catch(() => ({}));
    try {
      if (path === "/activate") return this.activate(body);
      if (path === "/validate") return this.validate(body);
      if (path === "/logout") { await this.storage.delete("sess:" + body.token); return doJson({ ok: true }); }
      if (path === "/admin-session") {
        const token = randToken();
        await this.storage.put("adminsess:" + token, { exp: Date.now() + 7 * 864e5 });
        return doJson({ ok: true, token });
      }
      if (path === "/admin-validate") {
        const s = await this.storage.get("adminsess:" + body.token);
        return doJson({ ok: !!(s && s.exp > Date.now()) });
      }
      if (path === "/admin-logout") { await this.storage.delete("adminsess:" + body.token); return doJson({ ok: true }); }
      if (path === "/admin-fail") return this.rateLimit(body.ip, "管理员密码尝试太多次，一小时后再试");
      if (path === "/create") return this.create(body);
      if (path === "/list") return this.list();
      if (path === "/action") return this.action(body);
      return doJson({ error: "not found" }, 404);
    } catch (e) {
      return doJson({ error: "服务器出错：" + (e && e.message ? e.message : e) }, 500);
    }
  }
  async rateLimit(ip, msg) {
    const key = "fail:" + ip + ":" + Math.floor(Date.now() / 36e5);
    const n = (await this.storage.get(key)) || 0;
    await this.storage.put(key, n + 1);
    return doJson({ error: n >= 20 ? msg : null, blocked: n >= 20 }, n >= 20 ? 429 : 200);
  }
  async isBlocked(ip) {
    const key = "fail:" + ip + ":" + Math.floor(Date.now() / 36e5);
    return ((await this.storage.get(key)) || 0) >= 20;
  }
  async activate(body) {
    const code = String(body.code || "").trim().toUpperCase();
    const deviceId = String(body.deviceId || "").slice(0, 64);
    if (!code || !deviceId) return doJson({ error: "请输入授权码" }, 400);
    if (await this.isBlocked(body.ip)) return doJson({ error: "尝试太多次，一小时后再试" }, 429);
    const rec = await this.storage.get("code:" + code);
    if (!rec) { await this.rateLimit(body.ip, ""); return doJson({ error: "授权码不存在" }, 401); }
    if (rec.status !== "active") return doJson({ error: "授权码已被停用" }, 403);
    if (rec.expiresAt && rec.expiresAt < Date.now()) return doJson({ error: "授权码已到期" }, 403);
    if (rec.deviceId && rec.deviceId !== deviceId)
      return doJson({ error: "授权码已绑定其他设备，找管理员解绑" }, 403);
    rec.deviceId = deviceId;
    rec.fingerprint = String(body.fingerprint || "").slice(0, 128);
    rec.lastUsedAt = Date.now();
    if (!rec.activatedAt) rec.activatedAt = Date.now();
    await this.storage.put("code:" + code, rec);
    const token = randToken();
    await this.storage.put("sess:" + token, { code, deviceId, exp: Date.now() + 180 * 864e5 });
    return doJson({ ok: true, token });
  }
  async validate(body) {
    const s = await this.storage.get("sess:" + body.token);
    if (!s || s.exp < Date.now()) return doJson({ ok: false });
    const rec = await this.storage.get("code:" + s.code);
    const ok = rec && rec.status === "active" && rec.deviceId === s.deviceId &&
      (!rec.expiresAt || rec.expiresAt > Date.now());
    return doJson({ ok: !!ok });
  }
  async create(body) {
    const count = Math.min(100, Math.max(1, parseInt(body.count) || 1));
    const days = Math.max(0, parseInt(body.days) || 0);
    const note = String(body.note || "").slice(0, 100);
    const codes = [];
    for (let i = 0; i < count; i++) {
      let code = randCode();
      while (await this.storage.get("code:" + code)) code = randCode();
      await this.storage.put("code:" + code, {
        code, note, status: "active", deviceId: "", fingerprint: "",
        createdAt: Date.now(), activatedAt: 0, lastUsedAt: 0,
        expiresAt: days ? Date.now() + days * 864e5 : 0,
      });
      codes.push(code);
    }
    return doJson({ ok: true, codes });
  }
  async list() {
    const map = await this.storage.list({ prefix: "code:" });
    const codes = [...map.values()].sort((a, b) => b.createdAt - a.createdAt);
    return doJson({ ok: true, codes });
  }
  async action(body) {
    const key = "code:" + body.code;
    const rec = await this.storage.get(key);
    if (!rec) return doJson({ error: "授权码不存在" }, 404);
    if (body.action === "delete") { await this.storage.delete(key); return doJson({ ok: true }); }
    if (body.action === "disable") rec.status = "disabled";
    else if (body.action === "enable") rec.status = "active";
    else if (body.action === "unbind") { rec.deviceId = ""; rec.fingerprint = ""; }
    else return doJson({ error: "操作不对" }, 400);
    await this.storage.put(key, rec);
    return doJson({ ok: true });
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
input,select{width:100%;padding:12px;border:1px solid #d1d1d6;border-radius:10px;font-size:16px;margin:8px 0}
button{background:#0071e3;color:#fff;border:0;border-radius:10px;padding:12px 18px;font-size:15px;cursor:pointer}
button.ghost{background:#e9e9ee;color:#1c1c1e}button.danger{background:#d70015}
.err{color:#d70015;font-size:14px;min-height:20px}.ok{color:#248a3d;font-size:14px}`;

const ACTIVATE_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>突然空闲热点雷达</title>
<style>${PAGE_STYLE}</style></head><body>
<div class="card"><h1>突然空闲热点雷达</h1><p>输入授权码激活本设备后使用。</p>
<input id="code" placeholder="XXXX-XXXX-XXXX" autocomplete="off" style="text-transform:uppercase">
<div class="err" id="err"></div><button id="btn" style="width:100%">激活</button></div>
<script>
function deviceId(){var id=localStorage.getItem("radar_device");if(!id){id=(crypto.randomUUID?crypto.randomUUID():"d"+Date.now()+Math.random().toString(16).slice(2));localStorage.setItem("radar_device",id)}return id}
function fp(){var s=[navigator.userAgent,screen.width+"x"+screen.height,navigator.language,Intl.DateTimeFormat().resolvedOptions().timeZone].join("|");var h=0;for(var i=0;i<s.length;i++){h=(h*31+s.charCodeAt(i))>>>0}return h.toString(16)}
document.getElementById("btn").onclick=async function(){
 var err=document.getElementById("err");err.textContent="";
 var r=await fetch("/api/auth/activate",{method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({code:document.getElementById("code").value,deviceId:deviceId(),fingerprint:fp()})});
 var j=await r.json().catch(function(){return{}});
 if(r.ok){location.href="/"}else{err.textContent=j.error||"激活失败"}
};
document.getElementById("code").addEventListener("keydown",function(e){if(e.key==="Enter")document.getElementById("btn").click()});
</script></body></html>`;

const ADMIN_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>授权码控制台</title>
<style>${PAGE_STYLE}
.wrap{max-width:980px;margin:0 auto}.card{max-width:none;margin:0 0 16px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.row input{width:auto;flex:1;min-width:110px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #eee;vertical-align:top}
td button{padding:5px 9px;font-size:12px;margin:1px}.tag{padding:2px 7px;border-radius:8px;background:#e6f4ea;color:#248a3d}
.tag.off{background:#fde8e9;color:#d70015}.scroll{overflow-x:auto}code{font-size:13px}
</style></head><body><div class="wrap">
<div class="card" id="loginCard"><h1>授权码控制台</h1><p>管理员登录</p>
<input id="pw" type="password" placeholder="管理员密码"><div class="err" id="loginErr"></div>
<button id="loginBtn" style="width:100%">登录</button></div>
<div id="panel" style="display:none">
<div class="card"><h1>生成授权码</h1><div class="row">
<input id="count" type="number" value="1" min="1" max="100" title="数量">
<input id="days" type="number" value="0" min="0" title="有效期天数，0=永久">
<input id="note" placeholder="备注，如：给谁">
<button id="genBtn">生成</button><button class="ghost" id="logoutBtn">退出</button></div>
<p>有效期填 0 是永久。</p><div class="ok" id="genOut"></div></div>
<div class="card"><h1>授权码列表</h1><div class="scroll"><table>
<thead><tr><th>授权码</th><th>备注</th><th>状态</th><th>设备</th><th>到期</th><th>创建</th><th>操作</th></tr></thead>
<tbody id="tbody"></tbody></table></div></div>
</div></div>
<script>
var $=function(id){return document.getElementById(id)};
function fmt(t){return t?new Date(t).toLocaleDateString("zh-CN"):"永久"}
async function api(path,opts){var r=await fetch(path,opts);var j=await r.json().catch(function(){return{}});return{r:r,j:j}}
async function load(){
 var x=await api("/api/admin/codes");
 if(!x.r.ok){$("loginCard").style.display="";$("panel").style.display="none";return}
 $("loginCard").style.display="none";$("panel").style.display="";
 $("tbody").innerHTML=x.j.codes.map(function(c){
  var expired=c.expiresAt&&c.expiresAt<Date.now();
  var st=c.status!=="active"?'<span class="tag off">已停用</span>':expired?'<span class="tag off">已到期</span>':'<span class="tag">正常</span>';
  return "<tr><td><code>"+c.code+"</code></td><td>"+(c.note||"")+"</td><td>"+st+"</td><td>"+(c.deviceId?"已绑定":"未绑定")+"</td><td>"+fmt(c.expiresAt)+"</td><td>"+fmt(c.createdAt)+"</td><td>"+
  (c.status==="active"?'<button class="ghost" data-a="disable" data-c="'+c.code+'">停用</button>':'<button class="ghost" data-a="enable" data-c="'+c.code+'">启用</button>')+
  '<button class="ghost" data-a="unbind" data-c="'+c.code+'">解绑</button>'+
  '<button class="danger" data-a="delete" data-c="'+c.code+'">删除</button></td></tr>"}).join("")||'<tr><td colspan="7">还没有授权码</td></tr>';
 document.querySelectorAll("[data-a]").forEach(function(b){b.onclick=async function(){
  if(b.dataset.a==="delete"&&!confirm("删除这个授权码？"))return;
  await api("/api/admin/codes/"+b.dataset.c+"/action",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:b.dataset.a})});
  load()}});
}
$("loginBtn").onclick=async function(){
 var x=await api("/api/admin/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:$("pw").value})});
 if(x.r.ok)load();else $("loginErr").textContent=x.j.error||"登录失败"};
$("pw").addEventListener("keydown",function(e){if(e.key==="Enter")$("loginBtn").click()});
$("genBtn").onclick=async function(){
 var x=await api("/api/admin/codes",{method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({count:+$("count").value,days:+$("days").value,note:$("note").value})});
 $("genOut").textContent=x.r.ok?("已生成："+x.j.codes.join("  ")):(x.j.error||"生成失败");load()};
$("logoutBtn").onclick=async function(){await api("/api/admin/logout",{method:"POST"});load()};
load();
</script></body></html>`;
