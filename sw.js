// Todo Calendar Board Service Worker
// 方針：
// - 画面（HTML）は保存済みを先に返してすぐ起動する（v134 まではネットワーク優先で、起動のたびに最大4秒待っていた）。
//   同時に裏で最新を取りに行き（no-store）、内容が変わっていたら保存し直して画面に「新しい版」を知らせる。
//   保存済みが無い初回だけはネットワークの結果を待つ。
// - アイコンやマニフェストも保存済みを先に返し、裏で更新する。
// - 版ごとにキャッシュ名を変え、有効化の時に同じアプリの古いキャッシュだけを削除する
//   （github.io の同じアカウントの別アプリのキャッシュには触れない）。
const VERSION = "v134";
const CACHE_PREFIX = "todo-calendar-board-";
const CACHE_NAME = CACHE_PREFIX + VERSION;
const HTML_URL = new URL("./index.html", self.registration.scope).href;
const CORE_ASSETS = ["./index.html", "./manifest.webmanifest"];
const OPTIONAL_ASSETS = ["./icon-192.png", "./icon-512.png", "./icon-maskable-192.png", "./icon-maskable-512.png"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    for (const path of CORE_ASSETS) {
      const url = new URL(path, self.registration.scope).href;
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("取得に失敗しました: " + path);
      await cache.put(url, response);
    }
    // アイコンは無くてもインストールを失敗させない。
    await Promise.all(OPTIONAL_ASSETS.map(async path => {
      try {
        const url = new URL(path, self.registration.scope).href;
        const response = await fetch(url, { cache: "no-store" });
        if (response.ok) await cache.put(url, response);
      } catch {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

function isHtmlRequest(request, url) {
  if (request.mode === "navigate") return true;
  const scope = new URL(self.registration.scope);
  return url.origin === scope.origin && (url.pathname === scope.pathname || url.pathname === scope.pathname + "index.html");
}

// 最新のHTMLを取得して保存する。保存済みと内容が違えば、開いている画面に知らせる。
async function refreshHtml(cache, previous) {
  const response = await fetch(HTML_URL, { cache: "no-store" });
  if (!response.ok) return response;
  let changed = false;
  if (previous) {
    const oldTag = previous.headers.get("etag"), newTag = response.headers.get("etag");
    changed = oldTag && newTag ? oldTag !== newTag : (await previous.text()) !== (await response.clone().text());
  }
  await cache.put(HTML_URL, response.clone());
  if (changed) {
    const windows = await self.clients.matchAll({ type: "window" });
    windows.forEach(client => client.postMessage({ type: "html-updated" }));
  }
  return response;
}

async function htmlCacheFirst(event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(HTML_URL);
  const refresh = refreshHtml(cache, cached ? cached.clone() : null).catch(() => null);
  if (cached) {
    event.waitUntil(refresh);
    return cached;
  }
  // 保存済みが無い時は、ネットワークの結果を待つ。
  const fresh = await refresh;
  return fresh || new Response("オフラインのため開けません。通信できる場所で開き直してください。",
    { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

async function assetCacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  const update = fetch(request, { cache: "no-store" }).then(async response => {
    if (response.ok) await cache.put(request, response.clone());
    return response;
  }).catch(() => null);
  if (cached) return cached;
  const fresh = await update;
  return fresh || new Response("", { status: 504, statusText: "offline" });
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/sw.js")) return;
  if (isHtmlRequest(request, url)) {
    event.respondWith(htmlCacheFirst(event));
    return;
  }
  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname)) return;
  event.respondWith(assetCacheFirst(request));
});
