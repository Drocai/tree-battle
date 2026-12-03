/* RNGERS service worker — offline + installability without staleness.
   The app is a single HTML file that ships updates often, so the document is
   NETWORK-FIRST (always latest when online; cached copy only as an offline
   fallback). Other same-origin assets are stale-while-revalidate. Cross-origin
   (Supabase API, CDN) always hits the network so live data is never cached. */
const CACHE='rngers-v7';
const SHELL=['./','./index.html','./manifest.webmanifest'];

self.addEventListener('install',e=>{
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).catch(()=>{}));
  self.skipWaiting();
});
self.addEventListener('activate',e=>{
  // purge every previous cache (busts stale shells from older versions)
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))));
  self.clients.claim();
});
// ---- Web Push: show re-engagement nudges + focus the app on tap ----
const ICON="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'%3E%3Crect width='512' height='512' fill='%230c0f10'/%3E%3Crect x='148' y='168' width='216' height='180' rx='26' fill='%23161d22' stroke='%23c9f73a' stroke-width='12'/%3E%3Crect x='180' y='214' width='56' height='40' rx='9' fill='%23c9f73a'/%3E%3Crect x='276' y='214' width='56' height='40' rx='9' fill='%23c9f73a'/%3E%3Crect x='206' y='292' width='100' height='18' rx='7' fill='%233a464d'/%3E%3Cline x1='256' y1='168' x2='256' y2='128' stroke='%23c9f73a' stroke-width='12'/%3E%3Ccircle cx='256' cy='118' r='15' fill='%23c97aff'/%3E%3C/svg%3E";
self.addEventListener('push',e=>{
  let d={title:'RNGERS',body:'Your rig needs you.',url:'/'};
  try{ if(e.data) d=Object.assign(d,e.data.json()); }catch(_){}
  e.waitUntil(self.registration.showNotification(d.title,{
    body:d.body, icon:ICON, badge:ICON,
    data:{url:d.url||'/'}, vibrate:[40,30,60], tag:d.tag||'rngers'
  }));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const url=(e.notification.data&&e.notification.data.url)||'/';
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(ws=>{
    for(const w of ws){ if('focus' in w){ w.navigate&&w.navigate(url); return w.focus(); } }
    if(clients.openWindow) return clients.openWindow(url);
  }));
});
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET') return;
  const url=new URL(req.url);
  if(url.origin!==location.origin) return;             // Supabase / CDN → network

  const isDoc = req.mode==='navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
  if(isDoc){
    // NETWORK-FIRST: latest build when online, cached shell when offline.
    e.respondWith(
      fetch(req).then(resp=>{
        const copy=resp.clone();
        caches.open(CACHE).then(c=>{try{c.put(req,copy);}catch(_){}});
        return resp;
      }).catch(()=> caches.match(req).then(r=> r || caches.match('./index.html')))
    );
    return;
  }
  // other same-origin assets: serve cache fast, refresh in the background.
  e.respondWith(
    caches.match(req).then(r=>{
      const net=fetch(req).then(resp=>{
        const copy=resp.clone();
        caches.open(CACHE).then(c=>{try{c.put(req,copy);}catch(_){}});
        return resp;
      }).catch(()=>r);
      return r || net;
    })
  );
});
