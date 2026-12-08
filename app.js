'use strict';
/* Waymark — local-first personal map. All data in localStorage. */
const $ = id => document.getElementById(id);
const store = {
  get(k, d){ try{ const v = localStorage.getItem('wmk_'+k); return v ? JSON.parse(v) : d; }catch(e){ return d; } },
  set(k, v){ try{ localStorage.setItem('wmk_'+k, JSON.stringify(v)); }catch(e){ say('Storage full — delete some history.'); } }
};
let places = store.get('places', []);
let lists = store.get('lists', ['Favourites']);
let fogCells = store.get('fog', []);       // [[cellLat, cellLon], ...] at 0.004 deg
let history = store.get('hist', []);       // [{t, lat, lon}]
let exploring = false, watchId = null, lastHist = 0;
let addLatLng = null, editId = null, curRating = 0, listFilter = 'all';

const save = () => { store.set('places', places); store.set('lists', lists); store.set('fog', fogCells); store.set('hist', history); };

function say(msg, ms=4000){ const p=$('pill'); p.textContent=msg; p.style.display=msg?'block':'none';
  clearTimeout(say.t); if(msg) say.t=setTimeout(()=>p.style.display='none', ms); }

/* ---------- map ---------- */
const map = L.map('map',{zoomControl:false,attributionControl:true}).setView([22.5,82.5],5);
L.control.zoom({position:'bottomright'}).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,
  attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).addTo(map);

const markerLayer = L.layerGroup().addTo(map);
function starSvg(on){ return ''; }
function renderMarkers(){
  markerLayer.clearLayers();
  for(const pl of places){
    if(listFilter!=='all' && pl.list!==listFilter) continue;
    const ic = L.divIcon({className:'', iconSize:[30,38], iconAnchor:[15,36],
      html:`<svg viewBox="0 0 24 32" width="30" height="38"><path d="M12 1a10 10 0 0 1 10 10c0 7.5-10 20-10 20S2 18.5 2 11A10 10 0 0 1 12 1z" fill="#0a66ff" stroke="#fff" stroke-width="1.6"/><text x="12" y="14" text-anchor="middle" font-size="9" font-weight="700" fill="#fff">${(pl.rating||'')}</text></svg>`});
    const mk = L.marker([pl.lat, pl.lon], {icon: ic});
    mk.on('click', ()=> openEdit(pl));
    mk.addTo(markerLayer);
  }
}

