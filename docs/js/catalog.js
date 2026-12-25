/* ============================================================
   Sunshine — plant catalog + companion planting lookups
   Catalog is a static reference file (data/catalog.json), built from
   the user's original Items sheet (672 plants) enriched with growing
   data from a public plant dataset where a confident match was found.
   Companions are a public companion-planting dataset, generalized by
   plant-family category then applied to each matching catalog plant.
   ============================================================ */

const Catalog = (() => {
  let plants = [];
  let companionsByCategory = {};
  let byName = new Map();

  async function load() {
    const [plantsRes, compRes] = await Promise.all([
      fetch('data/catalog.json'),
      fetch('data/companions.json'),
    ]);
    plants = await plantsRes.json();
    companionsByCategory = await compRes.json();
    byName = new Map(plants.map(p => [p.name.toLowerCase(), p]));
  }

  function find(name) {
    if (!name) return null;
    return byName.get(name.toLowerCase()) || null;
  }

  function all() { return plants; }

  function maturityLabel(p) {
    if (!p) return 'No data yet';
    if (p.season === 'perennial') return 'Perennial';
    if (p.maturityMin == null) return 'No data yet';
    if (p.maturityMin === p.maturityMax) return `${p.maturityMin}d to maturity`;
    return `${p.maturityMin}–${p.maturityMax}d to maturity`;
  }

  function sowMethodLabel(p) {
    if (!p || !p.sowMethod) return '';
    const map = { direct: 'Direct sow', 'indoor-start': 'Start indoors', transplant: 'Transplant', bulb: 'Plant bulb', tuber: 'Plant tuber', cutting: 'Plant cutting' };
    return map[p.sowMethod] || p.sowMethod;
  }

  // days to maturity used for sow-timing math — takes the midpoint, falls back to null
  function maturityDays(p) {
    if (!p || p.maturityMin == null) return null;
    if (p.maturityMax == null) return p.maturityMin;
    return Math.round((p.maturityMin + p.maturityMax) / 2);
  }

  function companionsFor(name) {
    const p = find(name);
    if (!p || !p.companionCategory) return null;
    return companionsByCategory[p.companionCategory] || null;
  }

  function sowWindowLabel(p) {
    if (!p || p.plantAnchor == null) return '';
    const anchorLabel = { last_frost: 'last frost', first_frost: 'first frost', soil_workable: 'soil workable', spring: 'spring', fall: 'fall' }[p.plantAnchor] || p.plantAnchor;
    const min = p.plantWeeksMin, max = p.plantWeeksMax;
    if (min == null && max == null) return '';
    const fmt = (w) => w === 0 ? `at ${anchorLabel}` : (w < 0 ? `${Math.abs(w)}w before ${anchorLabel}` : `${w}w after ${anchorLabel}`);
    if (min === max) return fmt(min);
    return `${fmt(min)} to ${fmt(max)}`;
  }

  return { load, find, all, maturityLabel, sowMethodLabel, maturityDays, companionsFor, sowWindowLabel };
})();
