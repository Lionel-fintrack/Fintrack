/* FinTrack - service worker : fonctionnement hors ligne */
const V="fintrack-v1";
const CORE=["./","index.html","manifest.webmanifest","icon-192.png","icon-512.png","icon-maskable-512.png","apple-touch-icon.png","favicon.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
const keep=(r,x)=>{const c=x.clone();caches.open(V).then(k=>k.put(r,c)).catch(()=>{});return x};
self.addEventListener("fetch",e=>{
  const r=e.request;if(r.method!=="GET")return;
  const u=new URL(r.url);
  if(r.mode==="navigate"){
    e.respondWith(fetch(r).then(x=>keep("index.html",x)).catch(()=>caches.match("index.html")));return}
  if(u.origin===self.location.origin){
    e.respondWith(caches.match(r).then(h=>h||fetch(r).then(x=>keep(r,x))));return}
  if(/(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)){
    e.respondWith(caches.match(r).then(h=>h||fetch(r).then(x=>keep(r,x)).catch(()=>h)))}
});