/* fog of war */
const fogCanvas = document.createElement('canvas');
fogCanvas.style.pointerEvents = 'none';
const FogLayer = L.Layer.extend({
  onAdd(){ this._el = fogCanvas; L.DomUtil.addClass(this._el,'fog-cv');
    map.getPanes().overlayPane.appendChild(this._el);
    map.on('moveend zoomend resize viewreset', this._draw, this); this._draw(); },
  onRemove(){ map.getPanes().overlayPane.removeChild(this._el); map.off('moveend zoomend resize viewreset', this._draw, this); },
  _draw(){
    const size = map.getSize();
    this._el.width = size.x; this._el.height = size.y;
    const tl = map.containerPointToLayerPoint([0,0]);
    L.DomUtil.setPosition(this._el, tl);
    const ctx = this._el.getContext('2d');
    ctx.clearRect(0,0,size.x,size.y);
    if(!exploring && !fogCells.length) return;
    ctx.fillStyle = 'rgba(15,20,35,0.42)';
    ctx.fillRect(0,0,size.x,size.y);
    ctx.globalCompositeOperation = 'destination-out';
    for(const c of fogCells){
      const ll = L.latLng(c[0]+0.002, c[1]+0.002);
      const pt = map.latLngToContainerPoint(ll);
      const pr = map.latLngToContainerPoint(L.latLng(c[0]+0.002, c[1]+0.002 + 0.004)).distanceTo(pt) * 1.6 || 26;
      const r = Math.max(26, Math.min(90, pr*2.2));
      const g = ctx.createRadialGradient(pt.x,pt.y,r*0.3,pt.x,pt.y,r);
      g.addColorStop(0,'rgba(0,0,0,1)'); g.addColorStop(1,'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(pt.x,pt.y,r,0,7); ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
});
const fog = new FogLayer(); fog.addTo(map);

function cellOf(lat, lon){ return [Math.floor(lat/0.004)*0.004, Math.floor(lon/0.004)*0.004]; }
function addVisit(lat, lon){
  const c = cellOf(lat, lon);
  if(!fogCells.some(x => x[0]===c[0] && x[1]===c[1])){
    fogCells.push(c);
    if(fogCells.length > 60000) fogCells = fogCells.slice(-50000);
  }
  const now = Date.now();
  if(now - lastHist > 45000){
    lastHist = now;
    history.push({t: now, lat, lon});
    if(history.length > 2000) history = history.slice(-1500);
  }
  save();
  fog._draw();
}

/* explore toggle */
$('exploreFab').onclick = () => {
  exploring = !exploring;
  $('exploreFab').classList.toggle('on', exploring);
  if(exploring){
    if(!navigator.geolocation){ say('Location not available on this device.'); exploring=false; $('exploreFab').classList.remove('on'); return; }
    say('Explore on — fog lifts where you go. GPS is used on this device only; map tiles load from OpenStreetMap.', 6000);
    watchId = navigator.geolocation.watchPosition(p => {
      addVisit(p.coords.latitude, p.coords.longitude);
      if(!map._userPanned){ map.setView([p.coords.latitude, p.coords.longitude], Math.max(map.getZoom(),15)); }
    }, ()=> say('Could not get location. Allow location access.'), {enableHighAccuracy:true, maximumAge:15000});
  } else {
    if(watchId!=null) navigator.geolocation.clearWatch(watchId);
    watchId = null; say('Explore mode off.');
  }
};
map.on('dragstart', ()=>{ map._userPanned = true; });

/* ---------- add / edit place ---------- */
let addMode = false;
$('addFab').onclick = () => { addMode = true; say('Tap anywhere on the map to place the pin.', 6000); };
map.on('click', e => {
  if(!addMode) return;
  addMode = false; addLatLng = e.latlng; editId = null; curRating = 0;
  openSheet('Add place');
});

function fillLists(sel){
  $('fList').innerHTML = lists.map(l=>`<option${l===sel?' selected':''}>${l}</option>`).join('')
    + '<option value="__new">+ New list…</option>';
}
function drawStars(){
  $('fStars').innerHTML = [1,2,3,4,5].map(i=>
    `<button type="button" data-i="${i}" class="${i<=curRating?'on':''}"><svg viewBox="0 0 24 24"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9z"/></svg></button>`).join('');
  $('fStars').querySelectorAll('button').forEach(b => b.onclick = ()=>{ curRating = +b.dataset.i; drawStars(); });
}
function openSheet(title){
  $('addTitle').textContent = title;
  fillLists(editId!=null ? (places.find(p=>p.id===editId)||{}).list : 'Favourites');
  drawStars();
  $('addSheet').classList.add('on');
  if(editId==null){ $('fName').value=''; $('fNote').value=''; }
}
function openEdit(pl){
  editId = pl.id; curRating = pl.rating||0; addLatLng = null;
  openSheet('Edit place');
  $('fName').value = pl.name; $('fNote').value = pl.note||'';
  fillLists(pl.list); drawStars();
}
$('fList').addEventListener('change', () => {
  if($('fList').value==='__new'){
    const n = prompt('Name of the new list:');
    if(n && n.trim() && !lists.includes(n.trim())){ lists.push(n.trim()); save(); }
    fillLists(n && n.trim() ? n.trim() : 'Favourites');
  }
});
$('fCancel').onclick = () => $('addSheet').classList.remove('on');
$('fSave').onclick = () => {
  const name = $('fName').value.trim();
  if(!name){ say('Give the place a name.'); return; }
  const list = $('fList').value==='__new' ? 'Favourites' : $('fList').value;
  if(editId!=null){
    const pl = places.find(p=>p.id===editId);
    if(pl){ pl.name=name; pl.list=list; pl.rating=curRating; pl.note=$('fNote').value.trim(); }
  } else {
    if(!addLatLng){ say('Tap the map to place the pin first.'); return; }
    places.push({id:'p'+Date.now().toString(36), name, list, rating:curRating,
      note:$('fNote').value.trim(), lat:addLatLng.lat, lon:addLatLng.lng, t:Date.now()});
  }
  save(); renderMarkers();
  $('addSheet').classList.remove('on');
  say('Saved on this device.');
};

/* ---------- places view ---------- */
function renderPlaces(){
  const all = [{k:'all',l:'All'}].concat(lists.map(l=>({k:l,l})));
  $('lchips').innerHTML = all.map(x=>`<button class="lchip${x.k===listFilter?' on':''}" data-k="${x.k}">${x.l}</button>`).join('');
  $('lchips').querySelectorAll('.lchip').forEach(b => b.onclick = ()=>{ listFilter=b.dataset.k; renderPlaces(); renderMarkers(); });
  const rows = places.filter(p=>listFilter==='all'||p.list===listFilter).sort((a,b)=>b.t-a.t);
  $('plistBody').innerHTML = rows.length ? rows.map(p=>{
    const stars = p.rating ? '★'.repeat(p.rating)+'<span style="color:#d2d2d7">'+'★'.repeat(5-p.rating)+'</span>' : '';
    return `<div class="pcard"><div class="pmark">${p.name.trim()[0].toUpperCase()}</div><div class="pinfo">
      <div class="pname"></div><div class="pmeta">${p.list} · ${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}</div>
      ${stars?`<div class="pstars">${stars}</div>`:''}
      ${p.note?`<div class="pnote"></div>`:''}
      <div class="pacts">
        <button class="pact" data-a="fly" data-id="${p.id}">Show on map</button>
        <a class="pact" target="_blank" rel="noopener" href="https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=;${p.lat}%2C${p.lon}">Directions</a>
        <button class="pact" data-a="share" data-id="${p.id}">Share link</button>
        <button class="pact grey" data-a="del" data-id="${p.id}">Delete</button>
      </div></div></div>`;
  }).join('') : '<div class="empty">No places yet.<br>On the Map tab, tap + and then tap the map to save your first place.</div>';
  rows.forEach(p => {
    const el = document.querySelector(`.pcard [data-id="${p.id}"]`)?.closest('.pcard');
    if(el){ el.querySelector('.pname').textContent = p.name;
      const pn = el.querySelector('.pnote'); if(pn) pn.textContent = p.note; }
  });
  $('plistBody').querySelectorAll('.pact[data-a]').forEach(b => b.onclick = ()=>{
    const p = places.find(x=>x.id===b.dataset.id); if(!p) return;
    if(b.dataset.a==='fly'){ showView('map'); map.flyTo([p.lat,p.lon], 17); }
    if(b.dataset.a==='del'){ if(confirm('Delete "'+p.name+'"?')){ places = places.filter(x=>x.id!==p.id); save(); renderMarkers(); renderPlaces(); } }
    if(b.dataset.a==='share'){ openShare(p); }
  });
  // visit history
  const h = history.slice(-30).reverse();
  $('histBody').innerHTML = h.length ? h.map(x=>{
    const d = new Date(x.t);
    return `<div class="hrow"><span>${d.toLocaleDateString('en-IN',{day:'numeric',month:'short'})} ${d.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}</span><small>${x.lat.toFixed(3)}, ${x.lon.toFixed(3)}</small></div>`;
  }).join('') : '<div class="empty" style="padding:16px">Turn on Explore (target button) and move around — your visits appear here, on this device only.</div>';
}

/* ---------- share sheet ---------- */
let shareUrl = '';
function openShare(p){
  const payload = btoa(unescape(encodeURIComponent(JSON.stringify({n:p.name,la:p.lat,lo:p.lon,r:p.rating}))));
  shareUrl = location.origin + location.pathname + '#p=' + payload;
  $('shName').textContent = p.name;
  $('shCoords').textContent = p.lat.toFixed(6) + ', ' + p.lon.toFixed(6);
  $('shRating').textContent = p.rating ? ('★'.repeat(p.rating)) : 'No rating';
  $('shareSheet').classList.add('on');
}
$('shCancel').onclick = () => $('shareSheet').classList.remove('on');
$('shCopy').onclick = () => {
  (navigator.clipboard ? navigator.clipboard.writeText(shareUrl) : Promise.reject()).then(
    ()=>{ $('shareSheet').classList.remove('on'); say('Share link copied.'); },
  ).catch(()=>{ prompt('Copy this link:', shareUrl); });
};

/* ---------- views ---------- */
function showView(v){
  for(const id of ['placesView','globeView','aboutView']) $(id).classList.remove('on');
  document.getElementById('map').style.visibility = v==='map' ? 'visible' : 'hidden';
  document.querySelectorAll('.navbar button').forEach(b=>b.classList.toggle('on', b.dataset.v===v));
  $('addFab').style.display = v==='map' ? 'flex' : 'none';
  $('exploreFab').style.display = v==='map' ? 'flex' : 'none';
  if(v==='places'){ $('placesView').classList.add('on'); renderPlaces(); }
  if(v==='globe'){ $('globeView').classList.add('on'); startGlobe(); } else stopGlobe();
  if(v==='about'){ $('aboutView').classList.add('on'); }
  if(v==='map'){ setTimeout(()=>{ map.invalidateSize(); fog._draw(); }, 60); }
}
document.querySelectorAll('.navbar button').forEach(b => b.onclick = ()=>showView(b.dataset.v));

/* ---------- globe ---------- */
let globe = null;
function startGlobe(){
  if(globe){ globe.on = true; globe.tick(); return; }
  const wrap = $('globeWrap'), cv = $('globeCanvas');
  let renderer;
  try{ renderer = new THREE.WebGLRenderer({canvas: cv, antialias:true}); }
  catch(e){ say('Globe needs WebGL, which this browser blocked. Map and Places still work.'); return; }
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  cam.position.z = 2.6;
  scene.add(new THREE.AmbientLight(0xffffff, 1.1));
  const tex = new THREE.TextureLoader().load('earth.jpg', ()=>renderer.render(scene,cam));
  const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), new THREE.MeshLambertMaterial({map: tex}));
  scene.add(earth);
  const dots = new THREE.Group(); earth.add(dots);
  function drawDots(){
    while(dots.children.length) dots.remove(dots.children[0]);
    for(const p of places){
      const phi = (90-p.lat)*Math.PI/180, th = (p.lon+180)*Math.PI/180;
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 8), new THREE.MeshBasicMaterial({color:0x3b9dff}));
      m.position.set(-Math.sin(phi)*Math.cos(th), Math.cos(phi), Math.sin(phi)*Math.sin(th)).multiplyScalar(1.005);
      dots.add(m);
    }
  }
  drawDots();
  let dragging=false, px=0, py=0, vx=0.0022, rotY=0, rotX=0.35;
  const down = e=>{ dragging=true; px=e.touches?e.touches[0].clientX:e.clientX; py=e.touches?e.touches[0].clientY:e.clientY; };
  const move = e=>{ if(!dragging) return; const x=e.touches?e.touches[0].clientX:e.clientX, y=e.touches?e.touches[0].clientY:e.clientY;
    rotY += (x-px)*0.005; rotX = Math.max(-1.2, Math.min(1.2, rotX+(y-py)*0.005)); px=x; py=y; };
  const up = ()=>dragging=false;
  cv.addEventListener('mousedown',down); cv.addEventListener('mousemove',move); addEventListener('mouseup',up);
  cv.addEventListener('touchstart',down,{passive:true}); cv.addEventListener('touchmove',move,{passive:true}); cv.addEventListener('touchend',up);
  function size(){ const r=wrap.getBoundingClientRect(); renderer.setSize(r.width, r.height, false); cam.aspect=r.width/r.height; cam.updateProjectionMatrix(); }
  size(); addEventListener('resize', size);
  globe = { on:true, tick(){
    if(!globe.on) return;
    requestAnimationFrame(globe.tick);
    if(!dragging) rotY += vx;
    earth.rotation.y = rotY; earth.rotation.x = rotX;
    renderer.render(scene, cam);
  }};
  globe.tick();
}
function stopGlobe(){ if(globe) globe.on = false; }

