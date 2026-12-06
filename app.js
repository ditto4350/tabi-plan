/* 旅先プラン作成ツール v1 - ステップ1
 * 地図表示 / スポット追加(長押し・検索)/ 番号付きピン / 矢印 / localStorage保存
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'tabiplan.v1';
  const NOMINATIM = 'https://nominatim.openstreetmap.org';
  const NOMINATIM_INTERVAL_MS = 1100; // 利用規約:1秒1回まで(余裕をもたせる)
  const DEFAULT_VIEW = { center: [36.0, 138.0], zoom: 5 };

  // ---------- ユーティリティ ----------
  const $ = (id) => document.getElementById(id);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const pad2 = (n) => String(n).padStart(2, '0');
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let toastTimer = 0;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ---------- データ ----------
  function newTrip() {
    const t = todayStr();
    return {
      id: uid(),
      name: '新しい旅行',
      startDate: t,
      endDate: t,
      currency: 'JPY',
      rateToJPY: 1,
      days: [{ date: t, spots: [] }],
    };
  }

  function newSpot(name, lat, lng, memo) {
    return {
      id: uid(),
      name,
      lat,
      lng,
      type: 'main',          // ステップ2で「寄り道」を追加
      parentSpotId: null,
      plannedArrival: null,
      plannedStayMin: 60,
      actualArrival: null,
      memo: memo || '',
    };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s && Array.isArray(s.trips) && s.trips.length) return s;
      }
    } catch (e) {
      console.warn('読み込み失敗', e);
    }
    const t = newTrip();
    return { version: 1, currentTripId: t.id, trips: [t] };
  }

  const state = load();

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.error(e);
      toast('保存できませんでした(ブラウザの設定を確認してください)');
    }
  }

  const trip = () => state.trips.find((t) => t.id === state.currentTripId) || state.trips[0];
  const day = () => trip().days[0]; // ステップ2で日付タブに対応
  const mainSpots = () => day().spots.filter((s) => s.type === 'main');
  const findSpot = (id) => day().spots.find((s) => s.id === id);

  // ---------- 地図 ----------
  const map = L.map('map', { zoomControl: true, tapHold: true });
  map.zoomControl.setPosition('topright');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const routeLayer = L.layerGroup().addTo(map);
  const markerLayer = L.layerGroup().addTo(map);
  let tempMarker = null;
  let hereMarker = null;

  function pinIcon(label, extraClass) {
    return L.divIcon({
      className: 'pin-wrap',
      html: `<div class="pin ${extraClass || ''}"><span>${label}</span></div>`,
      iconSize: [36, 44],
      iconAnchor: [18, 42],
      tooltipAnchor: [0, -36],
    });
  }

  function arrowIcon(deg) {
    return L.divIcon({
      className: 'arrow-wrap',
      html: `<div class="arrow" style="transform:rotate(${deg.toFixed(1)}deg)"></div>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });
  }

  // 区間の中点と向き(画面上の角度。メルカトル図法なのでズームに依存しない)
  function midAndAngle(a, b) {
    const p1 = map.project([a.lat, a.lng], 0);
    const p2 = map.project([b.lat, b.lng], 0);
    const deg = (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI;
    const mid = map.unproject(p1.add(p2).divideBy(2), 0);
    return { mid, deg };
  }

  function renderMap() {
    routeLayer.clearLayers();
    markerLayer.clearLayers();
    const spots = mainSpots();

    if (spots.length >= 2) {
      L.polyline(spots.map((s) => [s.lat, s.lng]), {
        color: getComputedStyle(document.documentElement).getPropertyValue('--route').trim() || '#e4572e',
        weight: 4,
        opacity: 0.85,
        interactive: false,
      }).addTo(routeLayer);
      for (let i = 0; i < spots.length - 1; i++) {
        const { mid, deg } = midAndAngle(spots[i], spots[i + 1]);
        L.marker(mid, { icon: arrowIcon(deg), interactive: false, keyboard: false }).addTo(routeLayer);
      }
    }

    spots.forEach((s, i) => {
      const m = L.marker([s.lat, s.lng], {
        icon: pinIcon(i + 1),
        draggable: true,
        title: s.name,
        riseOnHover: true,
      });
      // 名前はHTMLとして解釈させないようテキストノードで渡す
      m.bindTooltip(document.createTextNode(`${i + 1}. ${s.name}`), { direction: 'top' });
      m.on('click', () => openDialog({ mode: 'edit', spot: s }));
      m.on('dragend', () => {
        const ll = m.getLatLng();
        s.lat = round6(ll.lat);
        s.lng = round6(ll.lng);
        save();
        renderMap();
        toast('位置を移動しました');
      });
      m.addTo(markerLayer);
    });
  }

  const round6 = (x) => Math.round(x * 1e6) / 1e6;

  function fitToSpots() {
    const spots = mainSpots();
    if (!spots.length) {
      map.setView(DEFAULT_VIEW.center, DEFAULT_VIEW.zoom);
    } else if (spots.length === 1) {
      map.setView([spots[0].lat, spots[0].lng], 14);
    } else {
      map.fitBounds(L.latLngBounds(spots.map((s) => [s.lat, s.lng])), { padding: [40, 40], maxZoom: 16 });
    }
  }

  // ---------- 一覧(ボトムシート) ----------
  function renderList() {
    const spots = mainSpots();
    const list = $('spotList');
    list.textContent = '';
    spots.forEach((s, i) => {
      const li = document.createElement('li');

      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = String(i + 1);

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'main-btn';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = s.name;
      main.appendChild(name);
      if (s.memo) {
        const memo = document.createElement('span');
        memo.className = 'memo';
        memo.textContent = s.memo;
        main.appendChild(memo);
      }
      main.addEventListener('click', () => {
        setSheet(false);
        map.setView([s.lat, s.lng], Math.max(map.getZoom(), 15));
      });

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'edit-btn';
      edit.textContent = '編集';
      edit.addEventListener('click', () => openDialog({ mode: 'edit', spot: s }));

      li.append(num, main, edit);
      list.appendChild(li);
    });
    $('emptyMsg').hidden = spots.length > 0;
    $('sheetSummary').textContent = `スポット ${spots.length}件`;
  }

  function renderHeader() {
    const t = trip();
    $('tripName').textContent = t.name;
    document.title = `${t.name} - 旅先プラン`;
    $('dayLabel').textContent = `Day1 · ${day().date.slice(5).replace('-', '/')}`;
  }

  function render() {
    renderHeader();
    renderMap();
    renderList();
  }

  // シートの開閉(タップ or 上下スワイプ)
  const sheet = $('sheet');
  const handle = $('sheetHandle');
  function setSheet(open) {
    sheet.classList.toggle('open', open);
    handle.setAttribute('aria-expanded', String(open));
  }
  let touchY = null;
  let swiped = false;
  handle.addEventListener('touchstart', (e) => { touchY = e.touches[0].clientY; swiped = false; }, { passive: true });
  handle.addEventListener('touchend', (e) => {
    if (touchY == null) return;
    const dy = e.changedTouches[0].clientY - touchY;
    touchY = null;
    if (Math.abs(dy) > 30) {
      swiped = true;
      setSheet(dy < 0);
    }
  });
  handle.addEventListener('click', () => {
    if (swiped) { swiped = false; return; }
    setSheet(!sheet.classList.contains('open'));
  });

  // ---------- Nominatim(1秒1回まで・直列実行) ----------
  let lastRequestAt = 0;
  let queue = Promise.resolve();
  function nominatim(path, params) {
    const run = async () => {
      const wait = lastRequestAt + NOMINATIM_INTERVAL_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      const url = new URL(NOMINATIM + path);
      Object.entries({ ...params, format: 'jsonv2', 'accept-language': 'ja' })
        .forEach(([k, v]) => url.searchParams.set(k, v));
      const res = await fetch(url.toString());
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }

  // ---------- 検索 ----------
  const results = $('searchResults');
  let searching = false;

  function showResultsMessage(msg) {
    results.textContent = '';
    const p = document.createElement('div');
    p.className = 'r-msg';
    p.textContent = msg;
    results.appendChild(p);
    results.hidden = false;
  }

  $('searchForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('searchInput').value.trim();
    if (!q || searching) return;
    $('searchInput').blur(); // スマホのキーボードを閉じる
    searching = true;
    $('searchBtn').disabled = true;
    showResultsMessage('検索中…');
    try {
      const b = map.getBounds();
      const data = await nominatim('/search', {
        q,
        limit: 8,
        viewbox: [b.getWest(), b.getNorth(), b.getEast(), b.getSouth()].map((x) => x.toFixed(4)).join(','),
      });
      renderResults(data);
    } catch (err) {
      console.error(err);
      showResultsMessage('検索できませんでした。通信状態を確認して、少し待ってから再度お試しください。');
    } finally {
      searching = false;
      $('searchBtn').disabled = false;
    }
  });

  function renderResults(data) {
    if (!Array.isArray(data) || !data.length) {
      showResultsMessage('見つかりませんでした。別の言葉で試してください。');
      return;
    }
    results.textContent = '';
    data.forEach((r) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const n = document.createElement('span');
      n.className = 'r-name';
      n.textContent = r.name || String(r.display_name || '').split(',')[0];
      const a = document.createElement('span');
      a.className = 'r-addr';
      a.textContent = r.display_name || '';
      btn.append(n, a);
      btn.addEventListener('click', () => {
        const lat = parseFloat(r.lat);
        const lng = parseFloat(r.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        closeResults();
        map.setView([lat, lng], Math.max(map.getZoom(), 15));
        openDialog({ mode: 'add', lat, lng, name: n.textContent });
      });
      results.appendChild(btn);
    });
    results.hidden = false;
  }

  function closeResults() {
    results.hidden = true;
    results.textContent = '';
  }
  map.on('click', closeResults);
  $('searchInput').addEventListener('input', (e) => { if (!e.target.value) closeResults(); });

  // ---------- 長押しで追加 ----------
  // Leafletはスマホの長押しを contextmenu イベントとして通知する(PCでは右クリック)
  map.on('contextmenu', (e) => {
    closeResults();
    const lat = round6(e.latlng.lat);
    const lng = round6(e.latlng.lng);
    if (navigator.vibrate) navigator.vibrate(20);
    openDialog({ mode: 'add', lat, lng, name: '', reverse: true });
  });

  // ---------- 追加・編集ダイアログ ----------
  const dlg = $('dialog');
  let dlgCtx = null;
  let nameTouched = false;

  function openDialog(ctx) {
    dlgCtx = ctx;
    nameTouched = false;
    const isEdit = ctx.mode === 'edit';
    const lat = isEdit ? ctx.spot.lat : ctx.lat;
    const lng = isEdit ? ctx.spot.lng : ctx.lng;
    $('dlgTitle').textContent = isEdit ? 'スポットを編集' : 'スポットを追加';
    $('dlgOk').textContent = isEdit ? '保存' : '追加';
    $('dlgDelete').hidden = !isEdit;
    $('spotName').value = isEdit ? ctx.spot.name : (ctx.name || '');
    $('spotMemo').value = isEdit ? ctx.spot.memo : '';
    $('spotCoords').textContent = `緯度 ${lat.toFixed(5)} / 経度 ${lng.toFixed(5)}`;

    if (!isEdit) {
      tempMarker = L.marker([lat, lng], { icon: pinIcon('+', 'temp'), interactive: false }).addTo(map);
    }
    dlg.hidden = false;
    if (isEdit || ctx.name) $('spotName').select();

    if (ctx.reverse) {
      $('spotName').placeholder = '地名を取得中…';
      nominatim('/reverse', { lat, lon: lng, zoom: 18 })
        .then((r) => {
          if (dlgCtx !== ctx || nameTouched || $('spotName').value) return;
          const nm = (r && (r.name || String(r.display_name || '').split(',')[0])) || '';
          $('spotName').value = nm;
        })
        .catch(() => {})
        .finally(() => { $('spotName').placeholder = 'スポット名'; });
    }
  }

  function closeDialog() {
    dlg.hidden = true;
    dlgCtx = null;
    if (tempMarker) { tempMarker.remove(); tempMarker = null; }
  }

  $('spotName').addEventListener('input', () => { nameTouched = true; });

  $('spotForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!dlgCtx) return;
    const name = $('spotName').value.trim();
    const memo = $('spotMemo').value.trim();
    if (!name) { $('spotName').focus(); return; }
    if (dlgCtx.mode === 'edit') {
      dlgCtx.spot.name = name;
      dlgCtx.spot.memo = memo;
      toast('保存しました');
    } else {
      day().spots.push(newSpot(name, dlgCtx.lat, dlgCtx.lng, memo));
      toast(`「${name}」を追加しました`);
    }
    save();
    closeDialog();
    render();
  });

  $('dlgCancel').addEventListener('click', closeDialog);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDialog(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dlg.hidden) closeDialog(); });

  $('dlgDelete').addEventListener('click', () => {
    if (!dlgCtx || dlgCtx.mode !== 'edit') return;
    const s = dlgCtx.spot;
    if (!confirm(`「${s.name}」を削除しますか?`)) return;
    const spots = day().spots;
    spots.splice(spots.indexOf(s), 1);
    save();
    closeDialog();
    render();
    toast('削除しました');
  });

  // ---------- 旅行名の変更 ----------
  $('tripName').addEventListener('click', () => {
    const t = trip();
    const v = prompt('旅行名', t.name);
    if (v == null) return;
    const name = v.trim();
    if (!name) return;
    t.name = name.slice(0, 60);
    save();
    renderHeader();
  });

  // ---------- 現在地 ----------
  $('locateBtn').addEventListener('click', () => {
    if (!navigator.geolocation) { toast('このブラウザは現在地に対応していません'); return; }
    toast('現在地を取得中…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const ll = [pos.coords.latitude, pos.coords.longitude];
        if (hereMarker) hereMarker.remove();
        hereMarker = L.marker(ll, {
          icon: L.divIcon({ className: '', html: '<div class="here-dot"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }),
          interactive: false,
        }).addTo(map);
        map.setView(ll, Math.max(map.getZoom(), 15));
      },
      (err) => {
        toast(err.code === 1 ? '位置情報の利用が許可されていません' : '現在地を取得できませんでした');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  });

  // 他のタブで変更された場合に同期
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) location.reload();
  });

  // ---------- 起動 ----------
  render();
  fitToSpots();
})();
