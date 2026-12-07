/* FinTrack - service worker : fonctionnement hors ligne */
const V="fintrack-v3";
const CORE=["./","index.html","manifest.webmanifest","icon-192.png","icon-512.png","icon-maskable-512.png","apple-touch-icon.png","favicon.png"];
/* Installation tolérante : un fichier manquant n'empêche plus l'installation */
self.addEventListener("install",e=>{e.waitUntil(caches.open(V).then(c=>Promise.allSettled(CORE.map(u=>c.add(u)))).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
const keep=(r,x)=>{const c=x.clone();caches.open(V).then(k=>k.put(r,c)).catch(()=>{});return x};
self.addEventListener("fetch",e=>{
  const r=e.request;if(r.method!=="GET")return;
  const u=new URL(r.url);
  if(r.mode==="navigate"){
    /* on ne met en cache que les réponses valides (pas les 404/500) */
    e.respondWith(fetch(r).then(x=>x.ok?keep("index.html",x):x).catch(()=>caches.match("index.html")));return}
  if(u.origin===self.location.origin){
    e.respondWith(caches.match(r).then(h=>h||fetch(r).then(x=>x.ok?keep(r,x):x)));return}
  /* polices Google + bibliothèque Supabase (jsDelivr) : mises en cache pour le hors ligne */
  if(/(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net)$/.test(u.hostname)){
    e.respondWith(caches.match(r).then(h=>h||fetch(r).then(x=>keep(r,x)).catch(()=>h)))}
});
