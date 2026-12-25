/* ============================================================
   Sunshine — main app logic
   ============================================================ */

const App = (() => {
  const STATUSES = ['new', 'reseed', 'germinated', 'failed'];
  const STATUS_LABEL = { new: 'New', reseed: 'Reseed', germinated: 'Germ.', failed: 'Failed' };
  const UNITS = ['g', 'kg', 'oz', 'lb', 'count'];
  const HARDEN_OFF_DAYS = 10; // buffer after germination before "ready to sow outside"
  const SOW_BUFFER_DAYS = 10; // buffer beyond pure days-to-maturity before frost

  let settings = {};
  let allGrows = [];
  let allHarvests = [];
  let currentChartYear = null;
  let detailGrowId = null;

  // ---------- helpers ----------
  function todayISO() { return new Date().toISOString().slice(0, 10); }
  function parseISO(s) { return new Date(s + 'T00:00:00'); }
  function daysBetween(a, b) { return Math.round((b - a) / 86400000); }
  function monthDay(iso) { return iso.slice(5); } // "MM-DD"
  // Frost dates are annually-recurring (month/day only) — the stored year is
  // a leftover from when the field was set, so always project onto the
  // nearest real occurrence relative to "today" rather than trusting it.
  function nextOccurrence(iso, from) {
    let year = from.getFullYear();
    let d = parseISO(`${year}-${monthDay(iso)}`);
    if (d < from) d = parseISO(`${year + 1}-${monthDay(iso)}`);
    return d;
  }
  function mostRecentOccurrence(iso, from) {
    let year = from.getFullYear();
    let d = parseISO(`${year}-${monthDay(iso)}`);
    if (d > from) d = parseISO(`${year - 1}-${monthDay(iso)}`);
    return d;
  }
  function fmtDate(iso, withYear) {
    if (!iso) return '';
    const d = parseISO(iso);
    const opts = withYear ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' };
    return d.toLocaleDateString('en-US', opts);
  }
  function fmtQty(qty, unit) {
    if (unit === 'count') return `${qty}`;
    if (unit === 'kg' || unit === 'lb') return `${qty}${unit}`;
    return `${qty}${unit}`;
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function loadSettings() {
    settings = {
      lastFrost: await Meta.get('lastFrost', '2026-04-28'),
      firstFrost: await Meta.get('firstFrost', '2026-10-10'),
      zone: await Meta.get('zone', '5b'),
    };
  }

  async function saveSetting(key, value) {
    settings[key] = value;
    await Meta.set(key, value);
  }

  async function refreshData() {
    allGrows = (await Store.all('grows')).filter(g => !g.deleted);
    allHarvests = (await Store.all('harvests')).filter(h => !h.deleted);
  }

  function onDataChanged() {
    refreshData().then(renderCurrentScreen);
  }

  // ---------- year rollover ----------
  async function checkYearRollover() {
    const nowYear = new Date().getFullYear();
    const lastSeenYear = await Meta.get('lastSeenYear', nowYear);
    if (nowYear > lastSeenYear) {
      // Any grow still sitting in New/Reseed from before this year gets auto-marked Failed.
      const stale = allGrows.filter(g => (g.status === 'new' || g.status === 'reseed') && new Date(g.sownDate).getFullYear() < nowYear);
      for (const g of stale) {
        g.status = 'failed';
        g.updatedAt = nowISO();
        await Store.put('grows', g);
      }
      await Meta.set('lastSeenYear', nowYear);
      if (stale.length) await refreshData();
    }
  }

  // ---------- screen nav ----------
  let currentScreen = 'status';
  function go(screen) {
    currentScreen = screen;
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById('screen-' + screen).classList.add('active');
    document.querySelectorAll('nav.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.s === screen));
    renderCurrentScreen();
  }
  function renderCurrentScreen() {
    if (currentScreen === 'status') renderStatus();
    else if (currentScreen === 'grow') renderGrow();
    else if (currentScreen === 'harvest') renderHarvest();
    else if (currentScreen === 'catalog') renderCatalog();
    else if (currentScreen === 'settings') renderSettings();
  }

  // ---------- STATUS screen ----------
  function renderStatus() {
    const el = document.getElementById('screen-status');
    const today = parseISO(todayISO());
    // Frost dates recur every year — project onto whichever real date is closest/upcoming.
    const firstFrost = nextOccurrence(settings.firstFrost, today);
    const daysToFrost = daysBetween(today, firstFrost);

    const germinated = allGrows.filter(g => g.status === 'germinated');
    const needsAttention = allGrows.filter(g => g.status === 'failed');
    const activeCount = allGrows.filter(g => g.status === 'new' || g.status === 'reseed').length;

    // Ready to sow outside: germinated, >= HARDEN_OFF_DAYS since status change, past last frost
    const lastFrost = mostRecentOccurrence(settings.lastFrost, today);
    const readyToSow = germinated.filter(g => {
      const changedAt = g.statusChangedAt ? new Date(g.statusChangedAt) : parseISO(g.sownDate);
      const daysSinceGerm = daysBetween(changedAt, today);
      return daysSinceGerm >= HARDEN_OFF_DAYS && today >= lastFrost;
    });

    // Harvesting soon: germinated, has catalog maturity data, within next 10 days of maturity
    const harvestingSoon = germinated.map(g => {
      const p = Catalog.find(g.plant);
      const md = Catalog.maturityDays(p);
      if (md == null) return null;
      const sown = parseISO(g.sownDate);
      const maturityDate = new Date(sown.getTime() + md * 86400000);
      const daysOut = daysBetween(today, maturityDate);
      if (daysOut < -14 || daysOut > 10) return null;
      return { g, p, md, daysOut };
    }).filter(Boolean).sort((a, b) => a.daysOut - b.daysOut).slice(0, 6);

    // What to sow today: catalog plants with maturity data where daysToFrost - buffer >= maturityDays,
    // and not already actively tracked (new/reseed/germinated) this season.
    const trackedNames = new Set(allGrows.filter(g => g.status !== 'failed').map(g => g.plant.toLowerCase()));
    const sowCandidates = Catalog.all().filter(p => {
      if (trackedNames.has(p.name.toLowerCase())) return false;
      const md = Catalog.maturityDays(p);
      if (md == null || p.season === 'perennial') return false;
      return (daysToFrost - SOW_BUFFER_DAYS) >= md;
    }).sort((a, b) => Catalog.maturityDays(a) - Catalog.maturityDays(b)).slice(0, 5);

    el.innerHTML = `
      <div class="frost-card">
        <div class="ic">❄️</div>
        <div>
          <div class="big">${daysToFrost} <span>days to first frost</span></div>
          <div class="lab">Season clock for succession planting</div>
          <div class="date">Estimated ${firstFrost.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · Zone ${escapeHtml(settings.zone)}</div>
        </div>
      </div>

      ${sowCandidates.length ? `
      <div class="banner succession">
        <div class="tag">What to sow today</div>
        <h3>${sowCandidates.length} crop${sowCandidates.length === 1 ? '' : 's'} fit your window right now</h3>
        <p>Today is ${fmtDate(todayISO())} · ${daysToFrost} days left before first frost (${fmtDate(firstFrost.toISOString().slice(0,10))}). These still have enough time to mature outside if sown this week:</p>
        <div class="pill-row">
          ${sowCandidates.map(p => `<span class="mini-pill">${escapeHtml(p.name)} (${Catalog.maturityDays(p)}d)</span>`).join('')}
        </div>
      </div>` : ''}

      <div class="stat-row">
        <div class="stat-box"><div class="num">${activeCount}</div><div class="lbl">Active trays</div></div>
        <div class="stat-box"><div class="num">${readyToSow.length}</div><div class="lbl">Ready to sow</div></div>
        <div class="stat-box"><div class="num">${needsAttention.length}</div><div class="lbl">Needs attention</div></div>
      </div>

      <h2 class="section-title">Ready to sow outside</h2>
      ${readyToSow.length ? readyToSow.map(g => {
        const changedAt = g.statusChangedAt ? new Date(g.statusChangedAt) : parseISO(g.sownDate);
        const daysSince = daysBetween(changedAt, today);
        return `
        <div class="card clickable" onclick="App.openDetail('${g.id}')">
          <div class="status-item">
            <div class="emoji">☀️</div>
            <div class="body">
              <div class="title">${escapeHtml(g.plant)} — ${escapeHtml(g.containerId || '—')}</div>
              <div class="meta">Germinated ${daysSince} days ago · past last frost (${fmtDate(lastFrost.toISOString().slice(0,10))}) · <span class="badge ready">Ready</span></div>
            </div>
            <div class="chev">›</div>
          </div>
        </div>`;
      }).join('') : `<div class="empty-note-strip">Nothing ready yet</div>`}

      <h2 class="section-title">Harvesting soon</h2>
      ${harvestingSoon.length ? harvestingSoon.map(({ g, md, daysOut }) => `
        <div class="card clickable" onclick="App.openDetail('${g.id}')">
          <div class="status-item">
            <div class="emoji">🧺</div>
            <div class="body">
              <div class="title">${escapeHtml(g.plant)} — ${escapeHtml(g.containerId || '—')}</div>
              <div class="meta">${daysOut <= 0 ? `Matured ${Math.abs(daysOut)}d ago` : `Est. maturity in ${daysOut} days`} (sown ${fmtDate(g.sownDate)}, ${md}d crop per Catalog)</div>
            </div>
            <div class="chev">›</div>
          </div>
        </div>`).join('') : `<div class="empty-note-strip">Nothing with a known maturity window coming up</div>`}

      <h2 class="section-title">Needs attention</h2>
      ${needsAttention.length ? needsAttention.map(g => `
        <div class="card clickable" onclick="App.openDetail('${g.id}')">
          <div class="status-item">
            <div class="emoji">⚠️</div>
            <div class="body">
              <div class="title">${escapeHtml(g.plant)} — ${escapeHtml(g.containerId || '—')}</div>
              <div class="meta">Marked Failed — reseed or retire?</div>
            </div>
            <div class="chev">›</div>
          </div>
        </div>`).join('') : `<div class="empty-note-strip">Nothing needs attention 🎉</div>`}
    `;
  }

  // ---------- GROW screen ----------
  let growFilter = 'all';
  function setGrowFilter(status) {
    growFilter = status;
    renderGrow();
  }

  function renderGrow() {
    const el = document.getElementById('screen-grow');
    const counts = { all: allGrows.length };
    STATUSES.forEach(s => counts[s] = allGrows.filter(g => g.status === s).length);

    let rows = allGrows;
    if (growFilter !== 'all') rows = rows.filter(g => g.status === growFilter);

    const newReseed = rows.filter(g => g.status === 'new' || g.status === 'reseed').sort((a, b) => b.sownDate.localeCompare(a.sownDate));
    const failed = rows.filter(g => g.status === 'failed').sort((a, b) => b.sownDate.localeCompare(a.sownDate));
    const germinated = rows.filter(g => g.status === 'germinated').sort((a, b) => b.sownDate.localeCompare(a.sownDate));

    function rowHtml(g) {
      return `
        <tr>
          <td class="tplant" onclick="App.openDetail('${g.id}')">${escapeHtml(g.plant)}</td>
          <td class="cid">${escapeHtml(g.containerId || '—')}</td>
          <td class="tdate">${fmtDate(g.sownDate)}</td>
          <td class="statcell">
            <select class="status-select ${g.status}" onchange="App.changeStatus('${g.id}', this.value)">
              ${STATUSES.map(s => `<option value="${s}" ${s === g.status ? 'selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}
            </select>
          </td>
        </tr>`;
    }

    const bodyHtml = [
      newReseed.map(rowHtml).join(''),
      failed.length ? `<tr class="table-divider"><td colspan="4">Needs attention</td></tr>` + failed.map(rowHtml).join('') : '',
      germinated.length ? `<tr class="table-divider"><td colspan="4">Done</td></tr>` + germinated.map(rowHtml).join('') : '',
    ].join('');

    el.innerHTML = `
      <div class="filter-chips">
        <div class="chip ${growFilter === 'all' ? 'active' : ''}" onclick="App.setGrowFilter('all')">All (${counts.all})</div>
        <div class="chip ${growFilter === 'new' ? 'active' : ''}" onclick="App.setGrowFilter('new')">New (${counts.new})</div>
        <div class="chip ${growFilter === 'reseed' ? 'active' : ''}" onclick="App.setGrowFilter('reseed')">Reseed (${counts.reseed})</div>
        <div class="chip ${growFilter === 'germinated' ? 'active' : ''}" onclick="App.setGrowFilter('germinated')">Germinated (${counts.germinated})</div>
        <div class="chip ${growFilter === 'failed' ? 'active' : ''}" onclick="App.setGrowFilter('failed')">Failed (${counts.failed})</div>
      </div>

      <div class="table-wrap">
      <table class="dtable" id="growTable">
        <thead><tr><th>Plant</th><th>ID</th><th>Sown</th><th class="tstatus">Status</th></tr></thead>
        <tbody>${bodyHtml || ''}</tbody>
      </table>
      </div>
      ${rows.length === 0 ? `<div class="empty-state">No plantings yet — tap + to add one.</div>` : ''}

      <button class="fab" onclick="App.openAddSheet()">+</button>
    `;
  }

  async function changeStatus(id, status) {
    const g = allGrows.find(g => g.id === id);
    if (!g) return;
    g.status = status;
    g.statusChangedAt = nowISO();
    g.updatedAt = nowISO();
    await Store.put('grows', g);
    Sync.queue();
    renderGrow();
  }

  // ---------- HARVEST screen ----------
  function harvestYears() {
    const years = new Set(allHarvests.map(h => h.date.slice(0, 4)));
    years.add(String(new Date().getFullYear()));
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }

  function currentYear() { return String(new Date().getFullYear()); }

  function renderHarvest() {
    const el = document.getElementById('screen-harvest');
    const years = harvestYears();
    if (!currentChartYear || !years.includes(currentChartYear)) currentChartYear = currentYear();

    const today = new Date();
    const weekAgo = new Date(today.getTime() - 7 * 86400000);
    const thisWeek = allHarvests.filter(h => parseISO(h.date) >= weekAgo);
    const thisSeasonYear = currentYear();
    const thisSeason = allHarvests.filter(h => h.date.slice(0, 4) === thisSeasonYear);
    const weekTotal = sumGrams(thisWeek);
    const seasonTotal = sumGrams(thisSeason);

    const recent = allHarvests.filter(h => h.date.slice(0, 4) === thisSeasonYear)
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);

    el.innerHTML = `
      <div class="stat-row">
        <div class="stat-box"><div class="num">${fmtGrams(weekTotal)}</div><div class="lbl">This week</div></div>
        <div class="stat-box"><div class="num">${fmtGrams(seasonTotal)}</div><div class="lbl">This season</div></div>
        <div class="stat-box"><div class="num">${thisSeason.length}</div><div class="lbl">Harvest events</div></div>
      </div>

      <button class="btn-primary" onclick="App.openHarvestSheet()">+ Log a harvest</button>

      <h2 class="section-title">Recent (${thisSeasonYear})</h2>
      ${recent.length ? `
      <div class="table-wrap">
      <table class="dtable">
        <thead><tr><th>Plant</th><th>Date</th><th class="tnum">Qty</th></tr></thead>
        <tbody>
          ${recent.map(h => `<tr><td class="tplant">${escapeHtml(h.plant)}</td><td class="tdate">${fmtDate(h.date)}</td><td class="tnum">${fmtQty(h.qty, h.unit)}</td></tr>`).join('')}
        </tbody>
      </table>
      </div>` : `<div class="empty-note-strip">No harvests logged yet this year</div>`}

      <hr class="section-divider">

      <div class="filter-chips" id="chartYearChips">
        ${years.map(y => `<div class="chip ${y === currentChartYear ? 'active' : ''}" onclick="App.pickChartYear('${y}')">${y}</div>`).join('')}
      </div>

      <h2 class="section-title">Production by crop</h2>
      ${renderChartCard(currentChartYear)}

      <button class="btn-secondary" onclick="App.openFullHarvestList()">View full history →</button>
    `;
  }

  function sumGrams(list) {
    return list.reduce((sum, h) => sum + toGrams(h.qty, h.unit), 0);
  }
  function toGrams(qty, unit) {
    if (unit === 'kg') return qty * 1000;
    if (unit === 'oz') return qty * 28.3495;
    if (unit === 'lb') return qty * 453.592;
    if (unit === 'count') return 0;
    return qty;
  }
  function fmtGrams(g) {
    if (g >= 1000) return (g / 1000).toFixed(1).replace(/\.0$/, '') + 'kg';
    return Math.round(g) + 'g';
  }

  function cropTotalsForYear(year) {
    const rows = allHarvests.filter(h => h.date.slice(0, 4) === year);
    const byPlant = new Map();
    rows.forEach(h => {
      const g = toGrams(h.qty, h.unit);
      byPlant.set(h.plant, (byPlant.get(h.plant) || 0) + g);
    });
    return Array.from(byPlant.entries()).map(([plant, grams]) => ({ plant, grams })).sort((a, b) => b.grams - a.grams);
  }

  function renderChartCard(year) {
    const totals = cropTotalsForYear(year);
    const total = totals.reduce((s, t) => s + t.grams, 0);
    if (!totals.length) {
      return `<div class="chart-card"><div class="chead"><div class="ctitle">${year}</div><div class="ctotal">No data</div></div><div class="empty-note-strip">No harvests logged for ${year}</div></div>`;
    }
    const max = totals[0].grams || 1;
    const top = totals.slice(0, 8);
    return `
      <div class="chart-card">
        <div class="chead"><div class="ctitle">${year}</div><div class="ctotal">${fmtGrams(total)} total</div></div>
        <div id="chartBars">
          ${top.map((t, i) => `
            <div class="hbar-row" ${i === top.length - 1 ? 'style="margin-bottom:0;"' : ''}>
              <div class="hbtop"><span class="hbname">${escapeHtml(t.plant)}</span><span class="hbval">${fmtGrams(t.grams)}</span></div>
              <div class="hbar-track"><div class="hbar-fill" style="width:${Math.round(t.grams / max * 100)}%"></div></div>
            </div>`).join('')}
        </div>
      </div>`;
  }

  function pickChartYear(year) {
    currentChartYear = year;
    renderHarvest();
  }

  // ---------- Full harvest history overlay ----------
  let historyYear = 'all', historyQuery = '';
  function openFullHarvestList() {
    historyYear = currentChartYear || 'all';
    historyQuery = '';
    renderHarvestHistoryTable();
    document.getElementById('historySearchInput').value = '';
    openOverlay('harvestHistoryOverlay');
  }
  function renderHarvestHistoryTable() {
    const years = harvestYears();
    const wrap = document.getElementById('yearChips');
    wrap.innerHTML = `<div class="chip ${historyYear === 'all' ? 'active' : ''}" onclick="App.pickHistoryYear('all')">All years</div>` +
      years.map(y => `<div class="chip ${y === historyYear ? 'active' : ''}" onclick="App.pickHistoryYear('${y}')">${y}</div>`).join('');

    let rows = allHarvests.slice().sort((a, b) => b.date.localeCompare(a.date));
    if (historyYear !== 'all') rows = rows.filter(h => h.date.slice(0, 4) === historyYear);
    if (historyQuery) rows = rows.filter(h => h.plant.toLowerCase().includes(historyQuery));

    const tbody = document.querySelector('#harvestHistoryTable tbody');
    tbody.innerHTML = rows.length ? rows.map(h => `
      <tr><td class="tplant">${escapeHtml(h.plant)}</td><td class="tdate">${fmtDate(h.date, true)}</td><td class="tnum">${fmtQty(h.qty, h.unit)}</td></tr>
    `).join('') : '';
    document.getElementById('historyEmptyNote').style.display = rows.length ? 'none' : 'block';
    document.getElementById('historyCountNote').textContent = `${rows.length} record${rows.length === 1 ? '' : 's'}`;
  }
  function pickHistoryYear(year) {
    historyYear = year;
    renderHarvestHistoryTable();
  }
  function filterHarvestHistory(q) {
    historyQuery = q.toLowerCase();
    renderHarvestHistoryTable();
  }

  // ---------- CATALOG screen ----------
  let catalogQuery = '';
  function filterCatalog(q) {
    catalogQuery = q.toLowerCase();
    renderCatalogList();
  }
  function renderCatalogList() {
    const list = document.getElementById('catalogList');
    let plants = Catalog.all();
    if (catalogQuery) plants = plants.filter(p => p.name.toLowerCase().includes(catalogQuery));
    plants = plants.slice().sort((a, b) => a.name.localeCompare(b.name));
    const MAX_RENDER = 150;
    const shown = plants.slice(0, MAX_RENDER);
    list.innerHTML = shown.map(p => `
      <div class="cat-row" onclick="App.openCatalogDetail('${escapeHtml(p.name).replace(/'/g, "\\'")}')">
        <div><div class="cn">${escapeHtml(p.name)}</div><div class="cm">${escapeHtml(Catalog.maturityLabel(p))}${Catalog.sowMethodLabel(p) ? ' · ' + escapeHtml(Catalog.sowMethodLabel(p)) : ''}</div></div>
        <div class="chev">›</div>
      </div>`).join('');
    const note = document.getElementById('catalogCountNote');
    note.textContent = plants.length > MAX_RENDER
      ? `Showing ${MAX_RENDER} of ${plants.length} matches — keep typing to narrow it down`
      : `${plants.length} of ${Catalog.all().length} plants`;
  }
  function renderCatalog() {
    document.getElementById('catalogSearchInput').value = catalogQuery;
    renderCatalogList();
  }

  function openCatalogDetail(name) {
    const p = Catalog.find(name);
    document.getElementById('catTitle').textContent = name;
    const bits = [Catalog.maturityLabel(p)];
    if (p && Catalog.sowMethodLabel(p)) bits.push(Catalog.sowMethodLabel(p));
    document.getElementById('catMeta').textContent = bits.join(' · ');
    const sowWindow = p ? Catalog.sowWindowLabel(p) : '';
    document.getElementById('catSowWindow').innerHTML = sowWindow
      ? `<b>Sow timing:</b> ${escapeHtml(sowWindow)}`
      : `<i style="color:var(--gray)">No sow-timing data yet for this plant</i>`;

    const comp = Catalog.companionsFor(name);
    const tagrow = document.getElementById('catCompanions');
    if (comp && (comp.good.length || comp.bad.length)) {
      tagrow.innerHTML =
        comp.good.map(c => `<span class="tag good" title="${escapeHtml(c.reason || '')}">✓ ${escapeHtml(c.companion_name)}</span>`).join('') +
        comp.bad.map(c => `<span class="tag avoid" title="${escapeHtml(c.reason || '')}">✗ ${escapeHtml(c.companion_name)}</span>`).join('');
    } else {
      tagrow.innerHTML = `<span style="font-size:11.5px; color:var(--gray);">No companion data yet for this plant</span>`;
    }
    document.getElementById('catStartBtn').onclick = () => { closeSheet('catalogOverlay'); openAddSheet(name); };
    openOverlay('catalogOverlay');
  }

  // ---------- Add Grow sheet ----------
  function openAddSheet(prefillName) {
    document.getElementById('addPlantInput').value = prefillName || '';
    document.getElementById('addContainerInput').value = '';
    document.getElementById('addDateInput').value = todayISO();
    document.querySelectorAll('#addStatusPick .opt').forEach(o => o.classList.toggle('sel', o.dataset.v === 'new'));
    document.getElementById('addNotesInput').value = '';
    showCompanionHint(prefillName || '', 'companionArea');
    refreshPlantDatalist();
    openOverlay('addOverlay');
  }
  function refreshPlantDatalist() {
    const dl = document.getElementById('plantList');
    if (dl.childElementCount) return; // populate once
    dl.innerHTML = Catalog.all().map(p => `<option value="${escapeHtml(p.name)}">`).join('');
  }
  function showCompanionHint(name, areaId) {
    const area = document.getElementById(areaId);
    if (!name) { area.style.display = 'none'; return; }
    const comp = Catalog.companionsFor(name);
    area.style.display = 'block';
    if (comp && (comp.good.length || comp.bad.length)) {
      area.innerHTML = `<div class="companion-hint"><b>Companion planting for "${escapeHtml(name)}"</b>
        <span class="good">✓ Good with: ${comp.good.length ? comp.good.map(c => escapeHtml(c.companion_name)).join(', ') : 'no data'}</span><br>
        <span class="avoid">✗ Avoid: ${comp.bad.length ? comp.bad.map(c => escapeHtml(c.companion_name)).join(', ') : 'nothing notable'}</span></div>`;
    } else {
      area.innerHTML = `<div class="companion-hint">No companion-planting data yet for "${escapeHtml(name)}"</div>`;
    }
  }

  async function saveAddSheet() {
    const plant = document.getElementById('addPlantInput').value.trim();
    if (!plant) { alert('Enter a plant name.'); return; }
    const containerId = document.getElementById('addContainerInput').value.trim();
    const sownDate = document.getElementById('addDateInput').value || todayISO();
    const status = document.querySelector('#addStatusPick .opt.sel')?.dataset.v || 'new';
    const notes = document.getElementById('addNotesInput').value.trim();
    const g = {
      id: uuid(), plant, containerId, sownDate, status, notes,
      statusChangedAt: nowISO(), updatedAt: nowISO(),
    };
    await Store.put('grows', g);
    closeSheet('addOverlay');
    Sync.queue();
    await refreshData();
    renderCurrentScreen();
  }

  // ---------- Detail sheet ----------
  function openDetail(id) {
    const g = allGrows.find(g => g.id === id);
    if (!g) return;
    detailGrowId = id;
    document.getElementById('detailTitle').textContent = g.plant;
    document.getElementById('detailMeta').textContent = `${g.containerId || '—'} · Sown ${fmtDate(g.sownDate)}`;
    document.querySelectorAll('#detailStatusPick .opt').forEach(o => o.classList.toggle('sel', o.dataset.v === g.status));
    const comp = Catalog.companionsFor(g.plant);
    const hint = document.getElementById('detailCompanionHint');
    if (comp && (comp.good.length || comp.bad.length)) {
      hint.innerHTML = `<b>Companion planting</b>
        <span class="good">✓ Good with: ${comp.good.length ? comp.good.map(c => escapeHtml(c.companion_name)).join(', ') : 'no data'}</span><br>
        <span class="avoid">✗ Avoid: ${comp.bad.length ? comp.bad.map(c => escapeHtml(c.companion_name)).join(', ') : 'nothing notable'}</span>`;
    } else {
      hint.innerHTML = `No companion-planting data yet for "${escapeHtml(g.plant)}"`;
    }
    document.getElementById('detailNotesInput').value = g.notes || '';
    openOverlay('detailOverlay');
  }
  async function saveDetail() {
    const g = allGrows.find(g => g.id === detailGrowId);
    if (!g) return;
    const newStatus = document.querySelector('#detailStatusPick .opt.sel')?.dataset.v || g.status;
    if (newStatus !== g.status) g.statusChangedAt = nowISO();
    g.status = newStatus;
    g.notes = document.getElementById('detailNotesInput').value.trim();
    g.updatedAt = nowISO();
    await Store.put('grows', g);
    closeSheet('detailOverlay');
    Sync.queue();
    await refreshData();
    renderCurrentScreen();
  }
  async function deleteDetail() {
    const g = allGrows.find(g => g.id === detailGrowId);
    if (!g) return;
    if (!confirm(`Delete this ${g.plant} row? This can't be undone.`)) return;
    g.deleted = true;
    g.updatedAt = nowISO();
    await Store.put('grows', g);
    closeSheet('detailOverlay');
    Sync.queue();
    await refreshData();
    renderCurrentScreen();
  }

  // ---------- Harvest sheet ----------
  function openHarvestSheet() {
    document.getElementById('harvestPlantInput').value = '';
    document.getElementById('harvestWeightInput').value = '';
    document.getElementById('harvestUnitInput').value = 'g';
    document.getElementById('harvestDateInput').value = todayISO();
    refreshPlantDatalist();
    openOverlay('harvestOverlay');
  }
  async function saveHarvestSheet() {
    const plant = document.getElementById('harvestPlantInput').value.trim();
    const qty = parseFloat(document.getElementById('harvestWeightInput').value);
    const unit = document.getElementById('harvestUnitInput').value;
    const date = document.getElementById('harvestDateInput').value || todayISO();
    if (!plant || isNaN(qty)) { alert('Enter a plant name and a weight/quantity.'); return; }
    const h = { id: uuid(), plant, qty, unit, date, updatedAt: nowISO() };
    await Store.put('harvests', h);
    closeSheet('harvestOverlay');
    Sync.queue();
    await refreshData();
    renderCurrentScreen();
  }

  // ---------- Settings screen ----------
  async function renderSettings() {
    const el = document.getElementById('screen-settings');
    const connected = await Dropbox.isConnected();
    const lastSync = await Meta.get('last_sync_at', null);
    const years = harvestYears();
    const growCount = allGrows.length;
    const harvestCount = allHarvests.length;
    const hasKey = !!(window.SUNSHINE_CONFIG && window.SUNSHINE_CONFIG.dropboxAppKey);

    el.innerHTML = `
      <h2 class="section-title">Frost dates (for sow timing)</h2>
      <div class="card">
        <div class="set-row"><div class="sl">Last frost (spring)</div><div class="sv editable" onclick="App.editSetting('lastFrost')">${fmtDate(settings.lastFrost)} (annual) ✎</div></div>
        <div class="set-row"><div class="sl">First frost (fall)</div><div class="sv editable" onclick="App.editSetting('firstFrost')">${fmtDate(settings.firstFrost)} (annual) ✎</div></div>
        <div class="set-row"><div class="sl">Zone</div><div class="sv editable" onclick="App.editSetting('zone')">${escapeHtml(settings.zone)} ✎</div></div>
      </div>

      <h2 class="section-title">Sync</h2>
      <div class="card">
        <div class="set-row"><div class="sl">Dropbox</div><div class="sv">${connected ? 'Connected' : 'Not connected'}</div></div>
        <div class="set-row"><div class="sl">Last synced</div><div class="sv">${lastSync ? new Date(lastSync).toLocaleString() : 'Never'}</div></div>
      </div>
      ${!hasKey ? `<div class="empty-note-strip">No Dropbox App Key configured — see app/config.js to enable automatic sync.</div>` : ''}
      ${hasKey && !connected ? `<button class="btn-primary" onclick="Dropbox.connect()">🔗 Connect Dropbox</button>` : ''}
      ${hasKey && connected ? `<button class="btn-secondary" onclick="App.manualSync()">↻ Sync now</button>
        <button class="btn-secondary btn-danger" onclick="App.disconnectDropbox()">Disconnect Dropbox</button>` : ''}

      <h2 class="section-title">Data</h2>
      <div class="card">
        <div class="set-row"><div class="sl">Plantings tracked</div><div class="sv">${growCount}</div></div>
        <div class="set-row"><div class="sl">Harvest records</div><div class="sv">${harvestCount}</div></div>
      </div>
      <button class="btn-primary" onclick="App.exportBackup()">⬇ Export backup (.json)</button>
      <button class="btn-secondary" onclick="document.getElementById('importFileInput').click()">⬆ Import backup</button>
      <input type="file" id="importFileInput" accept="application/json" style="display:none" onchange="App.importBackup(this.files[0])">

      <h2 class="section-title">History</h2>
      <div class="card">
        <div class="set-row"><div class="sl">Years with data</div><div class="sv">${years.length ? years.slice().reverse().join(' – ') : '—'}</div></div>
        <div class="set-row"><div class="sl">Current year</div><div class="sv">${currentYear()} (auto, by date)</div></div>
      </div>
      <div class="empty-note-strip">Year rolls over automatically on Jan 1. Any Grow row still sitting in New or Reseed from a prior year gets auto-marked Failed, so it surfaces under "Needs attention."</div>
    `;
  }

  async function editSetting(key) {
    const labels = { lastFrost: 'Last frost date (spring)', firstFrost: 'First frost date (fall)', zone: 'USDA zone' };
    const current = settings[key];
    let value;
    if (key === 'zone') {
      value = prompt(labels[key], current);
    } else {
      value = prompt(`${labels[key]} (YYYY-MM-DD)`, current);
      if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) { alert('Please use YYYY-MM-DD format.'); return; }
    }
    if (value == null || value === '') return;
    await saveSetting(key, value);
    renderSettings();
    if (currentScreen === 'status') renderStatus();
  }

  async function manualSync() { await Sync.run(); renderSettings(); }
  async function disconnectDropbox() {
    if (!confirm('Disconnect Dropbox? Your local data stays, but it will stop syncing to other devices until you reconnect.')) return;
    await Dropbox.disconnect();
    renderSettings();
  }

  async function exportBackup() {
    const data = { version: 1, exportedAt: nowISO(), settings, grows: allGrows, harvests: allHarvests };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sunshine-backup-${todayISO()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function importBackup(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (Array.isArray(data.grows)) await Store.putMany('grows', data.grows);
      if (Array.isArray(data.harvests)) await Store.putMany('harvests', data.harvests);
      if (data.settings) {
        for (const k of ['lastFrost', 'firstFrost', 'zone']) {
          if (data.settings[k]) await saveSetting(k, data.settings[k]);
        }
      }
      await refreshData();
      renderCurrentScreen();
      Sync.queue();
      alert('Backup imported.');
    } catch (err) {
      console.error(err);
      alert('Could not read that backup file.');
    }
  }

  // ---------- overlays ----------
  function openOverlay(id) { document.getElementById(id).classList.add('show'); }
  function closeSheet(id) { document.getElementById(id).classList.remove('show'); }

  function wireStatusPicks() {
    document.querySelectorAll('.status-pick').forEach(group => {
      group.querySelectorAll('.opt').forEach(opt => {
        opt.addEventListener('click', () => {
          group.querySelectorAll('.opt').forEach(o => o.classList.remove('sel'));
          opt.classList.add('sel');
        });
      });
    });
    document.querySelectorAll('.overlay').forEach(o => {
      o.addEventListener('click', e => { if (e.target === o) o.classList.remove('show'); });
    });
  }

  // ---------- seed data (first run only) ----------
  async function maybeSeedData() {
    const seeded = await Meta.get('seeded_harvest_history', false);
    if (seeded) return;
    try {
      const res = await fetch('data/harvests-seed.json');
      const seedHarvests = await res.json();
      const rows = seedHarvests.map(h => ({
        id: uuid(), plant: h.plant, qty: h.qty, unit: h.unit, date: h.date, updatedAt: nowISO(),
      }));
      await Store.putMany('harvests', rows);
      await Meta.set('seeded_harvest_history', true);
    } catch (err) {
      console.error('Seeding harvest history failed', err);
    }
  }

  // ---------- init ----------
  async function init() {
    await Catalog.load();
    await loadSettings();
    await maybeSeedData();
    await refreshData();
    await checkYearRollover();
    wireStatusPicks();

    const redirected = await Dropbox.handleRedirectIfPresent();
    renderCurrentScreen();
    Sync.run({ silent: !redirected }); // sync on open
  }

  return {
    init, go, onDataChanged,
    setGrowFilter, changeStatus,
    pickChartYear, openFullHarvestList, pickHistoryYear, filterHarvestHistory,
    filterCatalog, openCatalogDetail,
    openAddSheet, saveAddSheet, showCompanionHint,
    openDetail, saveDetail, deleteDetail,
    openHarvestSheet, saveHarvestSheet,
    editSetting, manualSync, disconnectDropbox, exportBackup, importBackup,
    closeSheet,
  };
})();

document.addEventListener('DOMContentLoaded', () => App.init());