/* ---------- shared place link ---------- */
if(location.hash.startsWith('#p=')){
  try{
    const d = JSON.parse(decodeURIComponent(escape(atob(location.hash.slice(3)))));
    if(d && typeof d.la==='number' && typeof d.lo==='number'){
      map.setView([d.la, d.lo], 16);
      const mk = L.marker([d.la, d.lo]).addTo(markerLayer);
      const nm = document.createElement('div');
      L.popup({closeButton:true}).setLatLng([d.la,d.lo])
        .setContent('') .openOn(map);
      const pop = map._popup;
      const box = document.createElement('div');
      box.style.cssText='min-width:180px';
      const t=document.createElement('div'); t.style.fontWeight='600'; t.textContent=d.n||'Shared place'; box.appendChild(t);
      if(d.r){ const s=document.createElement('div'); s.style.color='#ffb340'; s.textContent='★'.repeat(d.r); box.appendChild(s); }
      const b=document.createElement('button'); b.textContent='Save to my places'; b.className='btn primary'; b.style.cssText+=';margin-top:8px;padding:8px 12px;font-size:13.5px';
      b.onclick=()=>{ places.push({id:'p'+Date.now().toString(36), name:d.n||'Shared place', list:'Favourites', rating:d.r||0, note:'', lat:d.la, lon:d.lo, t:Date.now()});
        save(); renderMarkers(); map.closePopup(); say('Saved to your places.'); };
      box.appendChild(b);
      pop.setContent(box);
    }
  }catch(e){}
}

renderMarkers();
renderPlaces();
if('serviceWorker' in navigator){ navigator.serviceWorker.register('sw.js').catch(()=>{}); }
