/* Tappd In — quick brewery/beer entry → exact Untappd URLs (vanilla PWA) */

const SETTINGS_KEY = 'tappd-in.settings';
const LAST_SEEN_KEY = 'tappd-in.lastSeenVersion';
const CACHE_KEY = 'tappd-in.resolveCache';
const HISTORY_KEY = 'tappd-in.breweryHistory';
const SESSION_KEY = 'tappd-in.session';
const LIBRARY_KEY = 'tappd-in.beerLibrary';

const APP_VERSION = '0.9.7-beta';
// Short build id while iterating — set e.g. 'a1', clear before tagging a release.
// Never shown on the live Pages host even if forgotten.
const PREVIEW_BUILD = '';
const PRODUCTION_HOST = 'jr00ck.github.io';
const RELEASE_NOTES = [
  'Ratings keep the decimal places from the check-ins CSV, so 4 shows as 4.0 or 4.00',
  'Re-importing a check-ins CSV reuses older placeholder rows instead of counting a beer twice',
  'The date and time field stays inside the check-in card',
  'Settings can open your Untappd profile in Safari, and a saved profile page can be imported',
  'Beer names like Smithwick’s show a real apostrophe instead of &#039;',
];

const BREWERY_BROWSE_SORTS = new Set(['name', 'rating', 'beers']);

const BREWERY_SUFFIXES = [
  'Brewing Company',
  'Brewing Co.',
  'Brewing Co',
  'Beer Company',
  'Beer Co.',
  'Beer Co',
  'Brewery',
  'Brewing',
  'Company',
  'Co.',
  'Co',
];

function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function versionLabel() {
  const onProd = location.hostname === PRODUCTION_HOST;
  if (!onProd && PREVIEW_BUILD) return `v${APP_VERSION} · ${PREVIEW_BUILD}`;
  return `v${APP_VERSION}`;
}

function setCollapsibleOpen(panel, open) {
  if (!panel) return;
  if (open) {
    panel.hidden = false;
    if (prefersReducedMotion()) {
      panel.classList.add('is-open');
      return;
    }
    // Double-rAF so the 0fr → 1fr transition runs after display flips on.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => panel.classList.add('is-open'));
    });
    return;
  }

  if (prefersReducedMotion() || !panel.classList.contains('is-open') || panel.hidden) {
    panel.classList.remove('is-open');
    panel.hidden = true;
    return;
  }

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    panel.hidden = true;
    panel.removeEventListener('transitionend', onEnd);
  };
  const onEnd = (e) => {
    if (e.target !== panel) return;
    finish();
  };
  panel.addEventListener('transitionend', onEnd);
  panel.classList.remove('is-open');
  setTimeout(finish, 280);
}

const DEFAULT_RESOLVE_URL =
  'https://tappd-in-catalog.rerun-cost-xbox.workers.dev/resolve';
const DEFAULT_BATCH_URL =
  'https://tappd-in-catalog.rerun-cost-xbox.workers.dev/resolve-batch';

const BEER_PATH_RE = /^\/b\/([a-z0-9-]+)\/(\d+)(?:\/|$)/i;
const BEER_URL_RE = /^https:\/\/(?:www\.)?untappd\.com\/b\/([a-z0-9-]+)\/(\d+)(?:\/[^?#]*)?(?:[?#].*)?$/i;

// --- Pure helpers ---

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Decode HTML entities Untappd leaves in names (e.g. Smithwick&#039;s → Smithwick's). */
function decodeHtmlEntities(value) {
  let s = String(value || '');
  if (!s.includes('&')) return s;
  for (let i = 0; i < 3 && s.includes('&'); i += 1) {
    const prev = s;
    s = s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/g, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&#x0*27;/gi, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#(\d+);/g, (match, n) => {
        const code = Number(n);
        try {
          return Number.isFinite(code) ? String.fromCodePoint(code) : match;
        } catch {
          return match;
        }
      })
      .replace(/&#x([0-9a-f]+);/gi, (match, h) => {
        const code = parseInt(h, 16);
        try {
          return Number.isFinite(code) ? String.fromCodePoint(code) : match;
        } catch {
          return match;
        }
      })
      .replace(/&amp;/g, '&');
    if (s === prev) break;
  }
  return s;
}

const CHECKIN_ENTITY_FIELDS = [
  'beer', 'brewery', 'breweryFull', 'style', 'comment', 'venue',
  'venueCity', 'venueState', 'venueCountry', 'flavors', 'purchaseVenue',
  'serving', 'friends',
];

function decodeCheckinEntities(checkin) {
  if (!checkin || typeof checkin !== 'object') return false;
  let changed = false;
  for (const key of CHECKIN_ENTITY_FIELDS) {
    if (typeof checkin[key] !== 'string' || !checkin[key].includes('&')) continue;
    const next = decodeHtmlEntities(checkin[key]);
    if (next !== checkin[key]) {
      checkin[key] = next;
      changed = true;
    }
  }
  return changed;
}

/** Fix already-saved check-ins that still have literal &#039; in beer names. */
function migrateEncodedLibraryText(lib) {
  let changed = false;
  for (const checkin of lib.checkins || []) {
    if (decodeCheckinEntities(checkin)) changed = true;
  }
  for (const item of lib.wishlist || []) {
    for (const key of ['beer', 'brewery', 'breweryFull']) {
      if (typeof item[key] !== 'string' || !item[key].includes('&')) continue;
      const next = decodeHtmlEntities(item[key]);
      if (next !== item[key]) {
        item[key] = next;
        changed = true;
      }
    }
  }
  if (changed) rebuildBeerIndex(lib);
  return changed;
}

function stripDiacritics(s) {
  return String(s || '').normalize('NFD').replace(/\p{M}/gu, '');
}

function normalizeMatchText(s) {
  let t = stripDiacritics(s).toLowerCase();
  t = t.replace(/&/g, ' and ');
  t = t.replace(/\b(the|brewing|brewery|brew|co|company|llc|inc)\b/g, ' ');
  t = t.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t;
}

/** Brewery-only key: also drop trailing “beer” so “North Park” ≡ “North Park Beer Co”. */
function normalizeBreweryText(s) {
  return normalizeMatchText(s).replace(/\bbeer\b/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Colloquial display name — strip Brewing/Beer Co suffixes. */
function shortBreweryName(name) {
  let t = String(name || '').trim();
  if (!t) return '';
  t = t.replace(/\s*\([^)]*\)\s*$/g, '').trim();
  for (const suffix of BREWERY_SUFFIXES) {
    const esc = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\s+${esc}$`, 'i');
    if (re.test(t)) {
      t = t.replace(re, '').trim();
      break;
    }
  }
  return t || String(name || '').trim();
}

/** Keep the typed Untappd-style name when it had a suffix we strip for display. */
function breweryFullFromInput(raw) {
  const t = String(raw || '').trim();
  if (!t) return '';
  const short = shortBreweryName(t);
  return short && short !== t ? t : '';
}

/** Prefer a stored/full brewery name for resolve + Untappd search queries. */
function libraryBreweryFull(shortName) {
  const key = normalizeBreweryText(shortName);
  if (!key) return '';
  const lib = loadLibrary();
  for (const c of lib.checkins || []) {
    const full = String(c.breweryFull || '').trim();
    if (full && normalizeBreweryText(full) === key) return full;
  }
  for (const entry of Object.values(lib.beers || {})) {
    const full = String(entry.breweryFull || '').trim();
    if (full && normalizeBreweryText(full) === key) return full;
  }
  const hist = loadBreweryHistory().find((h) => normalizeBreweryText(h.name) === key);
  if (hist?.fullName) return String(hist.fullName).trim();
  return '';
}

function resolveBreweryQuery(group) {
  const full = String(group?.breweryFull || '').trim()
    || libraryBreweryFull(group?.brewery)
    || '';
  return full || String(group?.brewery || '').trim();
}

function cacheKey(brewery, beer) {
  return `${normalizeBreweryText(brewery)}|${normalizeMatchText(beer)}`;
}

function parseUntappdBeerUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/^www\./i, '').toLowerCase();
  if (host !== 'untappd.com') return null;
  if (/^\/user\//i.test(url.pathname) || /^\/v\//i.test(url.pathname) || /^\/w\//i.test(url.pathname)) {
    return null;
  }
  const idOnly = url.pathname.match(/^\/beer\/(\d+)\/?$/i);
  if (idOnly) {
    const id = idOnly[1];
    return {
      slug: '',
      id,
      beerId: id,
      url: `https://untappd.com/beer/${id}`,
    };
  }
  const m = BEER_PATH_RE.exec(url.pathname) || BEER_URL_RE.exec(url.href);
  if (!m) return null;
  const slug = (m[1] || '').toLowerCase();
  const id = m[2];
  if (!slug || !id) return null;
  return {
    slug,
    id,
    beerId: id,
    url: `https://untappd.com/b/${slug}/${id}`,
  };
}

function parseBeerUrl(input) {
  return parseUntappdBeerUrl(input);
}

function untappdSearchWebUrl(brewery, beer) {
  const q = [brewery, beer].map((s) => String(s || '').trim()).filter(Boolean).join(' ');
  const url = new URL('https://untappd.com/search');
  url.searchParams.set('q', q);
  url.searchParams.set('type', 'beer');
  return url.href;
}

/**
 * Same public Algolia index as untappd.com/search. Search-only key is the one
 * Untappd embeds for every visitor; the worker refreshes it if Untappd rotates it.
 */
const UNTAPPD_ALGOLIA = {
  appId: '9WBO4RQ3HO',
  searchKey: '1d347324d67ec472bb7132c66aead485',
  index: 'beer',
};

function editDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (s === t) return 0;
  const m = s.length;
  const n = t.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function searchTokens(s) {
  return normalizeMatchText(s).split(' ').filter((w) => w.length > 1 || /^[a-z]$/.test(w));
}

function tokensNear(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  return editDistance(a, b) <= 1;
}

/** Untappd beer-index hit → a link, before name scoring. */
function candidateFromAlgoliaHit(hit) {
  const beerName = String(hit?.beer_name || '').trim();
  const breweryName = String(hit?.brewery_name || '').trim();
  const slug = String(hit?.beer_slug || '').toLowerCase().trim();
  const id = String(hit?.bid || hit?.objectID || '').trim();
  if (!beerName || !slug || !/^\d+$/.test(id)) return null;
  return {
    url: `https://untappd.com/b/${slug}/${id}`,
    id,
    slug,
    title: breweryName ? `${beerName} - ${breweryName}` : beerName,
    score: 0,
    source: 'untappd_search',
  };
}

/** Score one Untappd beer-index hit against the typed brewery + beer. */
function scoreAlgoliaHit(brewery, beer, hit) {
  const base = candidateFromAlgoliaHit(hit);
  if (!base) return null;
  const beerName = String(hit?.beer_name || '').trim();
  const breweryName = String(hit?.brewery_name || '').trim();
  const slug = String(hit?.beer_slug || '').toLowerCase().trim();

  const brewTokens = searchTokens(normalizeBreweryText(brewery));
  const brewHay = `${normalizeBreweryText(breweryName)} ${normalizeMatchText(slug)}`;
  if (brewTokens.length && !brewTokens.some((t) => brewHay.includes(t))) return null;

  const beerNorm = normalizeMatchText(beer);
  const hitBeer = normalizeMatchText(beerName);
  const beerTokens = searchTokens(beer);
  const hitTokens = hitBeer.split(' ').filter(Boolean);
  if (!beerTokens.length) return null;
  const covered = beerTokens.filter((t) => hitTokens.some((s) => tokensNear(s, t))).length;
  const coverage = covered / beerTokens.length;
  if (coverage < 0.6) return null;

  const extras = hitTokens.filter((t) => !beerTokens.some((q) => tokensNear(q, t)) && t.length > 2);
  let score = coverage * 0.7;
  if (hitBeer === beerNorm) score += 0.55;
  else score -= extras.length * 0.25;
  score -= (1 - coverage) * 0.4;
  if (score <= 0) return null;

  return {
    ...base,
    title: breweryName ? `${beerName} - ${breweryName}` : beerName,
    slug,
    score: Math.round(score * 1000) / 1000,
  };
}

/**
 * Turn Untappd search hits into a resolve body.
 * One result from that search is the link, even when the typed name is off.
 */
function buildUntappdSearchResolution(brewery, beer, hits, nbHits) {
  const parsed = [];
  const scored = [];
  for (const hit of hits || []) {
    const base = candidateFromAlgoliaHit(hit);
    if (!base) continue;
    parsed.push(base);
    const row = scoreAlgoliaHit(brewery, beer, hit);
    if (row) scored.push(row);
  }
  scored.sort((a, b) => b.score - a.score || a.slug.length - b.slug.length);
  const raw = Number(nbHits);
  const hitCount = Number.isFinite(raw) ? raw : parsed.length;
  const envelope = {
    source: 'untappd_search',
    untappdSearchUrl: untappdSearchWebUrl(brewery, beer),
    query: { brewery, beer },
    pass: 'untappd_search',
    providerCalls: 0,
  };

  // The Search Untappd page showed one beer. Take it, typos and missing words included.
  if (hitCount === 1 && parsed.length === 1) {
    const named = scored.find((row) => row.id === parsed[0].id);
    const only = { ...(named || parsed[0]), score: Math.max((named && named.score) || 0, 1) };
    return {
      ...envelope,
      best: only,
      candidates: [only],
      confident: true,
      meta: { untappdSearchHits: 1, untappdSearchMatched: 1 },
    };
  }

  const best = scored[0] || null;
  const second = scored[1];
  let confident = false;
  if (best) {
    if (best.score >= 0.95 && (!second || best.score - second.score >= 0.08)) confident = true;
    else if (best.score >= 0.72 && !second) confident = true;
  }
  const kept = scored.filter((c) => c.score >= 0.55);
  return {
    ...envelope,
    best: confident ? best : (kept[0] || null),
    candidates: kept.slice(0, 5),
    confident,
    meta: {
      untappdSearchHits: hitCount,
      untappdSearchMatched: kept.length,
    },
  };
}

function searchNoteText(row) {
  if (!row || row.searchHits == null || row.searchHits === '') return '';
  const n = Number(row.searchHits) || 0;
  const matched = Number(row.searchMatched) || 0;
  const noun = n === 1 ? '1 result' : `${n} results`;
  if (n > 0 && matched === 0) return `Untappd search: ${noun}, none matched this name`;
  return `Untappd search: ${noun}`;
}

function preferUntappdApp() {
  const s = loadSettings();
  if (s.openInApp === false) return false;
  return 'ontouchstart' in window || (navigator.maxTouchPoints || 0) > 0;
}

function isAndroidUa() {
  return /Android/i.test(navigator.userAgent || '');
}

/**
 * Prefer https beer URLs. Universal Links / App Links re-navigate to the beer
 * even when Untappd is already open; untappd:// often only foregrounds the app.
 */
function beerOpenHref(httpsUrl, beerId) {
  if (httpsUrl) return httpsUrl;
  if (beerId) return `https://untappd.com/beer/${beerId}`;
  return '#';
}

/** Open a matched beer in Untappd (app when possible) without an in-app browser. */
function openUntappdBeer(httpsUrl, beerId) {
  const web = beerOpenHref(httpsUrl, beerId);
  if (!web || web === '#') return;
  if (!preferUntappdApp()) {
    window.open(web, '_blank', 'noopener,noreferrer');
    return;
  }
  if (isAndroidUa()) {
    try {
      const u = new URL(web);
      const hostPath = `${u.host}${u.pathname}${u.search}`;
      const fallback = encodeURIComponent(web);
      location.href = `intent://${hostPath}#Intent;scheme=https;package=com.untappdllc.app;S.browser_fallback_url=${fallback};end`;
      return;
    } catch {
      /* fall through */
    }
  }
  // Top-level navigation so iOS Universal Links can hand off to Untappd.
  location.href = web;
}

/**
 * Untappd has no public search:// deep link, and /search is not a Universal Link.
 * Keep https as the href; openUntappdSearch() leaves the PWA (not in-app browser).
 */
function untappdSearchHref(brewery, beer) {
  return untappdSearchWebUrl(brewery, beer);
}

/**
 * Open Untappd’s beer search with the query filled in.
 * Untappd does not expose a search deep link, so we cannot land on Search inside
 * the app the way we can for beer pages. Instead:
 * - Android: hand the https search URL to the Untappd package (App Links / intent)
 * - iOS / other: top-level navigation to the search URL (leaves the PWA into Safari,
 *   not the in-app browser). Opening /home only launched Untappd with an empty
 *   Search tab and left the real results stuck in the PWA browser.
 */
function openUntappdSearch(brewery, beer, statusEl) {
  const web = untappdSearchWebUrl(brewery, beer);
  if (!preferUntappdApp()) {
    window.open(web, '_blank', 'noopener,noreferrer');
    return;
  }
  const q = [brewery, beer].map((s) => String(s || '').trim()).filter(Boolean).join(' ');
  if (isAndroidUa()) {
    const hostPath = `untappd.com/search?q=${encodeURIComponent(q)}&type=beer`;
    const fallback = encodeURIComponent(web);
    if (statusEl) setHint(statusEl, 'Opening Untappd search…', 'ok');
    location.href = `intent://${hostPath}#Intent;scheme=https;package=com.untappdllc.app;S.browser_fallback_url=${fallback};end`;
    return;
  }
  if (statusEl) setHint(statusEl, 'Opening Untappd search in Safari…', 'ok');
  location.href = web;
}

const U_MARK = '<span class="u-mark" aria-hidden="true">U</span>';

function slugToWords(slug) {
  return normalizeMatchText(String(slug || '').replace(/-/g, ' '));
}

function tokenSet(s) {
  return new Set(normalizeMatchText(s).split(' ').filter((w) => w.length > 1));
}

function scoreCandidate(brewery, beer, parsed, title) {
  const query = normalizeMatchText(`${brewery} ${beer}`);
  const qTokens = [...tokenSet(query)];
  if (!qTokens.length) return 0;
  const slugWords = slugToWords(parsed.slug);
  const titleWords = normalizeMatchText(title || '');
  const hay = `${slugWords} ${titleWords}`;
  let hit = 0;
  for (const t of qTokens) {
    if (hay.split(' ').some((w) => w === t || w.startsWith(t) || t.startsWith(w))) hit += 1;
  }
  let score = hit / qTokens.length;
  if (slugWords.includes(normalizeMatchText(beer)) || normalizeMatchText(beer).includes(slugWords)) {
    score += 0.15;
  }
  return Math.min(score, 1.25);
}

function isConfident(best, second) {
  if (!best || best.score < 0.72) return false;
  if (!second) return true;
  return best.score - second.score >= 0.08 || best.score >= 0.9;
}

// --- Storage ---

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function loadSettings() {
  const parsed = loadJson(SETTINGS_KEY, {});
  const sort = String(parsed.breweryBrowseSort || 'name');
  return {
    resolveUrl: String(parsed.resolveUrl || '').trim(),
    openInApp: parsed.openInApp !== false,
    breweryBrowseSort: BREWERY_BROWSE_SORTS.has(sort) ? sort : 'name',
    untappdUser: String(parsed.untappdUser || '').trim(),
  };
}

function saveSettings(settings) {
  const sort = String(settings.breweryBrowseSort || 'name');
  saveJson(SETTINGS_KEY, {
    resolveUrl: String(settings.resolveUrl || '').trim(),
    openInApp: settings.openInApp !== false,
    breweryBrowseSort: BREWERY_BROWSE_SORTS.has(sort) ? sort : 'name',
    untappdUser: String(settings.untappdUser || '').trim(),
  });
}

function untappdUsername(input) {
  const raw = String(input || '').trim().replace(/^@/, '');
  if (!raw) return '';
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    if (url.hostname.replace(/^www\./i, '').toLowerCase() === 'untappd.com') {
      const match = url.pathname.match(/^\/user\/([^/]+)/i);
      return match ? decodeURIComponent(match[1]) : '';
    }
  } catch {
    /* plain username */
  }
  return /^[A-Za-z0-9._-]{1,50}$/.test(raw) ? raw : '';
}

function clearResolveCache() {
  saveCache({});
}

function loadCache() {
  const raw = loadJson(CACHE_KEY, {});
  return raw && typeof raw === 'object' ? raw : {};
}

function saveCache(cache) {
  saveJson(CACHE_KEY, cache);
}

function getCachedResolve(brewery, beer) {
  const key = cacheKey(brewery, beer);
  const entry = loadCache()[key];
  if (!entry || !entry.url) return null;
  const parsed = parseUntappdBeerUrl(entry.url);
  if (!parsed) return null;
  return { key, ...entry, ...parsed };
}

function putCacheResolve(brewery, beer, data) {
  const key = cacheKey(brewery, beer);
  const cache = loadCache();
  cache[key] = {
    url: data.url,
    id: data.id,
    title: data.title || '',
    resolvedAt: data.resolvedAt || new Date().toISOString(),
    source: data.source || 'search',
  };
  saveCache(cache);
  return key;
}

function loadBreweryHistory() {
  const list = loadJson(HISTORY_KEY, []);
  return Array.isArray(list) ? list : [];
}

function touchBreweryHistory(name, fullName) {
  const n = shortBreweryName(name);
  if (!n) return;
  const key = normalizeBreweryText(n);
  const full = breweryFullFromInput(fullName || name) || String(fullName || '').trim();
  const all = loadBreweryHistory();
  const prior = all.find((x) => normalizeBreweryText(x.name) === key);
  const prev = all.filter((x) => normalizeBreweryText(x.name) !== key);
  const keptFull = full && normalizeBreweryText(full) === key
    ? full
    : (prior?.fullName || '');
  prev.unshift({
    name: n,
    fullName: keptFull || undefined,
    count: (prior?.count || 0) + 1,
    lastUsed: Date.now(),
  });
  saveJson(HISTORY_KEY, prev.slice(0, 40));
}

/** Collapse “North park” + “North Park Beer Company” → one short Recent chip. */
function migrateBreweryHistory() {
  const all = loadBreweryHistory();
  if (!all.length) return;
  const byKey = new Map();
  for (const item of all) {
    const short = shortBreweryName(item.name);
    const key = normalizeBreweryText(short);
    if (!key) continue;
    const full = breweryFullFromInput(item.fullName || item.name) || item.fullName || '';
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        name: short,
        fullName: full || undefined,
        count: item.count || 1,
        lastUsed: item.lastUsed || 0,
      });
    } else {
      prev.count = (prev.count || 0) + (item.count || 0);
      prev.lastUsed = Math.max(prev.lastUsed || 0, item.lastUsed || 0);
      if (full && (!prev.fullName || full.length > prev.fullName.length)) prev.fullName = full;
      // Prefer the shorter colloquial label when both map to the same brewery.
      if (short.length < prev.name.length) prev.name = short;
    }
  }
  const merged = [...byKey.values()]
    .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0) || (b.count || 0) - (a.count || 0))
    .slice(0, 40);
  saveJson(HISTORY_KEY, merged);
}

function emptyLibrary() {
  return {
    version: 2,
    importedAt: null,
    checkinCount: 0,
    beers: {},
    checkins: [],
    wishlist: [],
    wishBids: {},
    venues: {},
  };
}

function loadLibrary() {
  const raw = loadJson(LIBRARY_KEY, null);
  if (!raw || typeof raw !== 'object' || !raw.beers) return emptyLibrary();
  const needsMigration = !Array.isArray(raw.checkins);
  const lib = ensureLibraryShape(raw);
  const decoded = migrateEncodedLibraryText(lib);
  if (needsMigration || decoded) saveLibrary(lib);
  return lib;
}

function saveLibrary(lib) {
  saveJson(LIBRARY_KEY, lib);
}

function libraryLookup(brewery, beer) {
  const lib = loadLibrary();
  const key = cacheKey(brewery, beer);
  if (lib.beers[key]) return lib.beers[key];
  // Soft: same beer name under a brewery key that normalizes equal after shorting.
  const beerKey = normalizeMatchText(beer);
  for (const entry of Object.values(lib.beers)) {
    if (normalizeMatchText(entry.beer) !== beerKey) continue;
    if (normalizeBreweryText(entry.brewery) === normalizeBreweryText(brewery)) return entry;
  }
  return null;
}

function attachLibraryMeta(row, brewery) {
  const hit = libraryLookup(brewery, row.beer);
  if (!hit) return row;
  const had = (hit.checkins || 0) > 0 || !!hit.lastHad;
  if (!had) return row;
  row.had = true;
  row.rating = hit.rating || null;
  row.globalRating = hit.globalRating || null;
  row.exportBid = hit.bid || null;
  row.lastHad = hit.lastHad || null;
  if (hit.bid && (!row.url || row.status === 'pending')) {
    row.exportUrl = hit.beerUrl || `https://untappd.com/beer/${hit.bid}`;
  }
  return row;
}

function parseCsv(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const lines = [];
  let cur = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else inQuotes = false;
      } else cur += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(cur);
      cur = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cur);
      cur = '';
      if (row.some((x) => x !== '')) lines.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    if (row.some((x) => x !== '')) lines.push(row);
  }
  if (lines.length < 2) return [];
  const headers = lines[0].map((h) => String(h || '').trim());
  return lines.slice(1).map((cols) => {
    const o = {};
    headers.forEach((h, idx) => {
      o[h] = cols[idx] != null ? String(cols[idx]) : '';
    });
    return o;
  });
}

function optionalNum(value, { zeroIsEmpty = false } = {}) {
  if (value == null || String(value).trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (zeroIsEmpty && n === 0) return null;
  return n;
}

/** Decimal places in the original rating text, including trailing zeros ("4.0" → 1). */
function ratingDecimalPlaces(raw) {
  const text = String(raw ?? '').trim();
  if (!text || !Number.isFinite(Number(text))) return null;
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : Math.max(0, text.length - dot - 1);
}

function maxRatingDecimalPlaces(values) {
  let max = 0;
  let seen = false;
  for (const value of values || []) {
    const places = ratingDecimalPlaces(value);
    if (places == null) continue;
    seen = true;
    if (places > max) max = places;
  }
  return seen ? max : null;
}

function inferLibraryRatingPrecision(lib) {
  if (Number.isInteger(lib?.ratingPrecision) && lib.ratingPrecision >= 0) {
    return lib.ratingPrecision;
  }
  let max = 0;
  for (const checkin of lib?.checkins || []) {
    if (Number.isInteger(checkin?.ratingDecimals) && checkin.ratingDecimals > max) {
      max = checkin.ratingDecimals;
    }
    const places = ratingDecimalPlaces(checkin?.rating);
    if (places != null && places > max) max = places;
  }
  return max;
}

function userRatingPrecision() {
  return inferLibraryRatingPrecision(loadLibrary());
}

/** Untappd CSV datetimes are local wall time: "2025-06-29 14:18:28". */
function parseCheckinDate(raw) {
  const m = String(raw || '').trim().match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}

function checkinTime(checkin) {
  const d = parseCheckinDate(checkin?.createdAt);
  return d ? d.getTime() : 0;
}

function monthKeyFromCheckin(raw) {
  const d = parseCheckinDate(raw);
  if (!d) return 'unknown';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabelFromKey(key) {
  if (key === 'unknown') return 'Unknown date';
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleString(undefined, {
    month: 'long',
    year: 'numeric',
  });
}

function fmtRating(n, decimals) {
  if (n == null || !Number.isFinite(Number(n)) || Number(n) <= 0) return '';
  const rounded = Math.round(Number(n) * 100) / 100;
  const requested = decimals != null ? decimals : userRatingPrecision();
  const own = ratingDecimalPlaces(rounded) || 0;
  const places = Math.max(requested || 0, own);
  if (places > 0) return rounded.toFixed(Math.min(places, 2));
  return String(rounded);
}

function fmtGlobalRating(n, decimals) {
  if (n == null || !Number.isFinite(Number(n)) || Number(n) <= 0) return '';
  const rounded = Math.round(Number(n) * 100) / 100;
  const places = Number.isInteger(decimals) ? decimals : Math.max(2, ratingDecimalPlaces(n) || 0);
  return places > 0 ? rounded.toFixed(Math.min(places, 2)) : String(rounded);
}

function fmtAvg(n) {
  if (n == null || !Number.isFinite(Number(n)) || Number(n) <= 0) return '';
  const tenths = Math.round(Number((Number(n) * 10).toFixed(8)));
  const whole = Math.trunc(tenths / 10);
  const frac = Math.abs(tenths % 10);
  if (frac) return `${whole}.${frac}`;
  const precision = userRatingPrecision();
  return precision > 0 ? Number(whole).toFixed(Math.min(precision, 2)) : String(whole);
}

function fmtCheckinWhen(raw) {
  const d = parseCheckinDate(raw);
  if (!d) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function toDatetimeLocalValue(raw) {
  const d = parseCheckinDate(raw);
  if (!d) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fromDatetimeLocalValue(value) {
  const m = String(value || '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (!m) return '';
  return `${m[1]} ${m[2]}:00`;
}

function checkinFromCsvRow(row, index) {
  const beer = decodeHtmlEntities(String(row.beer_name || '')).trim();
  const breweryFull = decodeHtmlEntities(String(row.brewery_name || '')).trim();
  if (!beer || !breweryFull) return null;
  const bid = String(row.bid || '').trim();
  const checkinId = String(row.checkin_id || '').trim();
  const brewery = shortBreweryName(breweryFull);
  const checkin = {
    id: checkinId || `row-${index}-${bid || cacheKey(brewery, beer)}`,
    checkinId,
    beer,
    brewery,
    breweryFull,
    style: decodeHtmlEntities(String(row.beer_type || '')).trim(),
    abv: optionalNum(row.beer_abv, { zeroIsEmpty: true }),
    ibu: optionalNum(row.beer_ibu, { zeroIsEmpty: true }),
    comment: decodeHtmlEntities(String(row.comment || '')).trim(),
    venue: decodeHtmlEntities(String(row.venue_name || '')).trim(),
    venueCity: decodeHtmlEntities(String(row.venue_city || '')).trim(),
    venueState: decodeHtmlEntities(String(row.venue_state || '')).trim(),
    venueCountry: decodeHtmlEntities(String(row.venue_country || '')).trim(),
    venueLat: optionalNum(row.venue_lat),
    venueLng: optionalNum(row.venue_lng),
    rating: optionalNum(row.rating_score, { zeroIsEmpty: true }),
    ratingDecimals: optionalNum(row.rating_score, { zeroIsEmpty: true }) == null
      ? null
      : ratingDecimalPlaces(row.rating_score),
    createdAt: String(row.created_at || '').trim(),
    bid,
    breweryId: String(row.brewery_id || '').trim(),
    breweryCountry: decodeHtmlEntities(String(row.brewery_country || '')).trim(),
    breweryCity: decodeHtmlEntities(String(row.brewery_city || '')).trim(),
    breweryState: decodeHtmlEntities(String(row.brewery_state || '')).trim(),
    flavors: decodeHtmlEntities(String(row.flavor_profiles || '')).trim(),
    purchaseVenue: decodeHtmlEntities(String(row.purchase_venue || '')).trim(),
    serving: decodeHtmlEntities(String(row.serving_type || '')).trim(),
    photoUrl: String(row.photo_url || '').trim(),
    globalRating: optionalNum(row.global_rating_score, { zeroIsEmpty: true }),
    globalRatingDecimals: optionalNum(row.global_rating_score, { zeroIsEmpty: true }) == null
      ? null
      : ratingDecimalPlaces(row.global_rating_score),
    globalWeighted: optionalNum(row.global_weighted_rating_score, { zeroIsEmpty: true }),
    globalWeightedDecimals: optionalNum(row.global_weighted_rating_score, { zeroIsEmpty: true }) == null
      ? null
      : ratingDecimalPlaces(row.global_weighted_rating_score),
    friends: decodeHtmlEntities(String(row.tagged_friends || '')).trim(),
    toasts: optionalNum(row.total_toasts),
    commentsCount: optionalNum(row.total_comments),
    checkinUrl: String(row.checkin_url || '').trim(),
    beerUrl: String(row.beer_url || '').trim() || (bid ? `https://untappd.com/beer/${bid}` : ''),
    breweryUrl: String(row.brewery_url || '').trim(),
  };
  decodeCheckinEntities(checkin);
  return checkin;
}

function checkinFromAggregate(entry) {
  const brewery = entry.brewery || shortBreweryName(entry.breweryFull || '');
  return {
    id: `legacy-${cacheKey(brewery, entry.beer)}`,
    checkinId: '',
    beer: entry.beer || '',
    brewery,
    breweryFull: entry.breweryFull || brewery,
    style: '',
    abv: null,
    ibu: null,
    comment: '',
    venue: '',
    venueCity: '',
    venueState: '',
    venueCountry: '',
    venueLat: null,
    venueLng: null,
    rating: entry.rating ?? null,
    createdAt: entry.lastHad || '',
    bid: entry.bid || '',
    breweryId: '',
    breweryCountry: '',
    breweryCity: '',
    breweryState: '',
    flavors: '',
    purchaseVenue: '',
    serving: '',
    photoUrl: '',
    globalRating: entry.globalRating ?? null,
    globalWeighted: null,
    friends: '',
    toasts: null,
    commentsCount: null,
    checkinUrl: '',
    beerUrl: entry.beerUrl || (entry.bid ? `https://untappd.com/beer/${entry.bid}` : ''),
    breweryUrl: '',
  };
}

function wishlistItem(bid, beer, breweryFull, listName, beerUrl) {
  const brewery = shortBreweryName(breweryFull || '');
  return {
    bid: bid || '',
    beer: beer || '',
    brewery,
    breweryFull: breweryFull || brewery,
    listName: listName || 'Saved',
    beerUrl: beerUrl || (bid ? `https://untappd.com/beer/${bid}` : ''),
    lists: listName ? [listName] : [],
  };
}

function dedupeWishlist(items) {
  const byKey = new Map();
  for (const item of items) {
    if (!item || (!item.beer && !item.bid)) continue;
    const key = item.bid || cacheKey(item.brewery || item.breweryFull, item.beer);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        ...item,
        lists: [...(item.lists || (item.listName ? [item.listName] : []))],
      });
      continue;
    }
    const name = item.listName;
    if (name && !prev.lists.includes(name)) prev.lists.push(name);
    if (!prev.beer && item.beer) prev.beer = item.beer;
    if (!prev.breweryFull && item.breweryFull) {
      prev.breweryFull = item.breweryFull;
      prev.brewery = item.brewery || shortBreweryName(item.breweryFull);
    }
    if (!prev.beerUrl && item.beerUrl) prev.beerUrl = item.beerUrl;
  }
  return [...byKey.values()];
}

function rebuildBeerIndex(lib) {
  const beers = {};
  const sorted = [...(lib.checkins || [])].sort((a, b) => checkinTime(a) - checkinTime(b));
  for (const checkin of sorted) {
    if (!checkin?.beer) continue;
    const brewery = shortBreweryName(checkin.brewery || checkin.breweryFull || '');
    const key = cacheKey(brewery, checkin.beer);
    const prev = beers[key];
    const bid = checkin.bid || prev?.bid || '';
    beers[key] = {
      beer: checkin.beer,
      brewery,
      breweryFull: checkin.breweryFull || brewery,
      bid,
      beerUrl: checkin.beerUrl || (bid ? `https://untappd.com/beer/${bid}` : '') || prev?.beerUrl || '',
      rating: checkin.rating != null ? checkin.rating : prev?.rating ?? null,
      globalRating: checkin.globalRating != null ? checkin.globalRating : prev?.globalRating ?? null,
      lastHad: checkin.createdAt || prev?.lastHad || null,
      checkins: (prev?.checkins || 0) + 1,
      wishlist: false,
    };
  }
  lib.wishBids = {};
  for (const item of lib.wishlist || []) {
    if (item.bid) lib.wishBids[item.bid] = true;
    if (!item.beer) continue;
    const brewery = shortBreweryName(item.brewery || item.breweryFull || '');
    const key = cacheKey(brewery, item.beer);
    if (beers[key]) beers[key].wishlist = true;
  }
  lib.beers = beers;
  lib.checkinCount = (lib.checkins || []).length;
  rebuildVenueIndex(lib);
  lib.version = 2;
  return lib;
}

function ensureLibraryShape(lib) {
  lib.wishBids = lib.wishBids && typeof lib.wishBids === 'object' ? lib.wishBids : {};
  if (!Array.isArray(lib.wishlist)) lib.wishlist = [];
  if (!Array.isArray(lib.checkins)) {
    lib.checkins = [];
    const carried = [];
    for (const entry of Object.values(lib.beers || {})) {
      if (!entry || !entry.beer) continue;
      const had = (entry.checkins || 0) > 0 || !!entry.lastHad;
      if (had) lib.checkins.push(checkinFromAggregate(entry));
      if (entry.wishlist || !had) {
        carried.push(wishlistItem(
          entry.bid,
          entry.beer,
          entry.breweryFull || entry.brewery,
          'Saved',
          entry.beerUrl
        ));
      }
    }
    lib.wishlist = dedupeWishlist([...lib.wishlist, ...carried]);
    rebuildBeerIndex(lib);
  }
  return lib;
}

/** Saved beers that are not already in the dated check-in log. */
function wishlistOnly(lib) {
  const hadBids = new Set((lib.checkins || []).map((c) => c.bid).filter(Boolean));
  const hadKeys = new Set(
    (lib.checkins || []).map((c) => cacheKey(c.brewery || c.breweryFull, c.beer))
  );
  return (lib.wishlist || []).filter((item) => {
    if (!item || (!item.beer && !item.bid)) return false;
    if (item.bid && hadBids.has(String(item.bid))) return false;
    if (item.beer && hadKeys.has(cacheKey(item.brewery || item.breweryFull, item.beer))) return false;
    return true;
  });
}

function groupCheckinsByMonth(checkins) {
  const sorted = [...(checkins || [])].sort((a, b) => checkinTime(b) - checkinTime(a));
  const groups = [];
  const byKey = new Map();
  for (const checkin of sorted) {
    const key = monthKeyFromCheckin(checkin.createdAt);
    let group = byKey.get(key);
    if (!group) {
      group = { key, checkins: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.checkins.push(checkin);
  }
  return groups;
}

function normalizeVenueKey(name) {
  return normalizeMatchText(name);
}

function summarizeCheckins(checkins) {
  const ratings = (checkins || [])
    .map((c) => Number(c.rating))
    .filter((n) => Number.isFinite(n) && n > 0);
  const avg = ratings.length
    ? ratings.reduce((sum, n) => sum + n, 0) / ratings.length
    : null;
  const beers = new Set((checkins || []).map((c) => cacheKey(c.brewery || c.breweryFull, c.beer)));
  const breweries = new Set(
    (checkins || []).map((c) => normalizeBreweryText(c.brewery || c.breweryFull)).filter(Boolean)
  );
  const venues = new Set(
    (checkins || []).map((c) => normalizeVenueKey(c.venue)).filter(Boolean)
  );
  return {
    count: (checkins || []).length,
    avg,
    beers: beers.size,
    breweries: breweries.size,
    venues: venues.size,
  };
}

function rememberVenueFromCheckin(lib, checkin) {
  if (!checkin?.venue) return;
  lib.venues = lib.venues && typeof lib.venues === 'object' ? lib.venues : {};
  const key = normalizeVenueKey(checkin.venue);
  if (!key) return;
  const brewery = shortBreweryName(checkin.brewery || checkin.breweryFull || '');
  const prev = lib.venues[key] || {
    name: checkin.venue,
    lat: null,
    lng: null,
    city: '',
    state: '',
    breweryCounts: {},
    lastUsed: 0,
  };
  prev.name = checkin.venue || prev.name;
  if (checkin.venueLat != null) prev.lat = checkin.venueLat;
  if (checkin.venueLng != null) prev.lng = checkin.venueLng;
  if (checkin.venueCity) prev.city = checkin.venueCity;
  if (checkin.venueState) prev.state = checkin.venueState;
  if (brewery) {
    const bKey = normalizeBreweryText(brewery);
    prev.breweryCounts[bKey] = (prev.breweryCounts[bKey] || 0) + 1;
    prev.breweryNames = prev.breweryNames || {};
    prev.breweryNames[bKey] = brewery;
  }
  prev.lastUsed = Math.max(prev.lastUsed || 0, checkinTime(checkin) || Date.now());
  lib.venues[key] = prev;
}

function rebuildVenueIndex(lib) {
  lib.venues = {};
  for (const checkin of lib.checkins || []) rememberVenueFromCheckin(lib, checkin);
}

function topBreweryForVenue(venueRecord) {
  if (!venueRecord?.breweryCounts) return '';
  let bestKey = '';
  let bestCount = 0;
  for (const [key, count] of Object.entries(venueRecord.breweryCounts)) {
    if (count > bestCount) {
      bestCount = count;
      bestKey = key;
    }
  }
  if (!bestKey || bestCount < 1) return '';
  return venueRecord.breweryNames?.[bestKey] || bestKey;
}

function findVenueRecord(name, lat, lng) {
  const lib = loadLibrary();
  const venues = Object.values(lib.venues || {});
  const key = normalizeVenueKey(name);
  if (key && lib.venues?.[key]) return lib.venues[key];
  if (lat == null || lng == null) return null;
  let best = null;
  let bestDist = Infinity;
  for (const venue of venues) {
    if (venue.lat == null || venue.lng == null) continue;
    const dist = distanceMeters(lat, lng, venue.lat, venue.lng);
    if (dist < 250 && dist < bestDist) {
      best = venue;
      bestDist = dist;
    }
  }
  return best;
}

function distanceMeters(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const r = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

function fmtDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

function checkinSignature(c) {
  return [
    c.beer, c.breweryFull, c.style, c.abv, c.ibu, c.comment, c.venue,
    c.venueCity, c.venueState, c.rating, c.createdAt, c.bid, c.serving,
    c.globalRating, c.photoUrl, c.purchaseVenue, c.friends,
  ].map((v) => (v == null ? '' : String(v))).join('\u001f');
}

function libraryCheckinMap(lib) {
  const byId = new Map();
  for (const existing of lib.checkins || []) {
    if (existing?.id) byId.set(String(existing.id), existing);
  }
  return byId;
}

function isPlaceholderCheckin(checkin) {
  const id = String(checkin?.id || '');
  const checkinId = String(checkin?.checkinId || '');
  if (/^\d+$/.test(checkinId) || /^\d+$/.test(id)) return false;
  return id.startsWith('legacy-') || id.startsWith('row-');
}

function checkinBeerKey(checkin) {
  const bid = String(checkin?.bid || '').trim();
  if (bid) return `bid:${bid}`;
  const beer = String(checkin?.beer || '').trim();
  if (!beer) return '';
  return cacheKey(checkin.brewery || checkin.breweryFull, beer);
}

function checkinMinuteStamp(checkin) {
  const d = parseCheckinDate(checkin?.createdAt);
  if (d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  const raw = String(checkin?.createdAt || '').trim();
  return raw ? raw.slice(0, 16) : '';
}

function checkinBeerMinuteKey(checkin) {
  const beer = checkinBeerKey(checkin);
  const minute = checkinMinuteStamp(checkin);
  return beer && minute ? `${beer}\u001f${minute}` : '';
}

/**
 * Match an incoming import row to one already saved.
 * Untappd ids win. Placeholder rows from older libraries (legacy-/row-)
 * are reused so a later CSV or profile import does not count the beer twice.
 */
function findImportedCheckin(byId, incoming, { absorbPlaceholder = false } = {}) {
  const id = String(incoming?.id || '').trim();
  const checkinId = String(incoming?.checkinId || '').trim();
  if (id && byId.has(id)) return byId.get(id);
  if (checkinId && byId.has(checkinId)) return byId.get(checkinId);
  for (const existing of byId.values()) {
    if (checkinId && String(existing.checkinId || '') === checkinId) return existing;
    if (id && String(existing.checkinId || '') === id) return existing;
  }

  const minuteKey = checkinBeerMinuteKey(incoming);
  const beerKey = checkinBeerKey(incoming);
  let beerPlaceholder = null;
  for (const existing of byId.values()) {
    if (minuteKey && checkinBeerMinuteKey(existing) === minuteKey) {
      if (isPlaceholderCheckin(existing) || isPlaceholderCheckin(incoming)) return existing;
    }
    if (
      absorbPlaceholder
      && isPlaceholderCheckin(existing)
      && beerKey
      && checkinBeerKey(existing) === beerKey
    ) {
      beerPlaceholder = existing;
    }
  }
  return beerPlaceholder;
}

function storeImportedCheckin(byId, prev, next) {
  if (prev?.id && String(prev.id) !== String(next.id)) byId.delete(String(prev.id));
  byId.set(String(next.id), next);
}

function bumpRatingPrecision(lib, values, { replace = false } = {}) {
  const precision = maxRatingDecimalPlaces(values);
  if (precision == null) return;
  if (replace || !Number.isInteger(lib.ratingPrecision)) lib.ratingPrecision = precision;
  else lib.ratingPrecision = Math.max(lib.ratingPrecision, precision);
}

function finishCheckinImport(lib, byId, brewCounts) {
  lib.checkins = [...byId.values()];
  rebuildBeerIndex(lib);
  lib.importedAt = new Date().toISOString();
  saveLibrary(lib);
  const top = [...brewCounts.values()].sort((a, b) => b.count - a.count).slice(0, 20);
  for (const b of top.reverse()) touchBreweryHistory(b.name);
  migrateBreweryHistory();
  return { beers: Object.keys(lib.beers).length, rows: lib.checkins.length };
}

function importCheckinsCsv(text) {
  const rows = parseCsv(text);
  const lib = loadLibrary();
  const byId = libraryCheckinMap(lib);
  const brewCounts = new Map();
  const seen = new Set();
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  bumpRatingPrecision(lib, rows.map((row) => row.rating_score), { replace: true });
  rows.forEach((row, index) => {
    const checkin = checkinFromCsvRow(row, index);
    if (!checkin || seen.has(checkin.id)) return;
    seen.add(checkin.id);
    const brewKey = normalizeBreweryText(checkin.brewery);
    brewCounts.set(brewKey, {
      name: checkin.brewery,
      count: (brewCounts.get(brewKey)?.count || 0) + 1,
    });
    const prev = findImportedCheckin(byId, checkin, { absorbPlaceholder: true });
    if (!prev) {
      storeImportedCheckin(byId, null, checkin);
      added += 1;
      return;
    }
    const merged = { ...prev, ...checkin, id: checkin.id };
    if (String(prev.id) !== String(merged.id) || checkinSignature(prev) !== checkinSignature(merged)) {
      storeImportedCheckin(byId, prev, merged);
      updated += 1;
    } else {
      unchanged += 1;
    }
  });
  return {
    ...finishCheckinImport(lib, byId, brewCounts),
    added,
    updated,
    unchanged,
  };
}

function parseCapturedWhen(raw) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 19).replace('T', ' ');
  const d = new Date(s);
  if (!s || Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function cleanCaptureText(value) {
  return decodeHtmlEntities(String(value || '')).replace(/\s+/g, ' ').trim();
}

/** Check-ins from an Untappd profile activity page (public HTML or a saved copy). */
function checkinsFromActivityHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const out = [];
  doc.querySelectorAll('.item[data-checkin-id]').forEach((item) => {
    const id = item.getAttribute('data-checkin-id');
    const links = [...item.querySelectorAll('.checkin p.text a')];
    const beer = links.find((a) => String(a.getAttribute('href') || '').startsWith('/b/'));
    if (!id || !beer) return;
    const brew = links.find((a) => {
      const href = a.getAttribute('href') || '';
      return href && !href.startsWith('/b/') && !href.startsWith('/user/') && !href.startsWith('/v/');
    });
    const venue = links.find((a) => String(a.getAttribute('href') || '').startsWith('/v/'));
    const caps = item.querySelector('.caps');
    const ratingRaw = caps?.getAttribute('data-rating');
    const rating = ratingRaw == null || ratingRaw === '' ? null : Number(ratingRaw);
    const when = item.querySelector('a.time');
    const href = beer.getAttribute('href') || '';
    const bid = (href.match(/\/(\d+)\/?$/) || [])[1] || '';
    out.push({
      id,
      beer: cleanCaptureText(beer.textContent),
      brewery: brew ? cleanCaptureText(brew.textContent) : '',
      venue: venue ? cleanCaptureText(venue.textContent) : '',
      rating: Number.isFinite(rating) ? rating : null,
      ratingRaw: Number.isFinite(rating) ? String(ratingRaw) : '',
      createdAt: when?.getAttribute('data-gregtime') || '',
      bid,
      beerUrl: href ? `https://untappd.com${href.split('?')[0]}` : '',
      comment: cleanCaptureText(item.querySelector('.comment-text')?.textContent),
      serving: cleanCaptureText(item.querySelector('.serving span')?.textContent),
      purchaseVenue: cleanCaptureText(item.querySelector('.purchased')?.textContent)
        .replace(/^Purchased at\s+/i, ''),
      checkinUrl: `https://untappd.com/c/${id}`,
    });
  });
  return out;
}

function checkinFromCapture(item) {
  const beer = cleanCaptureText(item?.beer);
  const breweryFull = cleanCaptureText(item?.brewery || item?.breweryFull);
  const id = String(item?.id || item?.checkinId || '').trim();
  if (!beer || !id) return null;
  const bid = String(item?.bid || '').trim();
  const ratingSource = item?.ratingRaw != null && item.ratingRaw !== ''
    ? item.ratingRaw
    : item?.rating;
  const rating = ratingSource == null || ratingSource === ''
    ? null
    : optionalNum(ratingSource, { zeroIsEmpty: true });
  return {
    id,
    checkinId: id,
    beer,
    brewery: shortBreweryName(breweryFull) || breweryFull,
    breweryFull: breweryFull || shortBreweryName(breweryFull),
    comment: cleanCaptureText(item.comment),
    venue: cleanCaptureText(item.venue),
    rating,
    ratingDecimals: rating == null ? null : ratingDecimalPlaces(ratingSource),
    createdAt: parseCapturedWhen(item.createdAt),
    bid,
    serving: cleanCaptureText(item.serving),
    beerUrl: String(item.beerUrl || '').trim() || (bid ? `https://untappd.com/beer/${bid}` : ''),
    checkinUrl: String(item.checkinUrl || '').trim() || `https://untappd.com/c/${id}`,
    purchaseVenue: cleanCaptureText(item.purchaseVenue)
      .replace(/^Purchased at\s+/i, ''),
  };
}

const CAPTURE_FIELDS = [
  'beer', 'brewery', 'breweryFull', 'comment', 'venue', 'rating', 'ratingDecimals', 'createdAt',
  'bid', 'serving', 'beerUrl', 'checkinUrl', 'purchaseVenue',
];

function mergeCapturedCheckin(prev, next) {
  const merged = { ...prev };
  for (const key of CAPTURE_FIELDS) {
    const value = next[key];
    if (value == null || value === '') continue;
    merged[key] = value;
  }
  merged.id = prev.id;
  return merged;
}

function captureItemsFromText(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  if (raw.startsWith('{') || raw.startsWith('[')) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error('That paste is not valid check-in data.');
    }
    const list = Array.isArray(data) ? data : (data.checkins || data.items || []);
    if (!Array.isArray(list)) throw new Error('That paste has no check-ins.');
    return list;
  }
  if (/data-checkin-id/i.test(raw)) return checkinsFromActivityHtml(raw);
  throw new Error('Paste the copied check-ins, or import a check-ins CSV.');
}

function blankCheckinShell(next) {
  return {
    style: '',
    abv: null,
    ibu: null,
    venueCity: '',
    venueState: '',
    venueCountry: '',
    venueLat: null,
    venueLng: null,
    breweryId: '',
    breweryCountry: '',
    breweryCity: '',
    breweryState: '',
    flavors: '',
    photoUrl: '',
    globalRating: null,
    globalWeighted: null,
    friends: '',
    toasts: null,
    commentsCount: null,
    breweryUrl: '',
    ...next,
  };
}

/** Merge check-ins copied from an Untappd profile page. Partial fields do not wipe CSV data. */
function importCapturedCheckins(text) {
  const items = captureItemsFromText(text);
  const lib = loadLibrary();
  const byId = libraryCheckinMap(lib);
  const brewCounts = new Map();
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  bumpRatingPrecision(lib, items.map((item) => item?.ratingRaw ?? item?.rating));
  for (const item of items) {
    const next = checkinFromCapture(item);
    if (!next) continue;
    const brewKey = normalizeBreweryText(next.brewery || next.breweryFull);
    if (brewKey) {
      brewCounts.set(brewKey, {
        name: next.brewery || next.breweryFull,
        count: (brewCounts.get(brewKey)?.count || 0) + 1,
      });
    }
    const prev = findImportedCheckin(byId, next);
    if (!prev) {
      storeImportedCheckin(byId, null, blankCheckinShell(next));
      added += 1;
      continue;
    }
    const merged = mergeCapturedCheckin(prev, next);
    if (isPlaceholderCheckin(prev) && next.id) merged.id = next.id;
    if (String(prev.id) !== String(merged.id) || checkinSignature(merged) !== checkinSignature(prev)) {
      storeImportedCheckin(byId, prev, merged);
      updated += 1;
    } else {
      unchanged += 1;
    }
  }
  if (!added && !updated && !unchanged) throw new Error('No check-ins found in that paste.');
  return {
    ...finishCheckinImport(lib, byId, brewCounts),
    added,
    updated,
    unchanged,
  };
}

function untappdCaptureBookmarklet() {
  const source = String.raw`(function(){function t(el){return ((el&&el.textContent)||'').replace(/\s+/g,' ').trim();}var out=[];document.querySelectorAll('.item[data-checkin-id]').forEach(function(item){var id=item.getAttribute('data-checkin-id');var links=[].slice.call(item.querySelectorAll('.checkin p.text a'));var beer=null,brew=null,venue=null;links.forEach(function(a){var h=a.getAttribute('href')||'';if(!beer&&h.indexOf('/b/')===0)beer=a;else if(!venue&&h.indexOf('/v/')===0)venue=a;else if(!brew&&h&&h.indexOf('/user/')!==0&&h.indexOf('/b/')!==0)brew=a;});if(!id||!beer)return;var caps=item.querySelector('.caps');var ratingRaw=caps?(caps.getAttribute('data-rating')||''):'';var rating=ratingRaw!==''?Number(ratingRaw):null;var when=item.querySelector('a.time');var href=beer.getAttribute('href')||'';var bid=(href.match(/\/(\d+)\/?$/)||[])[1]||'';out.push({id:id,beer:t(beer),brewery:brew?t(brew):'',venue:venue?t(venue):'',rating:isFinite(rating)?rating:null,ratingRaw:isFinite(rating)?ratingRaw:'',createdAt:when?(when.getAttribute('data-gregtime')||''):'',bid:bid,beerUrl:href?('https://untappd.com'+href.split('?')[0]):'',comment:t(item.querySelector('.comment-text')),serving:t(item.querySelector('.serving span')),checkinUrl:'https://untappd.com/c/'+id});});var payload=JSON.stringify({tappdInCapture:1,checkins:out});var msg=out.length?('Copied '+out.length+' check-in'+(out.length===1?'':'s')+'. Back in Tappd In, tap Paste check-ins.'):'No check-ins on this page. Open your Untappd profile while signed in, scroll to load more, then try again.';function finish(){alert(msg);}if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(payload).then(finish).catch(function(){prompt('Copy this into Tappd In',payload);});}else{prompt('Copy this into Tappd In',payload);}})();`;
  return `javascript:${source}`;
}

function describeCheckinImport(r) {
  if (!r) return '';
  if (!r.added && !r.updated) {
    const n = r.unchanged || 0;
    return n ? `${n} check-in${n === 1 ? '' : 's'} already saved` : '';
  }
  const bits = [];
  if (r.added) bits.push(`${r.added} new`);
  if (r.updated) bits.push(`${r.updated} updated`);
  if (r.unchanged) bits.push(`${r.unchanged} already saved`);
  return `Check-ins: ${bits.join(', ')}`;
}

function importAccountJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Account file is not valid JSON.');
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.custom_lists)) {
    throw new Error('This JSON has no Untappd lists. Check-ins live in the CSV.');
  }
  const lib = loadLibrary();
  const items = [];
  for (const list of data.custom_lists) {
    if (!list || !Array.isArray(list.items)) continue;
    const listName = String(list.name || list.list_name || 'Saved').trim() || 'Saved';
    for (const item of list.items) {
      if (item.item_type && item.item_type !== 'beer') continue;
      const bid = String(item.item_id || item.bid || '').trim();
      const beer = String(item.beer_name || '').trim();
      const breweryFull = String(item.beer_brewery_name || item.brewery_name || '').trim();
      if (!bid && !beer) continue;
      items.push(wishlistItem(
        bid,
        beer,
        breweryFull,
        listName,
        bid ? `https://untappd.com/beer/${bid}` : ''
      ));
    }
  }
  lib.wishlist = dedupeWishlist(items);
  rebuildBeerIndex(lib);
  lib.importedAt = new Date().toISOString();
  saveLibrary(lib);
  return { wish: lib.wishlist.length };
}

function librarySummaryText() {
  const lib = loadLibrary();
  const n = (lib.checkins || []).length;
  const saved = wishlistOnly(lib).length;
  if (!n && !saved) return 'No check-ins imported yet.';
  const when = lib.importedAt ? new Date(lib.importedAt).toLocaleDateString() : '';
  const bits = [];
  if (n) bits.push(`${n} check-in${n === 1 ? '' : 's'}`);
  if (saved) bits.push(`${saved} saved`);
  return bits.join(' · ') + (when ? ` · imported ${when}` : '');
}

function loadSession() {
  const s = loadJson(SESSION_KEY, { groups: [] });
  return { groups: Array.isArray(s.groups) ? s.groups : [] };
}

function saveSession(session) {
  saveJson(SESSION_KEY, { groups: session.groups || [] });
}

function clearSessionKeepCache() {
  saveSession({ groups: [] });
}

// --- Resolve ---

async function fetchUntappdSearchHits(query) {
  const q = String(query || '').trim();
  if (!q) return { hits: [], nbHits: 0 };
  const endpoint = `https://${UNTAPPD_ALGOLIA.appId}-dsn.algolia.net/1/indexes/${UNTAPPD_ALGOLIA.index}/query`;
  const params = new URLSearchParams({ query: q, hitsPerPage: '8' });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'X-Algolia-Application-Id': UNTAPPD_ALGOLIA.appId,
        'X-Algolia-API-Key': UNTAPPD_ALGOLIA.searchKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ params: params.toString() }),
      signal: ctrl.signal,
    });
    if (!res.ok) return { hits: [], nbHits: 0, failed: true };
    const data = await res.json();
    return {
      hits: Array.isArray(data.hits) ? data.hits : [],
      nbHits: Number(data.nbHits) || 0,
    };
  } catch {
    return { hits: [], nbHits: 0, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

/** Run the same query as the Search Untappd link, then score the hits. */
async function searchUntappdIndex(brewery, beer) {
  const primary = [brewery, beer].map((s) => String(s || '').trim()).filter(Boolean).join(' ');
  const first = await fetchUntappdSearchHits(primary);
  let body = buildUntappdSearchResolution(
    brewery,
    beer,
    first.hits,
    first.failed ? null : first.nbHits
  );
  if (!body.confident && !(body.candidates || []).length && !first.failed) {
    const beerOnly = String(beer || '').trim();
    if (beerOnly && beerOnly.toLowerCase() !== primary.toLowerCase()) {
      const second = await fetchUntappdSearchHits(beerOnly);
      const alt = buildUntappdSearchResolution(brewery, beer, second.hits, second.nbHits);
      if (alt.confident || (alt.candidates || []).length) body = alt;
    }
  }
  if (first.failed && body.meta) body.meta.untappdSearchHits = null;
  return body;
}

function mergeDirectAndWorker(direct, worker) {
  if (!direct) return worker || { confident: false, best: null, candidates: [] };
  if (!worker) return direct;
  const byId = new Map();
  const add = (c) => {
    if (!c?.url) return;
    const key = c.id || c.url;
    const prev = byId.get(key);
    if (!prev || (c.score || 0) > (prev.score || 0)) byId.set(key, c);
  };
  for (const c of direct.candidates || []) add(c);
  for (const c of worker.candidates || []) add(c);
  add(direct.best);
  add(worker.best);
  const candidates = [...byId.values()]
    .sort((a, b) => (b.score || 0) - (a.score || 0) || String(a.slug || '').length - String(b.slug || '').length)
    .slice(0, 5);
  const workerWins = !!(worker.confident && worker.best?.url);
  const best = workerWins ? worker.best : (direct.best || worker.best || candidates[0] || null);
  return {
    ...worker,
    best,
    candidates: candidates.length ? candidates : (worker.candidates || direct.candidates || []),
    confident: workerWins || !!direct.confident,
    source: workerWins ? (worker.source || 'search') : (direct.source || 'untappd_search'),
    untappdSearchUrl: direct.untappdSearchUrl || worker.untappdSearchUrl,
    meta: {
      ...(worker.meta || {}),
      untappdSearchHits: direct.meta?.untappdSearchHits ?? worker.meta?.untappdSearchHits,
      untappdSearchMatched: direct.meta?.untappdSearchMatched ?? worker.meta?.untappdSearchMatched,
    },
  };
}

function cacheResolved(brewery, beer, result) {
  if (!result?.confident || !result.best?.url) return;
  putCacheResolve(brewery, beer, {
    url: result.best.url,
    id: result.best.id,
    title: result.best.title || beer,
    source: result.source || 'search',
  });
}

async function resolveBeer(brewery, beer, settings, opts = {}) {
  const cached = opts.bypassCache ? null : getCachedResolve(brewery, beer);
  if (cached) {
    return {
      fromCache: true,
      best: {
        url: cached.url,
        id: cached.id,
        slug: cached.slug,
        title: cached.title || beer,
        score: 1,
      },
      candidates: [],
      confident: true,
      untappdSearchUrl: untappdSearchWebUrl(brewery, beer),
      source: cached.source || 'search',
    };
  }

  const direct = await searchUntappdIndex(brewery, beer);
  if (direct.confident && direct.best?.url) {
    cacheResolved(brewery, beer, direct);
    return { fromCache: false, ...direct };
  }

  const base = settings.resolveUrl || DEFAULT_RESOLVE_URL;
  const endpoint = new URL(base);
  endpoint.searchParams.set('brewery', brewery);
  endpoint.searchParams.set('beer', beer);

  let data;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    let res;
    try {
      res = await fetch(endpoint.href, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 429) throw new Error('Rate limit — wait a minute and try again.');
      throw new Error(`Resolve failed (${res.status})${body ? `: ${body.slice(0, 100)}` : ''}`);
    }
    data = await res.json();
  } catch (err) {
    if (direct.best || (direct.candidates || []).length) {
      return { fromCache: false, ...direct };
    }
    throw err;
  }

  const merged = mergeDirectAndWorker(direct, data);
  cacheResolved(brewery, beer, merged);
  return { fromCache: false, ...merged, source: merged.source || 'search' };
}

async function resolveBeerBatch(items, settings) {
  const pending = [];
  const cachedResults = [];
  for (const it of items) {
    const cached = getCachedResolve(it.brewery, it.beer);
    if (cached) {
      cachedResults.push({
        brewery: it.brewery,
        beer: it.beer,
        fromCache: true,
        best: {
          url: cached.url,
          id: cached.id,
          slug: cached.slug,
          title: cached.title || it.beer,
          score: 1,
        },
        candidates: [],
        confident: true,
        untappdSearchUrl: untappdSearchWebUrl(it.brewery, it.beer),
        source: cached.source || 'cache',
      });
    } else {
      pending.push(it);
    }
  }

  if (!pending.length) {
    return { results: cachedResults, providerCalls: 0, fromCacheOnly: true };
  }

  const directHits = await Promise.all(pending.map(async (it) => {
    const direct = await searchUntappdIndex(it.brewery, it.beer);
    if (direct.confident && direct.best?.url) cacheResolved(it.brewery, it.beer, direct);
    return { it, direct };
  }));
  const linkedDirect = [];
  const still = [];
  for (const row of directHits) {
    if (row.direct.confident && row.direct.best?.url) {
      linkedDirect.push({ ...row.it, ...row.direct, fromCache: false });
    } else {
      still.push(row);
    }
  }

  if (!still.length) {
    return {
      results: [...cachedResults, ...linkedDirect],
      providerCalls: 0,
      fromCacheOnly: false,
    };
  }

  const batchUrl = (settings.resolveUrl || DEFAULT_RESOLVE_URL).replace(/\/resolve\/?$/, '/resolve-batch');
  const endpoint = batchUrl.includes('resolve-batch') ? batchUrl : DEFAULT_BATCH_URL;

  let data;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: still.map((row) => row.it) }),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 429) throw new Error('Rate limit — wait a minute and try again.');
      throw new Error(`Resolve failed (${res.status})${body ? `: ${body.slice(0, 100)}` : ''}`);
    }
    data = await res.json();
  } catch (err) {
    const fallback = still.map((row) => ({ ...row.it, ...row.direct, fromCache: false }));
    if (fallback.some((row) => row.best || (row.candidates || []).length)) {
      return {
        results: [...cachedResults, ...linkedDirect, ...fallback],
        providerCalls: 0,
      };
    }
    throw err;
  }

  const remote = Array.isArray(data.results) ? data.results : [];
  const remoteByKey = new Map(
    remote.map((r) => [`${normalizeBreweryText(r.brewery)}|${normalizeMatchText(r.beer)}`, r])
  );
  const mergedRemote = still.map((row) => {
    const key = `${normalizeBreweryText(row.it.brewery)}|${normalizeMatchText(row.it.beer)}`;
    const worker = remoteByKey.get(key) || { confident: false, best: null, candidates: [] };
    const merged = mergeDirectAndWorker(row.direct, worker);
    cacheResolved(row.it.brewery, row.it.beer, merged);
    return {
      ...row.it,
      ...merged,
      fromCache: false,
      source: merged.source || 'search',
    };
  });
  return {
    results: [...cachedResults, ...linkedDirect, ...mergedRemote],
    providerCalls: data.providerCalls || 0,
  };
}


window.TappdIn = {
  APP_VERSION,
  parseBeerUrl,
  parseUntappdBeerUrl,
  decodeHtmlEntities,
  normalizeMatchText,
  cacheKey,
  scoreCandidate,
  isConfident,
  getCachedResolve,
  putCacheResolve,
  loadCache,
  saveCache,
  clearSessionKeepCache,
  clearResolveCache,
  untappdSearchWebUrl,
  untappdSearchHref,
  openUntappdSearch,
  beerOpenHref,
  openUntappdBeer,
  breweryFullFromInput,
  resolveBreweryQuery,
  sortBreweryBrowseList,
  applyDetailBreweryChange,
  resolveBeer,
  resolveBeerBatch,
  slugSeriesBase,
  cleanUntappdTitle,
  parseTitleParts,
  displayBeerName,
  candidateLabel,
  listDisplayCandidates,
  rowSourceBadge,
  rowKind,
  shortBreweryName,
  normalizeBreweryText,
  parseCsv,
  importCheckinsCsv,
  importCapturedCheckins,
  checkinsFromActivityHtml,
  untappdCaptureBookmarklet,
  describeCheckinImport,
  untappdUsername,
  buildUntappdSearchResolution,
  searchNoteText,
  importAccountJson,
  libraryLookup,
  breweryStats,
  beerMatchState,
  groupCheckinsByMonth,
  migrateBreweryHistory,
  DEFAULT_RESOLVE_URL,
  DEFAULT_BATCH_URL,
  BEER_URL_RE,
};


// --- Candidate / series helpers (exported on TappdIn) ---

function slugSeriesBase(slug) {
  return String(slug || '').toLowerCase().replace(/-\d+$/, '');
}

function cleanUntappdTitle(title) {
  let t = String(title || '').trim();
  if (!t) return '';
  t = t.replace(/\s*[|·•]\s*Photos?\b/gi, '');
  t = t.replace(/\s*[|·•]\s*Untappd\b/gi, '');
  t = t.replace(/\s+on\s+Untappd\s*$/i, '');
  return t.replace(/\s{2,}/g, ' ').trim();
}

function parseTitleParts(title) {
  const t = cleanUntappdTitle(title);
  if (t.includes(' - ')) {
    const beer = t.split(' - ')[0].trim();
    let brewery = t.slice(t.indexOf(' - ') + 3).trim();
    brewery = brewery.replace(/\s*[|·•].*$/, '').replace(/\s*-\s*Untappd\s*$/i, '').trim();
    return { beer, brewery };
  }
  return { beer: t, brewery: '' };
}

function displayBeerName(rowOrTitle, fallback = '') {
  if (rowOrTitle && typeof rowOrTitle === 'object') {
    const parts = parseTitleParts(rowOrTitle.title || '');
    return parts.beer || rowOrTitle.beer || fallback || 'Beer';
  }
  const parts = parseTitleParts(rowOrTitle);
  return parts.beer || fallback || String(rowOrTitle || 'Beer');
}

function candidateLabel(c) {
  const parts = parseTitleParts(c.title || '');
  const beer = parts.beer || displayBeerName(c.slug?.replace(/-/g, ' ') || '', 'Beer');
  const scorePct = typeof c.score === 'number' ? ` · ${Math.round(Math.min(c.score, 1.35) / 1.35 * 100)}%` : '';
  if (parts.brewery) return `${beer} · ${parts.brewery}${scorePct}`;
  return `${beer}${scorePct}`;
}

/** Prefer numbered series picker when ≥2 share a trailing-number base; else top 3 non-zero. */
function listDisplayCandidates(candidates) {
  const nonzero = (candidates || []).filter((c) => c && c.url && (c.score || 0) > 0);
  if (!nonzero.length) return { mode: 'none', items: [] };

  const withNum = nonzero.filter((c) => /-\d+$/.test(c.slug || ''));
  const byBase = new Map();
  for (const c of withNum) {
    const base = slugSeriesBase(c.slug);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(c);
  }
  let series = null;
  for (const group of byBase.values()) {
    if (group.length >= 2 && (!series || group.length > series.length)) series = group;
  }
  if (series) {
    series = series.slice().sort((a, b) => String(a.slug).localeCompare(String(b.slug)));
    return { mode: 'series', items: series.slice(0, 5) };
  }
  return {
    mode: 'top',
    items: nonzero.slice().sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 3),
  };
}

function rowSourceBadge(row) {
  if (!row || (row.status || '') === 'pending' || row.status === 'loading') return '';
  if (row.source === 'export') return 'export';
  if (row.fromCache || row.source === 'cache') return 'saved';
  if (row.source === 'picked' || row.source === 'manual' || row.source === 'search') return 'searched';
  return row.confident ? 'searched' : '';
}

// --- DOM ---

const settingsToggle = document.getElementById('settings-toggle');
const settingsPanel = document.getElementById('settings-panel');
const openInAppInput = document.getElementById('open-in-app');
const saveSettingsBtn = document.getElementById('save-settings-btn');
const clearCacheBtn = document.getElementById('clear-cache-btn');
const clearSessionBtn = document.getElementById('clear-session-btn');
const settingsStatus = document.getElementById('settings-status');
const breweryField = document.getElementById('brewery-field');
const breweryFieldWrap = document.getElementById('brewery-field-wrap');
const breweryChipRow = document.getElementById('brewery-chip-row');
const breweryChip = document.getElementById('brewery-chip');
const brewerySuggest = document.getElementById('brewery-suggest');
const brewerySuggestChips = document.getElementById('brewery-suggest-chips');
const breweryShelf = document.getElementById('brewery-shelf');
const breweryShelfToggle = document.getElementById('brewery-shelf-toggle');
const breweryShelfSummary = document.getElementById('brewery-shelf-summary');
const breweryShelfPanel = document.getElementById('brewery-shelf-panel');
const breweryShelfList = document.getElementById('brewery-shelf-list');
const beerField = document.getElementById('beer-field');
const beerMatchHint = document.getElementById('beer-match-hint');
const beerSuggest = document.getElementById('beer-suggest');
const beerSuggestChips = document.getElementById('beer-suggest-chips');
/** Brewery shelf open state while a brewery chip is selected. */
let breweryShelfOpen = false;
const pageLog = document.getElementById('page-log');
const pageTrends = document.getElementById('page-trends');
const pageBreweries = document.getElementById('page-breweries');
const navLog = document.getElementById('nav-log');
const navBreweries = document.getElementById('nav-breweries');
const navTrends = document.getElementById('nav-trends');
const breweryBrowseListWrap = document.getElementById('brewery-browse-list-wrap');
const breweryBrowseCount = document.getElementById('brewery-browse-count');
const breweriesEmpty = document.getElementById('breweries-empty');
const breweryBrowseFilterInput = document.getElementById('brewery-browse-filter');
const breweriesFilterEmpty = document.getElementById('breweries-filter-empty');
const breweryBrowseList = document.getElementById('brewery-browse-list');
const breweryBrowseDetail = document.getElementById('brewery-browse-detail');
const breweryBrowseBack = document.getElementById('brewery-browse-back');
const breweryBrowseQueue = document.getElementById('brewery-browse-queue');
const breweryBrowseName = document.getElementById('brewery-browse-name');
const breweryBrowseStats = document.getElementById('brewery-browse-stats');
const breweryBrowseBeers = document.getElementById('brewery-browse-beers');
const trendsEmpty = document.getElementById('trends-empty');
const trendsContent = document.getElementById('trends-content');
const chartCheckinsEl = document.getElementById('chart-checkins');
const chartCheckinsAvgEl = document.getElementById('chart-checkins-avg');
const chartCheckinsBodyEl = document.getElementById('chart-checkins-body');
const chartRatingEl = document.getElementById('chart-rating');
const chartRatingAvgEl = document.getElementById('chart-rating-avg');
const chartRatingBodyEl = document.getElementById('chart-rating-body');
const chartBeersEl = document.getElementById('chart-beers');
const chartBeersAvgEl = document.getElementById('chart-beers-avg');
const chartBeersBodyEl = document.getElementById('chart-beers-body');
const chartBreweriesEl = document.getElementById('chart-breweries');
const chartBreweriesAvgEl = document.getElementById('chart-breweries-avg');
const chartBreweriesBodyEl = document.getElementById('chart-breweries-body');
const chartVenuesEl = document.getElementById('chart-venues');
const chartVenuesAvgEl = document.getElementById('chart-venues-avg');
const chartVenuesBodyEl = document.getElementById('chart-venues-body');
const addBeerBtn = document.getElementById('add-beer-btn');
const findLinksBtn = document.getElementById('find-links-btn');
const newBrewerBtn = document.getElementById('new-brewer-btn');
const entryStatus = document.getElementById('entry-status');
const entryCard = document.getElementById('entry-card');
const sessionPanel = document.getElementById('session-panel');
const sessionGroups = document.getElementById('session-groups');
const findStatsEl = document.getElementById('find-stats');
const appVersionEl = document.getElementById('app-version');
const updatedBadge = document.getElementById('updated-badge');
const whatsNew = document.getElementById('whats-new');
const beerDetail = document.getElementById('beer-detail');
const detailBannerText = document.getElementById('detail-banner-text');
const detailDoneBtn = document.getElementById('detail-done-btn');
const detailBeer = document.getElementById('detail-beer');
const detailBrewery = document.getElementById('detail-brewery');
const detailHadLine = document.getElementById('detail-had-line');
const detailStatusLine = document.getElementById('detail-status-line');
const detailCandidates = document.getElementById('detail-candidates');
const detailFixWrap = document.getElementById('detail-fix-wrap');
const detailFixUrl = document.getElementById('detail-fix-url');
const detailFixSave = document.getElementById('detail-fix-save');
const detailOpen = document.getElementById('detail-open');
const detailSearch = document.getElementById('detail-search');
const detailRetryBtn = document.getElementById('detail-retry-btn');
const detailFixBtn = document.getElementById('detail-fix-btn');
const detailRemoveBtn = document.getElementById('detail-remove-btn');
const detailStatus = document.getElementById('detail-status');
const importExportBtn = document.getElementById('import-export-btn');
const importExportInput = document.getElementById('import-export-input');
const openUntappdProfileBtn = document.getElementById('open-untappd-profile-btn');
const copyCaptureBtn = document.getElementById('copy-capture-btn');
const pasteCheckinsBtn = document.getElementById('paste-checkins-btn');
const capturePaste = document.getElementById('capture-paste');
const untappdUserInput = document.getElementById('untappd-user');
const syncCheckinsBtn = document.getElementById('sync-checkins-btn');
const libraryStatus = document.getElementById('library-status');
const hadPanel = document.getElementById('had-panel');
const hadCount = document.getElementById('had-count');
const hadSummary = document.getElementById('had-summary');
const hadList = document.getElementById('had-list');
const checkinEditor = document.getElementById('checkin-editor');
const checkinBannerText = document.getElementById('checkin-banner-text');
const checkinDoneBtn = document.getElementById('checkin-done-btn');
const checkinAdvancedToggle = document.getElementById('checkin-advanced-toggle');
const checkinAdvanced = document.getElementById('checkin-advanced');
const checkinIdField = document.getElementById('checkin-id-field');
const checkinStyle = document.getElementById('checkin-style');
const checkinAbv = document.getElementById('checkin-abv');
const checkinIbu = document.getElementById('checkin-ibu');
const checkinBid = document.getElementById('checkin-bid');
const checkinBreweryId = document.getElementById('checkin-brewery-id');
const checkinCity = document.getElementById('checkin-city');
const checkinState = document.getElementById('checkin-state');
const checkinPurchase = document.getElementById('checkin-purchase');
const checkinLat = document.getElementById('checkin-lat');
const checkinLng = document.getElementById('checkin-lng');
const checkinFacts = document.getElementById('checkin-facts');
const checkinWhen = document.getElementById('checkin-when');
const checkinBeer = document.getElementById('checkin-beer');
const checkinBrewery = document.getElementById('checkin-brewery');
const checkinRating = document.getElementById('checkin-rating');
const checkinServing = document.getElementById('checkin-serving');
const checkinVenue = document.getElementById('checkin-venue');
const checkinLocateBtn = document.getElementById('checkin-locate-btn');
const checkinLocationStatus = document.getElementById('checkin-location-status');
const checkinNearbyVenues = document.getElementById('checkin-nearby-venues');
const checkinNote = document.getElementById('checkin-note');
const checkinDeleteBtn = document.getElementById('checkin-delete-btn');

const SERVING_OPTIONS = ['Draft', 'Can', 'Bottle', 'Taster', 'Crowler', 'Growler', 'Cask', 'Nitro'];
/** Month keys the user has opened or closed. Missing → newest month open. */
const hadMonthOpen = new Map();
let editingCheckinId = null;

let session = loadSession();
let activeBrewery = '';
let activeBreweryFull = '';
let lastFindStats = null;
/** @type {{ gid: string, bidx: number } | null} */
let editingDetail = null;

function setHint(el, msg, kind) {
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
  el.classList.toggle('hint-error', kind === 'error');
  el.classList.toggle('hint-ok', kind === 'ok');
}

function breweryCatalog() {
  const byKey = new Map();
  const push = (name, count = 1) => {
    const short = shortBreweryName(name);
    if (!short) return;
    const key = normalizeBreweryText(short);
    const prev = byKey.get(key);
    if (!prev) byKey.set(key, { name: short, count });
    else {
      prev.count += count;
      if (short.length < prev.name.length) prev.name = short;
    }
  };
  for (const h of loadBreweryHistory()) push(h.name, h.count || 1);
  const lib = loadLibrary();
  for (const checkin of lib.checkins || []) push(checkin.brewery || checkin.breweryFull, 1);
  for (const entry of Object.values(lib.beers || {})) push(entry.brewery || entry.breweryFull, entry.checkins || 1);
  return [...byKey.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function beerCatalog(breweryFilter = '') {
  const brewKey = breweryFilter ? normalizeBreweryText(breweryFilter) : '';
  const byKey = new Map();
  for (const checkin of loadLibrary().checkins || []) {
    const brewery = shortBreweryName(checkin.brewery || checkin.breweryFull || '');
    if (brewKey && normalizeBreweryText(brewery) !== brewKey) continue;
    const beer = String(checkin.beer || '').trim();
    if (!beer) continue;
    const key = cacheKey(brewery, beer);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        beer,
        brewery,
        count: 1,
        lastHad: checkin.createdAt || '',
        rating: checkin.rating ?? null,
      });
    } else {
      prev.count += 1;
      if (checkinTime(checkin) >= checkinTime({ createdAt: prev.lastHad })) {
        prev.lastHad = checkin.createdAt || prev.lastHad;
        if (checkin.rating != null) prev.rating = checkin.rating;
      }
    }
  }
  return [...byKey.values()].sort((a, b) => (
    checkinTime({ createdAt: b.lastHad }) - checkinTime({ createdAt: a.lastHad })
    || b.count - a.count
    || a.beer.localeCompare(b.beer)
  ));
}

/** Unique beers for a brewery + avg of those beers' ratings (not re-weighted by check-ins). */
function breweryStats(brewery) {
  const name = shortBreweryName(brewery || '');
  const brewKey = normalizeBreweryText(name);
  if (!brewKey) {
    return { name: '', checkins: 0, beers: [], beerCount: 0, avg: null, ratedCount: 0 };
  }
  const byBeer = new Map();
  let checkinCount = 0;
  for (const checkin of loadLibrary().checkins || []) {
    if (normalizeBreweryText(checkin.brewery || checkin.breweryFull) !== brewKey) continue;
    checkinCount += 1;
    const beer = String(checkin.beer || '').trim();
    if (!beer) continue;
    const key = normalizeMatchText(beer);
    const prev = byBeer.get(key);
    if (!prev) {
      byBeer.set(key, {
        beer,
        brewery: name,
        rating: checkin.rating ?? null,
        lastHad: checkin.createdAt || '',
        checkins: 1,
      });
    } else {
      prev.checkins += 1;
      if (checkinTime(checkin) >= checkinTime({ createdAt: prev.lastHad })) {
        prev.lastHad = checkin.createdAt || prev.lastHad;
        if (checkin.rating != null) prev.rating = checkin.rating;
      }
    }
  }
  const beers = [...byBeer.values()].sort((a, b) => (
    checkinTime({ createdAt: b.lastHad }) - checkinTime({ createdAt: a.lastHad })
    || a.beer.localeCompare(b.beer)
  ));
  const rated = beers
    .map((b) => Number(b.rating))
    .filter((n) => Number.isFinite(n) && n > 0);
  const avg = rated.length
    ? rated.reduce((sum, n) => sum + n, 0) / rated.length
    : null;
  return {
    name,
    checkins: checkinCount,
    beers,
    beerCount: beers.length,
    avg,
    ratedCount: rated.length,
  };
}

function beerMatchState(brewery, beer) {
  const brew = shortBreweryName(brewery || '');
  const name = String(beer || '').trim();
  if (!name) return { kind: 'empty' };
  const hit = libraryLookup(brew, name);
  const had = hit && ((hit.checkins || 0) > 0 || !!hit.lastHad);
  if (!had) return { kind: 'new', brewery: brew, beer: name };
  const stats = breweryStats(hit.brewery || brew);
  return {
    kind: 'had',
    brewery: hit.brewery || brew,
    beer: hit.beer || name,
    rating: hit.rating ?? null,
    breweryAvg: stats.avg,
    breweryBeers: stats.beerCount,
  };
}

function filterCatalog(items, query, getText) {
  const q = normalizeMatchText(query);
  if (!q) return [];
  return items.filter((item) => {
    const text = normalizeMatchText(getText(item));
    return text.startsWith(q) || text.includes(` ${q}`) || text.includes(q);
  });
}

function shouldShowSuggest(query, matches) {
  const q = String(query || '').trim();
  if (!matches.length) return false;
  if (q.length >= 3) return true;
  return matches.length > 0 && matches.length <= 8 && q.length >= 1;
}

function hideSuggest(panel) {
  if (!panel) return;
  panel.hidden = true;
}

function renderSuggestChips(panel, chipsEl, matches, { label, sub, meta, dataAttr }) {
  if (!panel || !chipsEl) return;
  if (!matches.length) {
    hideSuggest(panel);
    chipsEl.innerHTML = '';
    return;
  }
  chipsEl.innerHTML = matches.slice(0, 8).map((item) => {
    const main = label(item);
    const secondary = sub ? sub(item) : '';
    const metaText = meta ? meta(item) : '';
    const value = dataAttr(item);
    return (
      `<button type="button" class="suggest-chip" role="option" data-value="${escapeHtml(value)}">` +
        `<span class="suggest-chip-main">${escapeHtml(main)}` +
          (secondary ? ` <span class="suggest-chip-sub">${escapeHtml(secondary)}</span>` : '') +
        `</span>` +
        (metaText ? `<span class="suggest-chip-meta">${escapeHtml(metaText)}</span>` : '') +
      `</button>`
    );
  }).join('');
  panel.hidden = false;
}

function refreshBrewerySuggest() {
  if (!brewerySuggest || !brewerySuggestChips || activeBrewery || breweryFieldWrap.hidden) {
    hideSuggest(brewerySuggest);
    return;
  }
  const query = breweryField.value;
  const matches = filterCatalog(breweryCatalog(), query, (item) => item.name);
  if (!shouldShowSuggest(query, matches)) {
    hideSuggest(brewerySuggest);
    brewerySuggestChips.innerHTML = '';
    return;
  }
  renderSuggestChips(brewerySuggest, brewerySuggestChips, matches, {
    label: (item) => item.name,
    meta: (item) => {
      const stats = breweryStats(item.name);
      if (stats.avg == null) return stats.beerCount ? `${stats.beerCount}` : '';
      return `${fmtAvg(stats.avg) || fmtRating(stats.avg)} avg`;
    },
    dataAttr: (item) => item.name,
  });
}

function updateBeerMatchHint() {
  if (!beerMatchHint) return;
  const brewery = activeBrewery || breweryField.value;
  const beer = beerField.value;
  const state = beerMatchState(brewery, beer);
  if (state.kind === 'empty') {
    beerMatchHint.hidden = true;
    beerMatchHint.textContent = '';
    beerMatchHint.classList.remove('is-had', 'is-new');
    return;
  }
  if (state.kind === 'had') {
    const bits = ['Had'];
    if (state.rating != null) bits.push(fmtRating(state.rating));
    if (state.breweryAvg != null) {
      bits.push(`${state.brewery || 'Brewery'} avg ${fmtAvg(state.breweryAvg) || fmtRating(state.breweryAvg)}`);
    }
    beerMatchHint.textContent = bits.join(' · ');
    beerMatchHint.classList.add('is-had');
    beerMatchHint.classList.remove('is-new');
    beerMatchHint.hidden = false;
    return;
  }
  // Only call a beer "new" once there's enough typed text to be meaningful.
  if (String(beer || '').trim().length < 3) {
    beerMatchHint.hidden = true;
    beerMatchHint.textContent = '';
    beerMatchHint.classList.remove('is-had', 'is-new');
    return;
  }
  beerMatchHint.textContent = brewery ? 'New to you' : 'New to you — pick a brewery first';
  beerMatchHint.classList.add('is-new');
  beerMatchHint.classList.remove('is-had');
  beerMatchHint.hidden = false;
}

function refreshBeerSuggest() {
  if (!beerSuggest || !beerSuggestChips) return;
  const brewery = activeBrewery || breweryField.value;
  const query = beerField.value;
  const matches = filterCatalog(beerCatalog(brewery), query, (item) => item.beer);
  updateBeerMatchHint();
  if (!shouldShowSuggest(query, matches)) {
    hideSuggest(beerSuggest);
    beerSuggestChips.innerHTML = '';
    return;
  }
  renderSuggestChips(beerSuggest, beerSuggestChips, matches, {
    label: (item) => item.beer,
    sub: (item) => (brewery ? '' : item.brewery),
    meta: (item) => (item.rating != null ? fmtRating(item.rating) : 'Had'),
    dataAttr: (item) => JSON.stringify({ beer: item.beer, brewery: item.brewery }),
  });
}

function renderBreweryShelf() {
  if (!breweryShelf || !breweryShelfSummary || !breweryShelfList) return;
  const name = (activeBrewery || '').trim();
  if (!name || breweryChipRow?.hidden) {
    breweryShelf.hidden = true;
    breweryShelfList.innerHTML = '';
    if (breweryShelfPanel) breweryShelfPanel.hidden = true;
    breweryShelfToggle?.setAttribute('aria-expanded', 'false');
    return;
  }
  const stats = breweryStats(name);
  if (!stats.beerCount) {
    breweryShelf.hidden = true;
    breweryShelfList.innerHTML = '';
    return;
  }
  const bits = [`${stats.beerCount} beer${stats.beerCount === 1 ? '' : 's'} you've had`];
  if (stats.avg != null) bits.push(`avg ${fmtAvg(stats.avg) || fmtRating(stats.avg)}`);
  breweryShelfSummary.textContent = bits.join(' · ');
  breweryShelfList.innerHTML = stats.beers.map((item) => {
    const rating = item.rating != null ? fmtRating(item.rating) : '';
    const when = fmtCheckinWhen(item.lastHad);
    return (
      `<li>` +
        `<button type="button" class="brewery-shelf-beer" data-beer="${escapeHtml(item.beer)}">` +
          `<span class="brewery-shelf-beer-name">${escapeHtml(item.beer)}</span>` +
          `<span class="brewery-shelf-beer-meta">` +
            (rating ? `<span class="brewery-shelf-rating">${escapeHtml(rating)}</span>` : '') +
            (when ? `<span class="brewery-shelf-when">${escapeHtml(when)}</span>` : '') +
          `</span>` +
        `</button>` +
      `</li>`
    );
  }).join('');
  breweryShelf.hidden = false;
  const open = breweryShelfOpen;
  if (breweryShelfPanel) breweryShelfPanel.hidden = !open;
  breweryShelfToggle?.setAttribute('aria-expanded', open ? 'true' : 'false');
  breweryShelf.classList.toggle('is-open', open);
}

let suppressBreweryChange = false;

function pickBrewerySuggest(name) {
  const brewery = shortBreweryName(name);
  if (!brewery) return;
  // Blur/change can fire before click on mobile and commit the partial typed
  // value ("Nort") — hold change off while we apply the chip.
  suppressBreweryChange = true;
  breweryField.value = brewery;
  activeBrewery = brewery;
  activeBreweryFull = breweryFullFromInput(name) || libraryBreweryFull(brewery) || '';
  breweryShelfOpen = false;
  hideSuggest(brewerySuggest);
  syncBreweryChip();
  beerField.focus();
  refreshBeerSuggest();
  Promise.resolve().then(() => { suppressBreweryChange = false; });
}

function pickBeerSuggest(raw) {
  let payload = raw;
  try { payload = JSON.parse(raw); } catch { /* plain string */ }
  const beer = typeof payload === 'object' ? String(payload.beer || '') : String(payload || '');
  const brewery = typeof payload === 'object' ? String(payload.brewery || '') : '';
  if (!beer) return;
  if (brewery && !activeBrewery) {
    const short = shortBreweryName(brewery);
    breweryField.value = short;
    activeBrewery = short;
    activeBreweryFull = breweryFullFromInput(brewery) || libraryBreweryFull(short) || '';
    syncBreweryChip();
  }
  beerField.value = beer;
  hideSuggest(beerSuggest);
  updateBeerMatchHint();
  tryAddFromFields();
}

function syncBreweryChip() {
  const name = (activeBrewery || breweryField.value || '').trim();
  if (name) {
    activeBrewery = name;
    breweryChip.textContent = name;
    breweryChipRow.hidden = false;
    breweryFieldWrap.hidden = true;
    hideSuggest(brewerySuggest);
    renderBreweryShelf();
  } else {
    breweryChipRow.hidden = true;
    breweryFieldWrap.hidden = false;
    breweryShelfOpen = false;
    renderBreweryShelf();
    refreshBrewerySuggest();
  }
  updateBeerMatchHint();
}

function ensureGroup(brewery, breweryFull) {
  const name = shortBreweryName(brewery.trim());
  const full = String(breweryFull || breweryFullFromInput(brewery) || '').trim();
  let group = session.groups.find((g) => normalizeBreweryText(g.brewery) === normalizeBreweryText(name));
  if (!group) {
    group = {
      id: `g-${Date.now()}`,
      brewery: name,
      breweryFull: full || undefined,
      collapsed: false,
      beers: [],
    };
    session.groups.unshift(group);
  } else {
    if (full && (!group.breweryFull || full.length > String(group.breweryFull).length)) {
      group.breweryFull = full;
    }
    session.groups = [group, ...session.groups.filter((g) => g !== group)];
  }
  saveSession(session);
  return group;
}

function countPending() {
  let n = 0;
  for (const g of session.groups) {
    for (const row of g.beers) {
      if ((row.status || 'pending') === 'pending') n += 1;
    }
  }
  return n;
}

function updateFindButton() {
  const n = countPending();
  findLinksBtn.disabled = n === 0;
  findLinksBtn.textContent = n ? `Find links (${n})` : 'Find links';
}

function sessionOutcomeCounts() {
  let linked = 0;
  let needsPick = 0;
  let missed = 0;
  let pending = 0;
  for (const g of session.groups) {
    for (const row of g.beers) {
      const status = row.status || 'pending';
      if (status === 'pending' || status === 'loading') pending += 1;
      else if (status === 'error') missed += 1;
      else if (row.url && row.confident && !row.forceVariantPick) linked += 1;
      else if ((row.candidates || []).length) needsPick += 1;
      else missed += 1;
    }
  }
  return { linked, needsPick, missed, pending };
}

function updateFindStats() {
  if (!findStatsEl) return;
  const { linked, needsPick, missed, pending } = sessionOutcomeCounts();
  const parts = [];
  if (linked) parts.push(`${linked} linked`);
  if (needsPick) parts.push(`${needsPick} need a pick`);
  if (missed) parts.push(`${missed} missed`);
  if (pending) parts.push(`${pending} queued`);
  if (lastFindStats?.fromExport) parts.push(`${lastFindStats.fromExport} from export`);
  if (lastFindStats?.providerCalls) {
    const n = lastFindStats.providerCalls;
    parts.push(`${n} provider call${n === 1 ? '' : 's'}`);
  }
  if (!parts.length) {
    findStatsEl.hidden = true;
    findStatsEl.textContent = '';
    return;
  }
  findStatsEl.hidden = false;
  findStatsEl.textContent = parts.join(' · ');
}

function searchLinkHtml(brewery, beer) {
  const href = escapeHtml(untappdSearchHref(brewery, beer));
  return `<a class="untappd-search-link" href="${href}" target="_blank" rel="noopener noreferrer" data-brewery="${escapeHtml(brewery)}" data-beer="${escapeHtml(beer)}">${U_MARK}<span>Search Untappd</span></a>`;
}

function fixPanelHtml(groupId, idx) {
  return `
    <div class="fix-panel" hidden>
      <label class="hint" for="fix-${groupId}-${idx}">Paste the correct Untappd beer link</label>
      <div class="fix-row">
        <input type="url" id="fix-${groupId}-${idx}" class="fix-url" data-g="${escapeHtml(groupId)}" data-b="${idx}"
          placeholder="https://untappd.com/b/…" autocomplete="off">
        <button type="button" class="secondary-outline-btn fix-save" data-g="${escapeHtml(groupId)}" data-b="${idx}">Save</button>
      </div>
    </div>`;
}

function rowActionsHtml(group, row, idx, opts = {}) {
  const bits = [];
  if (opts.search) bits.push(searchLinkHtml(resolveBreweryQuery(group), row.beer));
  if (opts.retry) {
    bits.push(`<button type="button" class="retry-btn" data-g="${escapeHtml(group.id)}" data-b="${idx}">Retry</button>`);
  }
  if (opts.fix) {
    bits.push(`<button type="button" class="fix-inline" data-g="${escapeHtml(group.id)}" data-b="${idx}">Fix</button>`);
  }
  if (!bits.length) return '';
  return `<div class="beer-row-actions">${bits.join('')}</div>`;
}

function candidatesHtml(group, row, idx) {
  const display = listDisplayCandidates(row.candidates || []);
  if (display.mode === 'none') {
    return `<p class="row-status row-status-miss">No Untappd match</p>`;
  }
  const heading = display.mode === 'series'
    ? 'Numbered releases — choose one'
    : (display.items.length === 1 ? 'Best match' : 'Choose a match');
  const items = display.items.map((c, cidx) => `
    <li>
      <button type="button" class="cand-btn" data-g="${escapeHtml(group.id)}" data-b="${idx}" data-c="${cidx}"
        data-url="${escapeHtml(c.url)}">
        <span class="cand-main">${escapeHtml(candidateLabel(c))}</span>
      </button>
    </li>`).join('');
  return `<p class="row-status row-status-pick">${heading}</p><ul class="cand-list">${items}</ul>`;
}

function rowKind(row) {
  const status = row.status || 'pending';
  if (status === 'pending') return 'pending';
  if (status === 'loading') return 'loading';
  if (status === 'error') return 'miss';
  if (row.url && row.confident && !row.forceVariantPick) return 'linked';
  if ((row.candidates || []).length) return 'pick';
  return 'miss';
}

function applyCanonicalBrewery(group, title) {
  const parts = parseTitleParts(title || '');
  const full = (parts.brewery || '').trim();
  if (!full) return;
  const canonical = shortBreweryName(full);
  const oldName = group.brewery;
  group.breweryFull = full;
  if (normalizeBreweryText(oldName) === normalizeBreweryText(canonical) && oldName === canonical) {
    touchBreweryHistory(canonical, full);
    if (normalizeBreweryText(activeBrewery) === normalizeBreweryText(canonical)) {
      activeBreweryFull = full;
    }
    return;
  }

  const other = session.groups.find(
    (g) => g !== group && normalizeBreweryText(g.brewery) === normalizeBreweryText(canonical)
  );
  if (other) {
    for (const beer of group.beers) other.beers.push(beer);
    session.groups = session.groups.filter((g) => g !== group);
    other.brewery = canonical;
    other.breweryFull = full;
    if (normalizeBreweryText(activeBrewery) === normalizeBreweryText(oldName)) {
      activeBrewery = canonical;
      activeBreweryFull = full;
    }
    touchBreweryHistory(canonical, full);
    return other;
  }

  group.brewery = canonical;
  if (normalizeBreweryText(activeBrewery) === normalizeBreweryText(oldName)) {
    activeBrewery = canonical;
    activeBreweryFull = full;
  }
  touchBreweryHistory(canonical, full);
  return group;
}

function normalizeSessionBreweries() {
  // Re-apply Untappd brewery names for already-linked rows (e.g. after upgrade).
  let changed = false;
  const before = JSON.stringify(session.groups.map((g) => g.brewery));
  for (const group of [...session.groups]) {
    for (const row of group.beers) {
      if (row.url && row.confident && row.title) applyCanonicalBrewery(group, row.title);
    }
  }
  const after = JSON.stringify(session.groups.map((g) => g.brewery));
  if (before !== after) {
    changed = true;
    saveSession(session);
  }
  return changed;
}

function hadBadgeHtml(row) {
  attachLibraryMeta(row, row._breweryHint || '');
  if (!row.had && !row.rating) return '';
  const rating = row.rating != null && row.rating !== '' ? Number(row.rating) : null;
  const formatted = Number.isFinite(rating) ? fmtRating(rating) : '';
  const label = formatted ? `Had ${formatted}` : 'Had';
  return `<span class="had-badge" title="From your Untappd check-ins">${escapeHtml(label)}</span>`;
}

function renderSession() {
  normalizeSessionBreweries();
  const has = session.groups.length > 0;
  sessionPanel.hidden = !has || !!editingDetail;
  updateFindButton();
  updateFindStats();
  syncBreweryChip();
  if (!has) {
    sessionGroups.innerHTML = '';
    return;
  }

  sessionGroups.innerHTML = session.groups.map((group) => {
    const beersHtml = group.beers.map((row, idx) => {
      const kind = rowKind(row);
      row._breweryHint = group.brewery;
      attachLibraryMeta(row, group.brewery);
      const titleName = kind === 'linked'
        ? displayBeerName(row, row.beer)
        : row.beer;
      let openBlock = '';
      if (kind === 'linked') {
        const beerId = row.beerId || row.id || row.exportBid || '';
        const href = escapeHtml(beerOpenHref(row.url, beerId));
        openBlock = `
          <a class="beer-open" href="${href}" target="_blank" rel="noopener noreferrer"
            data-url="${escapeHtml(row.url || '')}" data-beer-id="${escapeHtml(String(beerId))}">
            <span class="beer-open-label">Open in Untappd</span>
          </a>`;
      } else if (kind === 'pending') {
        openBlock = `<p class="row-status row-status-pending">${row.exportBid ? 'In your check-ins — Find links will use that' : 'Queued — tap Find links'}</p>`;
      } else if (kind === 'loading') {
        openBlock = `<p class="row-status">Finding link…</p>`;
      } else if (kind === 'pick') {
        openBlock = `<p class="row-status row-status-pick">Needs a pick — tap beer to choose</p>`;
      } else {
        const note = searchNoteText(row);
        openBlock = `<p class="row-status row-status-miss">${escapeHtml(row.error || 'No Untappd match')}</p>${note ? `<p class="hint row-search-note">${escapeHtml(note)}</p>` : ''}`;
      }

      const swipeClass = kind === 'pending' ? ' beer-row-pending' : '';
      const active = editingDetail && editingDetail.gid === group.id && String(editingDetail.bidx) === String(idx)
        ? ' is-editing'
        : '';
      return `
        <li class="beer-row beer-row--${kind}${swipeClass}${active}" data-g="${escapeHtml(group.id)}" data-b="${idx}">
          <div class="beer-row-top">
            <button type="button" class="beer-row-main" data-open-detail data-g="${escapeHtml(group.id)}" data-b="${idx}">
              <span class="status-pip" aria-hidden="true"></span>
              <strong class="beer-row-name">${escapeHtml(titleName)}</strong>
            </button>
            ${hadBadgeHtml(row)}
          </div>
          ${openBlock}
        </li>`;
    }).join('');

    const stats = breweryStats(group.brewery);
    const brewMeta = [
      String(group.beers.length),
      stats.avg != null ? `avg ${fmtAvg(stats.avg) || fmtRating(stats.avg)}` : '',
    ].filter(Boolean).join(' · ');
    return `
      <details class="brewer-group" data-gid="${escapeHtml(group.id)}" ${group.collapsed ? '' : 'open'}>
        <summary class="brewer-summary">${escapeHtml(shortBreweryName(group.brewery))}
          <span class="hint">${escapeHtml(brewMeta)}</span>
        </summary>
        <ul class="beer-list">${beersHtml || '<li class="hint">No beers yet</li>'}</ul>
      </details>`;
  }).join('');
}

function addBeerToList(brewery, beer, breweryFull) {
  const raw = String(brewery || '').trim();
  const bName = shortBreweryName(raw);
  const beerName = beer.trim();
  if (!bName || !beerName) {
    setHint(entryStatus, 'Enter a brewery and beer name.', 'error');
    return false;
  }
  const full = String(breweryFull || breweryFullFromInput(raw) || libraryBreweryFull(bName) || '').trim();

  activeBrewery = bName;
  activeBreweryFull = full || activeBreweryFull || '';
  touchBreweryHistory(bName, full || activeBreweryFull);
  const group = ensureGroup(bName, full || activeBreweryFull);
  const dup = group.beers.find(
    (r) => normalizeMatchText(r.beer) === normalizeMatchText(beerName) && (r.status || 'pending') === 'pending'
  );
  if (dup) {
    setHint(entryStatus, 'Already on the list.', 'ok');
    syncBreweryChip();
    return true;
  }

  const row = {
    id: `b-${Date.now()}`,
    beer: beerName,
    status: 'pending',
    had: false,
  };
  attachLibraryMeta(row, bName);
  group.beers.unshift(row);
  saveSession(session);
  renderSession();
  const hadNote = row.had
    ? (row.rating != null ? ` · Had ${row.rating}` : ' · Had before')
    : '';
  setHint(entryStatus, `Queued ${beerName}${hadNote}. Add more or Find links.`, 'ok');
  return true;
}

function acceptMatch(row, match, source, group) {
  const title = cleanUntappdTitle(match.title || '') || row.beer;
  row.forceVariantPick = false;
  row.confident = true;
  row.url = match.url;
  row.title = title;
  row.beerId = match.id;
  row.slug = match.slug;
  row.source = source;
  if (parseTitleParts(title).beer) {
    row.displayBeer = parseTitleParts(title).beer;
  }
  if (group && match.url) {
    putCacheResolve(group.brewery, row.beer, {
      url: match.url,
      id: match.id,
      title,
      source: source === 'cache' ? 'cache' : source,
    });
  }
}

function applyResolvedRow(row, result, group) {
  row.status = 'done';
  row.fromCache = !!result.fromCache;
  row.source = result.fromCache ? 'cache' : (result.source || 'search');
  row.untappdSearchUrl = result.untappdSearchUrl || untappdSearchWebUrl(result.brewery, row.beer);
  row.error = '';
  if (result.meta && result.meta.untappdSearchHits != null) {
    row.searchHits = result.meta.untappdSearchHits;
    row.searchMatched = result.meta.untappdSearchMatched ?? 0;
  }

  const rawCands = (result.candidates || []).map((c) => ({
    ...c,
    title: cleanUntappdTitle(c.title || '') || c.title,
  }));
  if (result.best?.url && result.best.id) {
    const best = {
      ...result.best,
      title: cleanUntappdTitle(result.best.title || '') || result.best.title,
    };
    const hasBest = rawCands.some((c) => c.id === best.id);
    row.candidates = hasBest ? rawCands : [best, ...rawCands];
  } else {
    row.candidates = rawCands;
  }

  const display = listDisplayCandidates(row.candidates);
  if (display.mode === 'series' && display.items.length >= 2) {
    row.forceVariantPick = true;
    row.confident = false;
    row.url = null;
    row.title = null;
    row.beerId = null;
    row.slug = null;
    row.candidates = display.items;
    return;
  }

  // One clear hit → accept it. “Pick one” with a single option is noise.
  if (display.items.length === 1 && display.items[0]?.url) {
    acceptMatch(row, display.items[0], row.fromCache ? 'cache' : 'search', group);
    if (group) applyCanonicalBrewery(group, row.title);
    return;
  }

  row.forceVariantPick = false;
  if (result.confident && result.best?.url) {
    acceptMatch(row, {
      ...result.best,
      title: cleanUntappdTitle(result.best.title || '') || result.best.title,
    }, row.fromCache ? 'cache' : 'search', group);
    if (group) applyCanonicalBrewery(group, row.title);
    return;
  }

  row.confident = false;
  row.url = null;
  row.title = null;
  row.beerId = null;
  row.slug = null;
}

function pickCandidate(gid, bidx, url) {
  const found = findRow(gid, bidx);
  if (!found) return;
  const parsed = parseUntappdBeerUrl(url);
  if (!parsed) return;
  const c = (found.row.candidates || []).find((x) => x.url === url) || {};
  acceptMatch(found.row, {
    url: parsed.url,
    id: parsed.id,
    slug: parsed.slug,
    title: c.title || found.row.beer,
  }, 'picked', found.group);
  found.row.fromCache = false;
  found.row.status = 'done';
  applyCanonicalBrewery(found.group, found.row.title);
  saveSession(session);
  renderSession();
  renderDetailIfOpen();
  setHint(detailStatus || entryStatus, 'Saved your pick.', 'ok');
}

function removeBeer(gid, bidx) {
  const group = session.groups.find((g) => g.id === gid);
  if (!group) return;
  group.beers.splice(Number(bidx), 1);
  if (!group.beers.length) {
    session.groups = session.groups.filter((g) => g !== group);
  }
  saveSession(session);
  renderSession();
}

function resultFromLibrary(brewery, beer) {
  const hit = libraryLookup(brewery, beer);
  if (!hit?.bid && !hit?.beerUrl) return null;
  const url = hit.beerUrl || `https://untappd.com/beer/${hit.bid}`;
  const parsed = parseUntappdBeerUrl(url) || {
    url,
    id: hit.bid,
    beerId: hit.bid,
    slug: '',
  };
  return {
    fromCache: false,
    source: 'export',
    confident: true,
    best: {
      url: parsed.url,
      id: parsed.id || hit.bid,
      slug: parsed.slug || '',
      title: `${hit.beer} - ${hit.breweryFull || hit.brewery}`,
      score: 1.2,
    },
    candidates: [],
    untappdSearchUrl: untappdSearchWebUrl(brewery, beer),
    providerCalls: 0,
  };
}

async function findPendingLinks() {
  const jobs = [];
  for (const group of session.groups) {
    group.beers.forEach((row) => {
      if ((row.status || 'pending') === 'pending') jobs.push({ group, row });
    });
  }
  if (!jobs.length) {
    setHint(entryStatus, 'Add beers to the list first.', 'error');
    return;
  }

  for (const j of jobs) j.row.status = 'loading';
  saveSession(session);
  renderSession();
  setHint(entryStatus, `Finding ${jobs.length} link${jobs.length === 1 ? '' : 's'}…`);

  try {
    const needSearch = [];
    let saved = 0;
    let searched = 0;
    let fromExport = 0;
    for (const j of jobs) {
      attachLibraryMeta(j.row, j.group.brewery);
      const exported = resultFromLibrary(j.group.brewery, j.row.beer);
      if (exported) {
        applyResolvedRow(j.row, exported, j.group);
        j.row.source = 'export';
        j.row.had = true;
        fromExport += 1;
        continue;
      }
      needSearch.push(j);
    }

    if (needSearch.length) {
      const batch = await resolveBeerBatch(
        needSearch.map((j) => ({ brewery: resolveBreweryQuery(j.group), beer: j.row.beer })),
        loadSettings()
      );
      const byKey = new Map(
        (batch.results || []).map((r) => [`${normalizeBreweryText(r.brewery)}|${normalizeMatchText(r.beer)}`, r])
      );
      for (const j of needSearch) {
        // Short display names and "… Brewing Company" share a normalize key.
        const key = `${normalizeBreweryText(j.group.brewery)}|${normalizeMatchText(j.row.beer)}`;
        const result = byKey.get(key);
        if (!result || result.error) {
          j.row.status = 'error';
          j.row.error = (result && result.error) || 'No result';
          searched += 1;
          continue;
        }
        applyResolvedRow(j.row, result, j.group);
        if (result.fromCache) saved += 1;
        else searched += 1;
      }
      lastFindStats = {
        searched,
        saved,
        fromExport,
        providerCalls: batch.providerCalls || 0,
      };
    } else {
      lastFindStats = {
        searched: 0,
        saved: 0,
        fromExport,
        providerCalls: 0,
      };
    }
    const outcome = sessionOutcomeCounts();
    const summary = [
      outcome.linked ? `${outcome.linked} linked` : '',
      fromExport ? `${fromExport} from export` : '',
      outcome.needsPick ? `${outcome.needsPick} need a pick` : '',
      outcome.missed ? `${outcome.missed} missed` : '',
    ].filter(Boolean).join(' · ') || 'Done';
    setHint(entryStatus, summary, outcome.linked && !outcome.missed ? 'ok' : outcome.missed ? 'error' : undefined);
  } catch (err) {
    for (const j of jobs) {
      if (j.row.status === 'loading') {
        j.row.status = 'error';
        j.row.error = err && err.message ? err.message : 'Resolve failed';
      }
    }
    setHint(entryStatus, err && err.message ? err.message : 'Resolve failed', 'error');
  }
  saveSession(session);
  renderSession();
}

async function retryBeer(gid, bidx) {
  const found = findRow(gid, bidx);
  if (!found) return;
  if (editingDetail && detailBeer?.value.trim()) {
    found.row.beer = detailBeer.value.trim();
  }
  found.row.status = 'loading';
  found.row.error = null;
  saveSession(session);
  renderSession();
  renderDetailIfOpen();
  setHint(detailStatus || entryStatus, `Retrying ${found.row.beer}…`);
  try {
    const breweryQ = resolveBreweryQuery(found.group);
    const exported = resultFromLibrary(found.group.brewery, found.row.beer);
    const result = exported
      || await resolveBeer(breweryQ, found.row.beer, loadSettings(), { bypassCache: true });
    applyResolvedRow(found.row, result, found.group);
    if (exported) {
      found.row.source = 'export';
      found.row.had = true;
    }
    const calls = result.providerCalls || (result.fromCache || exported ? 0 : 2);
    lastFindStats = {
      searched: exported ? 0 : 1,
      saved: result.fromCache ? 1 : 0,
      fromExport: exported ? 1 : 0,
      providerCalls: exported || result.fromCache ? 0 : calls,
    };
    const kind = rowKind(found.row);
    const msg = kind === 'linked'
      ? 'Linked.'
      : kind === 'pick'
        ? 'Still ambiguous — choose a match.'
        : 'No match — try Search Untappd or paste a link.';
    setHint(detailStatus || entryStatus, msg, kind === 'linked' ? 'ok' : kind === 'miss' ? 'error' : undefined);
  } catch (err) {
    found.row.status = 'error';
    found.row.error = err && err.message ? err.message : 'Retry failed';
    setHint(detailStatus || entryStatus, found.row.error, 'error');
  }
  saveSession(session);
  renderSession();
  renderDetailIfOpen();
}

function findRow(gid, bidx) {
  const group = session.groups.find((g) => g.id === gid);
  if (!group) return null;
  const row = group.beers[Number(bidx)];
  return group && row ? { group, row } : null;
}

function applyManualUrl(gid, bidx, urlInput) {
  const found = findRow(gid, bidx);
  if (!found) return;
  const parsed = parseUntappdBeerUrl(urlInput);
  if (!parsed) {
    setHint(entryStatus, 'Need an Untappd beer link (…/b/name/id).', 'error');
    return;
  }
  const { group, row } = found;
  row.url = parsed.url;
  row.beerId = parsed.id;
  row.slug = parsed.slug;
  row.title = row.beer;
  row.confident = true;
  row.forceVariantPick = false;
  row.status = 'done';
  row.source = 'manual';
  row.fromCache = false;
  row.candidates = [];
  putCacheResolve(group.brewery, row.beer, {
    url: parsed.url,
    id: parsed.id,
    title: row.beer,
    source: 'manual',
  });
  saveSession(session);
  renderSession();
  renderDetailIfOpen();
  setHint(detailStatus || entryStatus, 'Saved link.', 'ok');
}

function tryAddFromFields() {
  const raw = String(activeBrewery || breweryField.value || '').trim();
  const brewery = shortBreweryName(raw);
  const full = activeBreweryFull
    || breweryFullFromInput(breweryField.value)
    || breweryFullFromInput(raw)
    || libraryBreweryFull(brewery)
    || '';
  const beer = beerField.value.trim();
  if (!brewery) {
    setHint(entryStatus, 'Set a brewery first.', 'error');
    breweryFieldWrap.hidden = false;
    breweryChipRow.hidden = true;
    breweryField.focus();
    return;
  }
  if (!beer) {
    setHint(entryStatus, 'Type a beer name.', 'error');
    beerField.focus();
    return;
  }
  breweryField.value = brewery;
  activeBrewery = brewery;
  activeBreweryFull = full;
  if (addBeerToList(brewery, beer, full)) {
    beerField.value = '';
    beerField.focus();
  }
}

function resetRowLookup(row) {
  row.status = 'pending';
  row.url = null;
  row.confident = false;
  row.forceVariantPick = false;
  row.candidates = [];
  row.error = '';
  row.beerId = null;
  row.id = row.id || `b-${Date.now()}`;
  row.slug = null;
  row.title = null;
  row.displayBeer = null;
  row.fromCache = false;
  row.source = null;
  row.untappdSearchUrl = null;
}

/**
 * Apply beer-detail brewery edits. Moves the row to another group when the
 * name changes and clears a prior miss/link so Retry uses the new brewery.
 */
function applyDetailBreweryChange(rawInput) {
  if (!editingDetail) return null;
  const found = findRow(editingDetail.gid, editingDetail.bidx);
  if (!found) return null;
  const raw = String(rawInput || '').trim();
  const short = shortBreweryName(raw);
  if (!short) return found;
  const full = breweryFullFromInput(raw) || libraryBreweryFull(short) || '';
  const { group: oldGroup, row } = found;

  if (detailBeer?.value.trim()) {
    row.beer = detailBeer.value.trim();
  }

  if (normalizeBreweryText(oldGroup.brewery) === normalizeBreweryText(short)) {
    if (full && (!oldGroup.breweryFull || full.length > String(oldGroup.breweryFull).length)) {
      oldGroup.breweryFull = full;
    }
    oldGroup.brewery = shortBreweryName(oldGroup.brewery) || short;
    touchBreweryHistory(short, full || oldGroup.breweryFull);
    saveSession(session);
    return { group: oldGroup, row };
  }

  const hadLookup = !!(row.url || (row.candidates || []).length || row.status === 'error'
    || row.status === 'done' || row.status === 'loading');
  if (hadLookup) resetRowLookup(row);

  oldGroup.beers.splice(Number(editingDetail.bidx), 1);
  if (!oldGroup.beers.length) {
    session.groups = session.groups.filter((g) => g !== oldGroup);
  }

  const newGroup = ensureGroup(short, full);
  newGroup.beers.unshift(row);
  touchBreweryHistory(short, full);
  activeBrewery = short;
  activeBreweryFull = full || '';
  editingDetail = { gid: newGroup.id, bidx: 0 };
  saveSession(session);
  syncBreweryChip();
  return { group: newGroup, row };
}

function closeBeerDetail() {
  if (editingDetail) {
    if (detailBeer?.value.trim()) {
      const found = findRow(editingDetail.gid, editingDetail.bidx);
      if (found) {
        found.row.beer = detailBeer.value.trim();
        saveSession(session);
      }
    }
    if (detailBrewery && 'value' in detailBrewery) {
      applyDetailBreweryChange(detailBrewery.value);
    }
  }
  editingDetail = null;
  if (beerDetail) beerDetail.hidden = true;
  if (entryCard) entryCard.hidden = false;
  if (detailFixWrap) detailFixWrap.hidden = true;
  renderSession();
}

function openBeerDetail(gid, bidx) {
  const found = findRow(gid, bidx);
  if (!found || !beerDetail) return;
  editingDetail = { gid, bidx: Number(bidx) };
  const { group, row } = found;
  attachLibraryMeta(row, group.brewery);
  const kind = rowKind(row);
  detailBannerText.textContent = 'Beer details';
  detailBeer.value = row.beer;
  if (detailBrewery && 'value' in detailBrewery) {
    detailBrewery.value = group.breweryFull || group.brewery || '';
  }

  if (row.had || row.rating != null) {
    const bits = ['Had before'];
    if (row.rating != null && row.rating !== '') bits.push(`your rating ${row.rating}`);
    if (row.globalRating != null && row.globalRating !== '') bits.push(`Untappd ${row.globalRating}`);
    if (row.lastHad) bits.push(String(row.lastHad).slice(0, 10));
    detailHadLine.hidden = false;
    detailHadLine.textContent = bits.join(' · ');
  } else {
    detailHadLine.hidden = true;
    detailHadLine.textContent = '';
  }

  const statusMsg = {
    pending: 'Queued — not searched yet',
    loading: 'Finding link…',
    linked: 'Linked',
    pick: 'Choose a match below',
    miss: row.error || 'No Untappd match',
  }[kind] || kind;
  const searchNote = kind === 'miss' ? searchNoteText(row) : '';
  detailStatusLine.textContent = searchNote ? `${statusMsg}. ${searchNote}` : statusMsg;
  detailStatusLine.className = `hint row-status-${kind === 'linked' ? 'pending' : kind === 'miss' ? 'miss' : kind === 'pick' ? 'pick' : 'pending'}`;

  if (kind === 'pick') {
    detailCandidates.hidden = false;
    detailCandidates.innerHTML = candidatesHtml(group, row, Number(bidx));
  } else {
    detailCandidates.hidden = true;
    detailCandidates.innerHTML = '';
  }

  if (kind === 'linked' && row.url) {
    detailOpen.hidden = false;
    const openHref = beerOpenHref(row.url, row.beerId || row.id || row.exportBid);
    detailOpen.href = openHref;
    detailOpen.dataset.url = row.url || '';
    detailOpen.dataset.beerId = String(row.beerId || row.id || row.exportBid || '');
  } else {
    detailOpen.hidden = true;
    detailOpen.removeAttribute('href');
    detailOpen.removeAttribute('data-url');
    detailOpen.removeAttribute('data-beer-id');
  }

  detailSearch.hidden = false;
  const searchBrewery = resolveBreweryQuery(group);
  detailSearch.href = untappdSearchHref(searchBrewery, row.beer);
  detailSearch.dataset.brewery = searchBrewery;
  detailSearch.dataset.beer = row.beer;
  detailSearch.innerHTML = `${U_MARK}<span>Search Untappd</span>`;

  detailFixWrap.hidden = true;
  detailFixUrl.value = '';
  setHint(detailStatus, '');

  beerDetail.hidden = false;
  entryCard.hidden = true;
  sessionPanel.hidden = true;
  detailBeer.focus();
  detailBeer.select();
}

function renderDetailIfOpen() {
  if (!editingDetail) return;
  openBeerDetail(editingDetail.gid, editingDetail.bidx);
}

// Events

settingsToggle.addEventListener('click', () => {
  const opening = settingsPanel.hidden || !settingsPanel.classList.contains('is-open');
  setCollapsibleOpen(settingsPanel, opening);
  settingsToggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
});

saveSettingsBtn.addEventListener('click', () => {
  const prev = loadSettings();
  saveSettings({
    resolveUrl: prev.resolveUrl,
    openInApp: !!openInAppInput.checked,
    breweryBrowseSort: prev.breweryBrowseSort,
    untappdUser: untappdUserInput?.value || prev.untappdUser,
  });
  setHint(settingsStatus, 'Preferences saved on this device.', 'ok');
  renderSession();
});

clearCacheBtn.addEventListener('click', () => {
  clearResolveCache();
  setHint(settingsStatus, 'Saved links cleared.', 'ok');
});

clearSessionBtn.addEventListener('click', () => {
  clearSessionKeepCache();
  session = loadSession();
  lastFindStats = null;
  renderSession();
  setHint(settingsStatus, 'Session cleared (saved links kept).', 'ok');
});

addBeerBtn.addEventListener('click', () => tryAddFromFields());
findLinksBtn.addEventListener('click', () => { findPendingLinks(); });

newBrewerBtn.addEventListener('click', () => {
  activeBrewery = '';
  activeBreweryFull = '';
  breweryShelfOpen = false;
  breweryField.value = '';
  beerField.value = '';
  syncBreweryChip();
  updateBeerMatchHint();
  breweryField.focus();
  setHint(entryStatus, 'New brewery — type a name.');
});

breweryChip.addEventListener('click', () => {
  breweryField.value = activeBreweryFull || activeBrewery;
  breweryChipRow.hidden = true;
  breweryFieldWrap.hidden = false;
  breweryField.focus();
  breweryField.select();
});

breweryField.addEventListener('input', () => {
  activeBrewery = '';
  activeBreweryFull = '';
  refreshBrewerySuggest();
});

breweryField.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const first = brewerySuggestChips?.querySelector('[data-value]');
    if (first && !brewerySuggest?.hidden) {
      pickBrewerySuggest(first.getAttribute('data-value'));
      return;
    }
    const raw = breweryField.value;
    activeBreweryFull = breweryFullFromInput(raw) || libraryBreweryFull(shortBreweryName(raw)) || '';
    activeBrewery = shortBreweryName(raw);
    breweryField.value = activeBrewery;
    syncBreweryChip();
    beerField.focus();
  }
});

breweryField.addEventListener('change', () => {
  // Chip pointerdown can still blur→change on some browsers; don't commit
  // the half-typed value over a pending suggest pick.
  if (suppressBreweryChange) return;
  const raw = breweryField.value;
  const v = shortBreweryName(raw);
  if (v) {
    activeBreweryFull = breweryFullFromInput(raw) || libraryBreweryFull(v) || '';
    breweryField.value = v;
    activeBrewery = v;
    syncBreweryChip();
  }
});

beerField.addEventListener('input', () => refreshBeerSuggest());

beerField.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const first = beerSuggestChips?.querySelector('[data-value]');
  if (first && !beerSuggest?.hidden) {
    pickBeerSuggest(first.getAttribute('data-value'));
    return;
  }
  tryAddFromFields();
});

sessionGroups.addEventListener('click', (e) => {
  const openBtn = e.target.closest('[data-open-detail]');
  if (openBtn) {
    // Don’t steal clicks on the Open in Untappd link inside the row.
    if (e.target.closest('a')) return;
    openBeerDetail(openBtn.dataset.g, openBtn.dataset.b);
  }
});

sessionGroups.addEventListener('toggle', (e) => {
  const details = e.target;
  if (!(details instanceof HTMLDetailsElement) || !details.classList.contains('brewer-group')) return;
  const g = session.groups.find((x) => x.id === details.dataset.gid);
  if (g) {
    g.collapsed = !details.open;
    saveSession(session);
  }
}, true);

// Swipe-to-remove pending beers
let swipeRow = null;
let swipeStartX = 0;
sessionGroups.addEventListener('touchstart', (e) => {
  const row = e.target.closest('.beer-row-pending');
  if (!row || e.target.closest('button, a, input')) return;
  swipeRow = row;
  swipeStartX = e.touches[0].clientX;
  row.style.transition = 'none';
}, { passive: true });
sessionGroups.addEventListener('touchmove', (e) => {
  if (!swipeRow) return;
  const dx = e.touches[0].clientX - swipeStartX;
  if (dx < 0) swipeRow.style.transform = `translateX(${Math.max(dx, -120)}px)`;
}, { passive: true });
sessionGroups.addEventListener('touchend', () => {
  if (!swipeRow) return;
  const row = swipeRow;
  swipeRow = null;
  const dx = parseFloat(String(row.style.transform).replace(/[^-\d.]/g, '')) || 0;
  row.style.transition = 'transform 0.2s ease';
  if (dx < -72) {
    removeBeer(row.dataset.g, row.dataset.b);
  } else {
    row.style.transform = '';
  }
});

// Version badge + what's new (same pattern as Gassy)
appVersionEl.textContent = versionLabel();
const lastSeenVersion = localStorage.getItem(LAST_SEEN_KEY);
if (lastSeenVersion && lastSeenVersion !== APP_VERSION) {
  updatedBadge.hidden = false;
}
localStorage.setItem(LAST_SEEN_KEY, APP_VERSION);

function renderWhatsNew() {
  const items = RELEASE_NOTES.map((note) => `<li>${escapeHtml(note)}</li>`).join('');
  whatsNew.innerHTML = `
    <div class="collapse-inner">
      <p class="whats-new-title">What's new in v${escapeHtml(APP_VERSION)}</p>
      <ul class="whats-new-list">${items}</ul>
    </div>
  `;
}

updatedBadge.addEventListener('click', () => {
  const opening = updatedBadge.getAttribute('aria-expanded') !== 'true';
  if (opening) renderWhatsNew();
  setCollapsibleOpen(whatsNew, opening);
  updatedBadge.setAttribute('aria-expanded', opening ? 'true' : 'false');
});

migrateBreweryHistory();
for (const g of session.groups) {
  g.brewery = shortBreweryName(g.brewery);
}
if (activeBrewery) activeBrewery = shortBreweryName(activeBrewery);
saveSession(session);
openInAppInput.checked = loadSettings().openInApp !== false;
if (untappdUserInput) untappdUserInput.value = loadSettings().untappdUser || '';
if (libraryStatus) {
  libraryStatus.hidden = false;
  libraryStatus.textContent = librarySummaryText();
}
syncBreweryChip();
renderSession();
renderHadLog();
// Don't autofocus brewery on open — mobile browsers used to pop a native
// suggestion list over the first paint. Focus beer only when a brewery is set.
if (activeBrewery) beerField.focus();

// pointerdown + preventDefault keeps the input focused so blur/change does
// not commit partial text before the chip click applies the full name.
brewerySuggestChips?.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('[data-value]');
  if (!btn) return;
  e.preventDefault();
  suppressBreweryChange = true;
  setTimeout(() => { suppressBreweryChange = false; }, 400);
});
brewerySuggestChips?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-value]');
  if (!btn) return;
  pickBrewerySuggest(btn.getAttribute('data-value'));
});
beerSuggestChips?.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('[data-value]');
  if (!btn) return;
  e.preventDefault();
});
beerSuggestChips?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-value]');
  if (!btn) return;
  pickBeerSuggest(btn.getAttribute('data-value'));
});
breweryShelfToggle?.addEventListener('click', () => {
  breweryShelfOpen = !breweryShelfOpen;
  renderBreweryShelf();
});
breweryShelfList?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-beer]');
  if (!btn) return;
  beerField.value = btn.getAttribute('data-beer') || '';
  hideSuggest(beerSuggest);
  updateBeerMatchHint();
  beerField.focus();
});
navLog?.addEventListener('click', () => showPage('log'));
navBreweries?.addEventListener('click', () => showPage('breweries'));
navTrends?.addEventListener('click', () => showPage('trends'));
breweryBrowseList?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-brewery]');
  if (!btn) return;
  openBreweryBrowseDetail(btn.getAttribute('data-brewery') || '');
});
breweryBrowseFilterInput?.addEventListener('input', () => {
  breweryBrowseFilter = breweryBrowseFilterInput.value || '';
  // Filtering keeps you on the list view.
  if (!breweryBrowseDetail?.hidden) closeBreweryBrowseDetail();
  renderBreweryBrowse();
});
document.querySelector('.sort-pills')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.sort-pill[data-sort]');
  if (!btn) return;
  const sort = btn.getAttribute('data-sort') || 'name';
  if (!BREWERY_BROWSE_SORTS.has(sort)) return;
  const prev = loadSettings();
  saveSettings({ ...prev, breweryBrowseSort: sort });
  renderBreweryBrowse();
});
breweryBrowseBack?.addEventListener('click', () => closeBreweryBrowseDetail());
breweryBrowseQueue?.addEventListener('click', () => {
  if (selectedBrowseBrewery) queueBreweryFromBrowse(selectedBrowseBrewery);
});
checkinLocateBtn?.addEventListener('click', () => locateCheckinVenue());
checkinVenue?.addEventListener('change', () => maybeSuggestBreweryFromVenue());

detailSearch?.addEventListener('click', (e) => {
  e.preventDefault();
  const brewery = detailSearch.dataset.brewery || '';
  const beer = detailSearch.dataset.beer || detailBeer?.value || '';
  openUntappdSearch(brewery, beer, detailStatus || entryStatus);
});

document.addEventListener('click', (e) => {
  const link = e.target.closest('a.untappd-search-link');
  if (!link || link.id === 'detail-search') return;
  e.preventDefault();
  openUntappdSearch(
    link.dataset.brewery || '',
    link.dataset.beer || '',
    detailStatus || entryStatus
  );
});

detailDoneBtn?.addEventListener('click', () => closeBeerDetail());
detailRetryBtn?.addEventListener('click', () => {
  if (!editingDetail) return;
  retryBeer(editingDetail.gid, editingDetail.bidx);
});
detailFixBtn?.addEventListener('click', () => {
  if (!detailFixWrap) return;
  detailFixWrap.hidden = !detailFixWrap.hidden;
  if (!detailFixWrap.hidden) detailFixUrl?.focus();
});
detailFixSave?.addEventListener('click', () => {
  if (!editingDetail) return;
  applyManualUrl(editingDetail.gid, editingDetail.bidx, detailFixUrl?.value || '');
});
detailRemoveBtn?.addEventListener('click', () => {
  if (!editingDetail) return;
  const { gid, bidx } = editingDetail;
  editingDetail = null;
  if (beerDetail) beerDetail.hidden = true;
  if (entryCard) entryCard.hidden = false;
  removeBeer(gid, bidx);
});
detailBeer?.addEventListener('change', () => {
  if (!editingDetail) return;
  const found = findRow(editingDetail.gid, editingDetail.bidx);
  if (!found) return;
  found.row.beer = detailBeer.value.trim() || found.row.beer;
  saveSession(session);
});
detailBrewery?.addEventListener('change', () => {
  if (!editingDetail) return;
  const moved = applyDetailBreweryChange(detailBrewery.value);
  if (moved) {
    renderDetailIfOpen();
    setHint(detailStatus || entryStatus, 'Brewery updated — tap Retry lookup if needed.', 'ok');
  }
});
detailOpen?.addEventListener('click', (e) => {
  e.preventDefault();
  openUntappdBeer(detailOpen.dataset.url || detailOpen.href, detailOpen.dataset.beerId);
});
document.addEventListener('click', (e) => {
  const link = e.target.closest('a.beer-open');
  if (!link || link.id === 'detail-open') return;
  e.preventDefault();
  openUntappdBeer(link.dataset.url || link.href, link.dataset.beerId);
});
detailCandidates?.addEventListener('click', (e) => {
  const cand = e.target.closest('.cand-btn');
  if (!cand) return;
  pickCandidate(cand.dataset.g, cand.dataset.b, cand.dataset.url);
});

function hadStatHtml(kind, value, label) {
  return (
    `<span class="stat stat-${kind}" role="listitem">` +
      `<span class="stat-value">${escapeHtml(value)}</span>` +
      `<span class="stat-label">${escapeHtml(label)}</span>` +
    `</span>`
  );
}

function checkinSummaryHtml(summary, { saved = 0 } = {}) {
  const bits = [];
  if (summary.avg != null) {
    const avgText = summary.count === 1 ? fmtRating(summary.avg) : fmtAvg(summary.avg);
    bits.push(hadStatHtml('rating', avgText, 'avg'));
  }
  // Unique beers only when they differ from the check-in count on the right.
  if (summary.beers && summary.beers !== summary.count) {
    bits.push(hadStatHtml('beers', String(summary.beers), summary.beers === 1 ? 'beer' : 'beers'));
  }
  if (summary.breweries) {
    bits.push(hadStatHtml(
      'breweries',
      String(summary.breweries),
      summary.breweries === 1 ? 'brewery' : 'breweries'
    ));
  }
  if (summary.venues) {
    bits.push(hadStatHtml(
      'venues',
      String(summary.venues),
      summary.venues === 1 ? 'venue' : 'venues'
    ));
  }
  if (saved) bits.push(hadStatHtml('saved', String(saved), 'saved'));
  return bits.join('');
}

function checkinCountLabel(count) {
  return `${count} check-in${count === 1 ? '' : 's'}`;
}

function isHadMonthOpen(key, groups) {
  if (hadMonthOpen.has(key)) return hadMonthOpen.get(key);
  if (key === 'saved') return groups.length === 0;
  return groups.length > 0 && groups[0].key === key;
}

function placeLine(checkin) {
  const city = checkin.venueCity
    ? [checkin.venueCity, checkin.venueState].filter(Boolean).join(', ')
    : '';
  return [checkin.venue, city].filter(Boolean).join(' · ');
}

function httpsLink(url, label) {
  if (!/^https?:/i.test(url || '')) return '';
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
}

function wishlistListsFor(checkin, lib) {
  return (lib.wishlist || []).filter((item) => {
    if (checkin.bid && item.bid && String(item.bid) === String(checkin.bid)) return true;
    return cacheKey(item.brewery || item.breweryFull, item.beer) === cacheKey(checkin.brewery, checkin.beer);
  }).flatMap((item) => item.lists || (item.listName ? [item.listName] : []));
}

function checkinFactsHtml(checkin, lib) {
  const lines = [];
  if (checkin.globalRating != null) {
    let text = `Untappd ${fmtGlobalRating(checkin.globalRating, checkin.globalRatingDecimals)}`;
    if (checkin.globalWeighted != null) {
      text += ` · weighted ${fmtGlobalRating(checkin.globalWeighted, checkin.globalWeightedDecimals)}`;
    }
    lines.push(text);
  }
  if (checkin.flavors) lines.push(checkin.flavors);
  if (checkin.friends) lines.push(`With ${checkin.friends.split(',').map((name) => name.trim()).filter(Boolean).join(', ')}`);
  const breweryWhere = [checkin.breweryCity, checkin.breweryState].filter(Boolean).join(', ');
  if (breweryWhere) lines.push(`Brewery in ${breweryWhere}`);
  if (
    checkin.breweryFull
    && checkin.breweryFull !== checkin.brewery
    && normalizeBreweryText(checkin.breweryFull) === normalizeBreweryText(checkin.brewery)
  ) {
    lines.push(checkin.breweryFull);
  }
  const lists = [...new Set(wishlistListsFor(checkin, lib))];
  if (lists.length) lines.push(`Saved on ${lists.join(', ')}`);
  const toasts = Number(checkin.toasts) || 0;
  const comments = Number(checkin.commentsCount) || 0;
  if (toasts || comments) {
    const bits = [];
    if (toasts) bits.push(`${toasts} toast${toasts === 1 ? '' : 's'}`);
    if (comments) bits.push(`${comments} comment${comments === 1 ? '' : 's'}`);
    lines.push(bits.join(' · '));
  }
  const links = [
    httpsLink(checkin.photoUrl, 'Photo'),
    httpsLink(checkin.beerUrl, 'Beer page'),
    httpsLink(checkin.checkinUrl, 'Check-in'),
    httpsLink(checkin.breweryUrl, 'Brewery'),
  ].filter(Boolean);
  const body = lines.map((line) => `<p class="checkin-fact">${escapeHtml(line)}</p>`).join('');
  const linkRow = links.length ? `<p class="checkin-fact">${links.join(' · ')}</p>` : '';
  return body + linkRow;
}

function fillServingSelect(current) {
  const options = [...SERVING_OPTIONS];
  if (current && !options.includes(current)) options.unshift(current);
  checkinServing.innerHTML = '<option value="">—</option>'
    + options.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
  checkinServing.value = current || '';
}

function numField(value) {
  return value == null || value === '' ? '' : String(value);
}

function findCheckin(id) {
  return (loadLibrary().checkins || []).find((c) => String(c.id) === String(id)) || null;
}

function closeCheckinEditor() {
  editingCheckinId = null;
  if (checkinEditor) checkinEditor.hidden = true;
  setCollapsibleOpen(checkinAdvanced, false);
  checkinAdvancedToggle?.setAttribute('aria-expanded', 'false');
}

function openCheckinEditor(id) {
  const checkin = findCheckin(id);
  if (!checkin || !checkinEditor) return;
  editingCheckinId = String(checkin.id);
  const when = fmtCheckinWhen(checkin.createdAt);
  checkinBannerText.textContent = when || 'Check-in';
  checkinWhen.value = toDatetimeLocalValue(checkin.createdAt);
  checkinBeer.value = checkin.beer || '';
  checkinBrewery.value = checkin.brewery || checkin.breweryFull || '';
  checkinRating.value = fmtRating(checkin.rating);
  fillServingSelect(checkin.serving || '');
  checkinVenue.value = checkin.venue || '';
  if (checkinLocationStatus) checkinLocationStatus.textContent = '';
  if (checkinNearbyVenues) {
    checkinNearbyVenues.hidden = true;
    checkinNearbyVenues.innerHTML = '';
  }
  checkinNote.value = checkin.comment || '';
  checkinIdField.value = checkin.checkinId || '';
  checkinStyle.value = checkin.style || '';
  checkinAbv.value = numField(checkin.abv);
  checkinIbu.value = numField(checkin.ibu);
  checkinBid.value = checkin.bid || '';
  checkinBreweryId.value = checkin.breweryId || '';
  checkinCity.value = checkin.venueCity || '';
  checkinState.value = checkin.venueState || '';
  checkinPurchase.value = checkin.purchaseVenue || '';
  checkinLat.value = numField(checkin.venueLat);
  checkinLng.value = numField(checkin.venueLng);
  const facts = checkinFactsHtml(checkin, loadLibrary());
  checkinFacts.innerHTML = facts;
  checkinFacts.hidden = !facts;
  setCollapsibleOpen(checkinAdvanced, false);
  checkinAdvancedToggle.setAttribute('aria-expanded', 'false');
  checkinEditor.hidden = false;
  renderHadLog();
  checkinEditor.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
}

function parseBounded(raw, { min, max, zeroIsEmpty = false } = {}) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return undefined;
  if (zeroIsEmpty && n === 0) return null;
  if (min != null && n < min) return undefined;
  if (max != null && n > max) return undefined;
  return n;
}

function applyCheckinForm(existing) {
  const next = { ...existing };
  const beer = checkinBeer.value.trim();
  const typedBrewery = checkinBrewery.value.trim();
  if (beer) next.beer = beer;
  if (typedBrewery) {
    const unchanged = normalizeBreweryText(typedBrewery) === normalizeBreweryText(existing.brewery)
      || normalizeBreweryText(typedBrewery) === normalizeBreweryText(existing.breweryFull);
    next.brewery = shortBreweryName(typedBrewery);
    next.breweryFull = unchanged ? (existing.breweryFull || typedBrewery) : typedBrewery;
  }
  const createdAt = fromDatetimeLocalValue(checkinWhen.value);
  if (createdAt) next.createdAt = createdAt;
  const rating = parseBounded(checkinRating.value, { min: 0.25, max: 5, zeroIsEmpty: true });
  if (rating !== undefined) {
    next.rating = rating;
    next.ratingDecimals = rating == null ? null : ratingDecimalPlaces(checkinRating.value);
  }
  next.serving = checkinServing.value;
  next.venue = checkinVenue.value.trim();
  next.comment = checkinNote.value.trim();
  next.style = checkinStyle.value.trim();
  const abv = parseBounded(checkinAbv.value, { min: 0, max: 100, zeroIsEmpty: true });
  if (abv !== undefined) next.abv = abv;
  const ibu = parseBounded(checkinIbu.value, { min: 0, max: 5000, zeroIsEmpty: true });
  if (ibu !== undefined) next.ibu = ibu == null ? null : Math.round(ibu);
  const lat = parseBounded(checkinLat.value, { min: -90, max: 90 });
  if (lat !== undefined) next.venueLat = lat;
  const lng = parseBounded(checkinLng.value, { min: -180, max: 180 });
  if (lng !== undefined) next.venueLng = lng;
  next.venueCity = checkinCity.value.trim();
  next.venueState = checkinState.value.trim();
  next.purchaseVenue = checkinPurchase.value.trim();
  const bid = checkinBid.value.trim();
  if (bid !== String(existing.bid || '')) {
    next.bid = bid;
    if (bid) next.beerUrl = `https://untappd.com/beer/${bid}`;
  }
  return next;
}

function saveOpenCheckin() {
  if (!editingCheckinId) return false;
  const lib = loadLibrary();
  const idx = (lib.checkins || []).findIndex((c) => String(c.id) === editingCheckinId);
  if (idx < 0) return false;
  const beer = checkinBeer.value.trim();
  const brewery = checkinBrewery.value.trim();
  if (!beer || !brewery) return false;
  lib.checkins[idx] = applyCheckinForm(lib.checkins[idx]);
  rebuildBeerIndex(lib);
  saveLibrary(lib);
  hadMonthOpen.set(monthKeyFromCheckin(lib.checkins[idx].createdAt), true);
  return true;
}

function removeOpenCheckin() {
  if (!editingCheckinId) return;
  const lib = loadLibrary();
  lib.checkins = (lib.checkins || []).filter((c) => String(c.id) !== editingCheckinId);
  rebuildBeerIndex(lib);
  saveLibrary(lib);
}

function createCheckinElement(checkin) {
  const li = document.createElement('li');
  li.className = 'entry';
  if (String(checkin.id) === editingCheckinId) li.classList.add('is-editing');
  li.dataset.id = String(checkin.id);
  li.setAttribute('role', 'button');
  li.tabIndex = 0;
  const when = fmtCheckinWhen(checkin.createdAt);
  const rating = fmtRating(checkin.rating);
  const brewery = checkin.brewery || shortBreweryName(checkin.breweryFull || '');
  li.setAttribute(
    'aria-label',
    `Edit check-in, ${checkin.beer}${brewery ? `, ${brewery}` : ''}${rating ? `, rated ${rating}` : ''}${when ? `, ${when}` : ''}`
  );
  const where = placeLine(checkin);
  li.innerHTML = `
    <div class="entry-top">
      <span class="entry-name">${escapeHtml(checkin.beer)}</span>
      ${rating ? `<span class="entry-rating">${escapeHtml(rating)}</span>` : ''}
    </div>
    <div class="entry-meta">
      <span class="entry-brewery">${escapeHtml(brewery)}</span>
      ${when ? `<span class="entry-when">${escapeHtml(when)}</span>` : ''}
    </div>
    ${checkin.serving ? `<div class="entry-details">${escapeHtml(checkin.serving)}</div>` : ''}
    ${where ? `<div class="entry-location">📍 ${escapeHtml(where)}</div>` : ''}
    ${checkin.comment ? `<div class="entry-note">${escapeHtml(checkin.comment)}</div>` : ''}
    <span class="entry-chevron" aria-hidden="true">›</span>
  `;
  return li;
}

function createSavedElement(item) {
  const url = item.beerUrl || (item.bid ? `https://untappd.com/beer/${item.bid}` : '');
  const href = url ? beerOpenHref(url, item.bid) : '';
  const el = document.createElement(href ? 'a' : 'div');
  el.className = 'entry' + (href ? ' entry-link beer-open' : '');
  if (href) {
    el.href = href;
    el.dataset.url = url;
    el.dataset.beerId = String(item.bid || '');
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
  }
  const lists = (item.lists || []).filter(Boolean).join(', ');
  const brewery = item.brewery || shortBreweryName(item.breweryFull || '');
  el.innerHTML = `
    <div class="entry-top">
      <span class="entry-name">${escapeHtml(item.beer || 'Saved beer')}</span>
    </div>
    <div class="entry-details">${escapeHtml([brewery, lists].filter(Boolean).join(' · '))}</div>
    ${href ? '<span class="entry-chevron" aria-hidden="true">›</span>' : ''}
  `;
  return el;
}

function appendMonthGroup(parent, { key, label, countText, summaryHtml, spoken, open, fill }) {
  const monthLi = document.createElement('li');
  monthLi.className = 'month-group' + (open ? ' is-open' : '');
  monthLi.dataset.monthKey = key;

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'month-toggle';
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  toggle.setAttribute(
    'aria-label',
    `${label}. ${spoken}. ${open ? 'Collapse' : 'Expand'}.`
  );
  toggle.innerHTML = `
    <span class="month-toggle-row">
      <span class="month-label">${escapeHtml(label)}</span>
      <span class="month-count">${escapeHtml(countText)}</span>
      <span class="month-chevron" aria-hidden="true">▾</span>
    </span>
    <span class="month-summary summary-stats">${summaryHtml}</span>
  `;
  toggle.addEventListener('click', () => {
    hadMonthOpen.set(key, !open);
    renderHadLog();
  });

  const panel = document.createElement('div');
  panel.className = 'month-panel';
  const inner = document.createElement('div');
  inner.className = 'collapse-inner';
  const list = document.createElement('ul');
  list.className = 'month-entries';
  if (open) fill(list);
  inner.appendChild(list);
  panel.appendChild(inner);
  monthLi.appendChild(toggle);
  monthLi.appendChild(panel);
  parent.appendChild(monthLi);
}

function renderHadLog() {
  if (!hadPanel || !hadList) return;
  const lib = loadLibrary();
  const groups = groupCheckinsByMonth(lib.checkins || []);
  const saved = wishlistOnly(lib).sort((a, b) => (
    normalizeBreweryText(a.brewery).localeCompare(normalizeBreweryText(b.brewery))
    || String(a.beer).localeCompare(String(b.beer))
  ));
  const hasLog = groups.length > 0 || saved.length > 0;
  hadPanel.hidden = !hasLog;
  if (libraryStatus) {
    libraryStatus.hidden = false;
    libraryStatus.textContent = librarySummaryText();
  }
  if (!hasLog) {
    hadList.replaceChildren();
    if (hadCount) hadCount.textContent = '';
    if (hadSummary) hadSummary.innerHTML = '';
    return;
  }

  const all = summarizeCheckins(lib.checkins || []);
  if (hadCount) {
    hadCount.textContent = groups.length ? String(all.count) : String(saved.length);
  }
  if (hadSummary) {
    hadSummary.innerHTML = checkinSummaryHtml(all, { saved: saved.length });
  }

  hadList.replaceChildren();
  for (const group of groups) {
    const open = isHadMonthOpen(group.key, groups);
    const summary = summarizeCheckins(group.checkins);
    const spoken = [
      checkinCountLabel(summary.count),
      summary.avg != null ? `${summary.count === 1 ? fmtRating(summary.avg) : fmtAvg(summary.avg)} average` : '',
      summary.breweries
        ? (summary.breweries === 1 ? '1 brewery' : `${summary.breweries} breweries`)
        : '',
    ].filter(Boolean).join(', ');
    appendMonthGroup(hadList, {
      key: group.key,
      label: monthLabelFromKey(group.key),
      countText: String(summary.count),
      summaryHtml: checkinSummaryHtml(summary),
      spoken,
      open,
      fill(list) {
        for (const checkin of group.checkins) list.appendChild(createCheckinElement(checkin));
      },
    });
  }

  if (saved.length) {
    const open = isHadMonthOpen('saved', groups);
    appendMonthGroup(hadList, {
      key: 'saved',
      label: 'Saved',
      countText: String(saved.length),
      summaryHtml: '<span class="month-note">Wish lists from your account file</span>',
      spoken: `${saved.length} saved beer${saved.length === 1 ? '' : 's'}`,
      open,
      fill(list) {
        for (const item of saved) list.appendChild(createSavedElement(item));
      },
    });
  }
}

window.TappdIn.renderHadLog = renderHadLog;

let locateGeneration = 0;
let isLocating = false;

function fetchWithTimeout(url, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, {
    signal: ctrl.signal,
    headers: { Accept: 'application/json', 'User-Agent': 'tappd-in/0.9 (local beer log)' },
  }).finally(() => clearTimeout(timer));
}

function beginLocating() {
  isLocating = true;
  checkinLocateBtn?.classList.add('is-locating');
  if (checkinLocateBtn) checkinLocateBtn.disabled = true;
  if (checkinLocationStatus) checkinLocationStatus.textContent = 'Finding location…';
}

function endLocating() {
  isLocating = false;
  checkinLocateBtn?.classList.remove('is-locating');
  if (checkinLocateBtn) checkinLocateBtn.disabled = false;
}

function cancelLocating() {
  locateGeneration += 1;
  endLocating();
}

function applyVenueBreweryHint(venueRecord) {
  const brewery = topBreweryForVenue(venueRecord);
  if (!brewery || !checkinBrewery) return;
  if (!checkinBrewery.value.trim()) {
    checkinBrewery.value = brewery;
    if (checkinLocationStatus) {
      checkinLocationStatus.textContent = `Usually ${brewery} here`;
    }
  }
}

function renderNearbyVenueChips(lat, lng) {
  if (!checkinNearbyVenues) return;
  const venues = Object.values(loadLibrary().venues || {})
    .filter((v) => v.lat != null && v.lng != null)
    .map((v) => ({ ...v, distance: distanceMeters(lat, lng, v.lat, v.lng) }))
    .filter((v) => v.distance <= 800)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 5);
  checkinNearbyVenues.innerHTML = '';
  if (!venues.length) {
    checkinNearbyVenues.hidden = true;
    return;
  }
  checkinNearbyVenues.hidden = false;
  for (const venue of venues) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'venue-chip';
    chip.textContent = `${venue.name} · ${fmtDistance(venue.distance)}`;
    chip.addEventListener('click', () => {
      checkinVenue.value = venue.name;
      checkinCity.value = venue.city || '';
      checkinState.value = venue.state || '';
      checkinLat.value = numField(venue.lat);
      checkinLng.value = numField(venue.lng);
      applyVenueBreweryHint(venue);
      if (checkinLocationStatus) checkinLocationStatus.textContent = 'Saved venue nearby';
    });
    checkinNearbyVenues.appendChild(chip);
  }
}

async function reverseGeocodeVenue(latitude, longitude) {
  const generation = locateGeneration;
  beginLocating();
  checkinLat.value = String(latitude);
  checkinLng.value = String(longitude);
  renderNearbyVenueChips(latitude, longitude);
  try {
    const known = findVenueRecord('', latitude, longitude);
    if (known) {
      if (generation !== locateGeneration) return;
      checkinVenue.value = known.name;
      checkinCity.value = known.city || checkinCity.value;
      checkinState.value = known.state || checkinState.value;
      applyVenueBreweryHint(known);
      if (checkinLocationStatus) checkinLocationStatus.textContent = 'Matched a place you’ve checked in';
      return;
    }
    const res = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1`
    );
    if (generation !== locateGeneration) return;
    if (!res.ok) throw new Error('geocode failed');
    const data = await res.json();
    const a = data.address || {};
    const place = data.name
      || a.amenity
      || a.shop
      || a.tourism
      || a.building
      || [a.road, a.neighbourhood].filter(Boolean).join(' ')
      || data.display_name?.split(',')[0]
      || '';
    if (place) checkinVenue.value = place;
    if (a.city || a.town || a.village) checkinCity.value = a.city || a.town || a.village;
    if (a.state) checkinState.value = a.state;
    const matched = findVenueRecord(place, latitude, longitude);
    if (matched) applyVenueBreweryHint(matched);
    if (checkinLocationStatus) {
      checkinLocationStatus.textContent = place ? 'Current location' : 'Coordinates saved — name the venue';
    }
  } catch {
    if (generation !== locateGeneration) return;
    if (!checkinVenue.value.trim()) {
      checkinVenue.value = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
    }
    if (checkinLocationStatus) checkinLocationStatus.textContent = 'Location offline — coordinates only';
  } finally {
    if (generation === locateGeneration) endLocating();
  }
}

function locateCheckinVenue() {
  if (isLocating) return;
  if (!('geolocation' in navigator)) {
    if (checkinLocationStatus) checkinLocationStatus.textContent = 'Geolocation not supported — enter manually';
    return;
  }
  if (editingCheckinId && checkinVenue.value.trim() && !checkinLat.value.trim()) {
    const ok = confirm('Replace this venue with your current location?');
    if (!ok) return;
  }
  const generation = ++locateGeneration;
  beginLocating();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (generation !== locateGeneration) return;
      reverseGeocodeVenue(pos.coords.latitude, pos.coords.longitude);
    },
    () => {
      if (generation !== locateGeneration) return;
      cancelLocating();
      if (checkinLocationStatus) checkinLocationStatus.textContent = 'Location unavailable — enter manually';
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

function maybeSuggestBreweryFromVenue() {
  const lat = parseBounded(checkinLat?.value, { min: -90, max: 90 });
  const lng = parseBounded(checkinLng?.value, { min: -180, max: 180 });
  const venue = findVenueRecord(
    checkinVenue?.value || '',
    lat === undefined ? null : lat,
    lng === undefined ? null : lng
  );
  if (venue) applyVenueBreweryHint(venue);
}

const MAX_CHART_POINTS = 16;
const GRAIN_PERIOD_UNIT = { week: '/wk', month: '/mo', quarter: '/qtr', year: '/yr' };
const GRAIN_ARIA = { week: 'week', month: 'month', quarter: 'quarter', year: 'year' };

function chooseTrendGrain(entriesOldestFirst) {
  const n = entriesOldestFirst.length;
  if (n < 1) return 'week';
  const t0 = checkinTime(entriesOldestFirst[0]);
  const t1 = checkinTime(entriesOldestFirst[n - 1]);
  if (!t0 || !t1) return 'month';
  const days = Math.max(1, (t1 - t0) / 86400000);
  const candidates = [
    { id: 'week', approx: days / 7 },
    { id: 'month', approx: days / 30.44 },
    { id: 'quarter', approx: days / 91.31 },
    { id: 'year', approx: days / 365.25 },
  ];
  for (const candidate of candidates) {
    if (candidate.approx <= MAX_CHART_POINTS) return candidate.id;
  }
  return 'year';
}

function isoWeekBucketKey(date) {
  const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const year = utc.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((utc - yearStart) / 86400000) + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function mondayOfIsoWeekKey(bucketKey) {
  const match = /^(\d{4})-W(\d{2})$/.exec(bucketKey);
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const day = jan4.getUTCDay() || 7;
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - (day - 1) + (week - 1) * 7);
  return new Date(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate());
}

function addLocalDays(date, n) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + n);
  return d;
}

function grainBucketKey(checkin, grain) {
  const d = parseCheckinDate(checkin.createdAt);
  if (!d) return 'unknown';
  const year = d.getFullYear();
  if (grain === 'week') return isoWeekBucketKey(d);
  if (grain === 'month') return `${year}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  if (grain === 'quarter') return `${year}-Q${Math.floor(d.getMonth() / 3) + 1}`;
  return String(year);
}

function seriesSpansYears(checkins) {
  const years = new Set();
  for (const checkin of checkins) {
    const d = parseCheckinDate(checkin.createdAt);
    if (d) years.add(d.getFullYear());
  }
  return years.size > 1;
}

function fmtChartBucketLabel(grain, bucketKey, sample, { includeYear = false } = {}) {
  if (bucketKey === 'unknown') return 'Unknown';
  if (grain === 'week') {
    const d = mondayOfIsoWeekKey(bucketKey) || (sample ? parseCheckinDate(sample.createdAt) : null);
    if (!d) return bucketKey;
    return d.toLocaleString(undefined, includeYear
      ? { month: 'short', day: 'numeric', year: '2-digit' }
      : { month: 'short', day: 'numeric' });
  }
  if (grain === 'month') {
    const [year, month] = bucketKey.split('-').map(Number);
    if (!year || !month) return bucketKey;
    const monthName = new Date(year, month - 1, 1).toLocaleString(undefined, { month: 'short' });
    return includeYear ? `${monthName} '${String(year).slice(2)}` : monthName;
  }
  if (grain === 'quarter') {
    const match = /^(\d{4})-Q([1-4])$/.exec(bucketKey);
    if (!match) return bucketKey;
    return includeYear ? `Q${match[2]} '${String(match[1]).slice(2)}` : `Q${match[2]}`;
  }
  return bucketKey;
}

function weekKeysSpanning(oldestFirst) {
  if (!oldestFirst.length) return [];
  const first = parseCheckinDate(oldestFirst[0].createdAt);
  const last = parseCheckinDate(oldestFirst[oldestFirst.length - 1].createdAt);
  if (!first || !last) return [];
  const keys = [];
  let cursor = mondayOfIsoWeekKey(isoWeekBucketKey(first));
  const endKey = isoWeekBucketKey(last);
  if (!cursor) return [];
  for (let i = 0; i < 400; i += 1) {
    const key = isoWeekBucketKey(cursor);
    keys.push(key);
    if (key === endKey) break;
    cursor = addLocalDays(cursor, 7);
  }
  return keys;
}

function collectBeerTrendSeries(checkinsNewestFirst) {
  const oldestFirst = [...checkinsNewestFirst].reverse();
  if (!oldestFirst.length) {
    return { checkins: [], ratings: [], beers: [], breweries: [], venues: [], grain: 'week' };
  }
  const grain = chooseTrendGrain(oldestFirst);
  const includeYear = seriesSpansYears(oldestFirst);
  const buckets = new Map();
  for (const checkin of oldestFirst) {
    const key = grainBucketKey(checkin, grain);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(checkin);
  }
  const bucketOrder = grain === 'week'
    ? weekKeysSpanning(oldestFirst)
    : [...buckets.keys()];
  const keys = bucketOrder.slice(-MAX_CHART_POINTS);
  const checkins = [];
  const ratings = [];
  const beers = [];
  const breweries = [];
  const venues = [];
  for (const key of keys) {
    const group = buckets.get(key) || [];
    const summary = summarizeCheckins(group);
    const label = fmtChartBucketLabel(grain, key, group[0], { includeYear });
    const point = (value) => ({ value, bucketKey: key, label });
    checkins.push(point(summary.count));
    beers.push(point(summary.beers));
    breweries.push(point(summary.breweries));
    venues.push(point(summary.venues));
    if (summary.avg != null) ratings.push(point(summary.avg));
  }
  return { checkins, ratings, beers, breweries, venues, grain };
}

function seriesStats(points) {
  if (!points.length) return null;
  const values = points.map((p) => p.value);
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    count: values.length,
    avg: sum / values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    last: values[values.length - 1],
    first: values[0],
  };
}

function xAxisLabelIndexes(count) {
  if (count <= 1) return [0];
  if (count === 2) return [0, 1];
  if (count === 3) return [0, 1, 2];
  if (count <= 4) return [...Array(count).keys()];
  return [0, Math.round((count - 1) / 3), Math.round((2 * (count - 1)) / 3), count - 1];
}

function formatTrendDelta(delta, formatValue, avg) {
  const abs = Math.abs(delta);
  const threshold = Math.abs(avg) * 0.02 || 0.05;
  if (abs < threshold) return { text: '→', kind: 'flat' };
  return {
    text: `${delta > 0 ? '↑' : '↓'}${formatValue(abs)}`,
    kind: delta > 0 ? 'up' : 'down',
  };
}

function trendMetaChip(valueText, label, { kind = '' } = {}) {
  const kindClass = kind ? ` trend-chip-${kind}` : '';
  return (
    `<span class="trend-chip${kindClass}">` +
      `<span class="trend-chip-value">${escapeHtml(valueText)}</span>` +
      `<span class="trend-chip-label">${escapeHtml(label)}</span>` +
    `</span>`
  );
}

function trendChartY(value, min, max, height, padY) {
  const range = max - min || 1;
  return height - padY - ((value - min) / range) * (height - padY * 2);
}

function trendChartX(i, count, width) {
  return count === 1 ? width / 2 : (i / (count - 1)) * width;
}

function renderTrendChart(bodyEl, avgEl, {
  points,
  formatValue,
  unitLabel,
  stroke = 'rgba(232, 168, 56, 0.9)',
  fill = '#e8a838',
  ariaName,
  grain = 'month',
  mark = 'dotsLine',
}) {
  if (!bodyEl || !avgEl || !points || points.length < 1) {
    if (bodyEl) bodyEl.innerHTML = '';
    if (avgEl) avgEl.textContent = '';
    return false;
  }
  const recent = points.slice(-MAX_CHART_POINTS);
  const all = seriesStats(points);
  const windowStats = seriesStats(recent);
  const delta = windowStats.last - windowStats.first;
  const deltaInfo = formatTrendDelta(delta, formatValue, windowStats.avg);
  const grainWord = GRAIN_ARIA[grain] || 'period';
  const useColumns = mark === 'columns';
  avgEl.textContent = unitLabel
    ? `Avg ${formatValue(all.avg)} ${unitLabel}`
    : `Avg ${formatValue(all.avg)}`;

  const width = 280;
  const height = 88;
  const padY = 8;
  const min = useColumns ? 0 : windowStats.min;
  const max = useColumns ? Math.max(windowStats.max, 1) : windowStats.max;
  const avgY = trendChartY(windowStats.avg, min, max, height, padY);

  let svgMarks = '';
  if (useColumns) {
    const n = recent.length;
    const slot = width / n;
    const barW = Math.max(2, slot * 0.78);
    svgMarks = recent.map((point, i) => {
      const x = i * slot + (slot - barW) / 2;
      const y = trendChartY(point.value, min, max, height, padY);
      const h = point.value === 0 ? 0 : Math.max(1.5, height - padY - y);
      const opacity = point.value === 0 ? 0.22 : 0.9;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}"
        rx="2" fill="${fill}" opacity="${opacity}" />`;
    }).join('');
  } else {
    const coords = recent.map((point, i) => ({
      x: trendChartX(i, recent.length, width),
      y: trendChartY(point.value, min, max, height, padY),
    }));
    const pointsAttr = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const dots = coords.map((c, i) => {
      const isLast = i === coords.length - 1;
      return `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${isLast ? 3.5 : 2.8}"
        fill="${fill}" opacity="${isLast ? 1 : 0.85}" />`;
    }).join('');
    svgMarks = `
      ${coords.length >= 2 ? `<polyline fill="none" stroke="${stroke}" stroke-width="1.75"
        stroke-linecap="round" stroke-linejoin="round" points="${pointsAttr}" opacity="0.85" />` : ''}
      ${dots}
    `;
  }

  const xLabels = xAxisLabelIndexes(recent.length).map((i) => {
    const pct = recent.length === 1 ? 50 : (i / (recent.length - 1)) * 100;
    return `<span style="left:${pct.toFixed(2)}%">${escapeHtml(recent[i].label)}</span>`;
  }).join('');

  const metaHtml = recent.length === 1
    ? trendMetaChip(formatValue(windowStats.last), 'now', { kind: 'now' })
    : [
      trendMetaChip(formatValue(windowStats.max), 'high', { kind: 'high' }),
      trendMetaChip(formatValue(windowStats.min), 'low', { kind: 'low' }),
      trendMetaChip(formatValue(windowStats.last), 'now', { kind: 'now' }),
      trendMetaChip(deltaInfo.text, 'change', { kind: deltaInfo.kind }),
    ].join('');

  bodyEl.setAttribute(
    'aria-label',
    `${ariaName} by ${grainWord} over ${recent.length} ${grainWord}${recent.length === 1 ? '' : 's'}. Latest ${formatValue(windowStats.last)}, average ${formatValue(windowStats.avg)}.`
  );
  bodyEl.innerHTML = `
    <div class="trend-chart-plot">
      <div class="trend-chart-scale" aria-hidden="true">
        <span>${escapeHtml(formatValue(max))}</span>
        <span>${escapeHtml(formatValue(windowStats.avg))}</span>
        <span>${escapeHtml(formatValue(min))}</span>
      </div>
      <div class="trend-chart-svg-wrap">
        <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <line x1="0" y1="${avgY.toFixed(1)}" x2="${width}" y2="${avgY.toFixed(1)}"
            stroke="rgba(168, 152, 128, 0.35)" stroke-width="1" stroke-dasharray="4 4" />
          ${svgMarks}
        </svg>
        <div class="trend-chart-x" aria-hidden="true">${xLabels}</div>
      </div>
    </div>
    <p class="trend-chart-meta">${metaHtml}</p>
  `;
  return true;
}

function renderTrends() {
  const checkins = [...(loadLibrary().checkins || [])].sort((a, b) => checkinTime(b) - checkinTime(a));
  const series = collectBeerTrendSeries(checkins);
  const period = GRAIN_PERIOD_UNIT[series.grain] || '/mo';
  const intFmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

  const checkinsOk = renderTrendChart(chartCheckinsBodyEl, chartCheckinsAvgEl, {
    points: series.checkins,
    formatValue: intFmt,
    unitLabel: period,
    stroke: 'rgba(200, 160, 255, 0.95)',
    fill: '#c8a0ff',
    ariaName: 'Check-ins',
    grain: series.grain,
    mark: 'columns',
  });
  const ratingOk = renderTrendChart(chartRatingBodyEl, chartRatingAvgEl, {
    points: series.ratings,
    formatValue: (n) => fmtAvg(n) || fmtRating(n) || '0',
    unitLabel: '',
    stroke: 'rgba(232, 168, 56, 0.95)',
    fill: '#e8a838',
    ariaName: 'Average rating',
    grain: series.grain,
    mark: 'dotsLine',
  });
  const beersOk = renderTrendChart(chartBeersBodyEl, chartBeersAvgEl, {
    points: series.beers,
    formatValue: intFmt,
    unitLabel: period,
    stroke: 'rgba(120, 210, 160, 0.95)',
    fill: '#78d2a0',
    ariaName: 'Unique beers',
    grain: series.grain,
    mark: 'columns',
  });
  const breweriesOk = renderTrendChart(chartBreweriesBodyEl, chartBreweriesAvgEl, {
    points: series.breweries,
    formatValue: intFmt,
    unitLabel: period,
    stroke: 'rgba(110, 180, 255, 0.95)',
    fill: '#6eb4ff',
    ariaName: 'Breweries',
    grain: series.grain,
    mark: 'columns',
  });
  const venuesOk = series.venues.some((p) => p.value > 0) && renderTrendChart(chartVenuesBodyEl, chartVenuesAvgEl, {
    points: series.venues,
    formatValue: intFmt,
    unitLabel: period,
    stroke: 'rgba(255, 180, 70, 0.95)',
    fill: '#ffb446',
    ariaName: 'Venues',
    grain: series.grain,
    mark: 'columns',
  });

  if (chartCheckinsEl) chartCheckinsEl.hidden = !checkinsOk;
  if (chartRatingEl) chartRatingEl.hidden = !ratingOk;
  if (chartBeersEl) chartBeersEl.hidden = !beersOk;
  if (chartBreweriesEl) chartBreweriesEl.hidden = !breweriesOk;
  if (chartVenuesEl) chartVenuesEl.hidden = !venuesOk;

  const any = checkinsOk || ratingOk || beersOk || breweriesOk || venuesOk;
  if (trendsContent) trendsContent.hidden = !any;
  if (trendsEmpty) trendsEmpty.hidden = any;
}

let selectedBrowseBrewery = '';
let breweryBrowseFilter = '';

function loggedBreweryStatsList() {
  const byKey = new Map();
  for (const checkin of loadLibrary().checkins || []) {
    const name = shortBreweryName(checkin.brewery || checkin.breweryFull || '');
    const key = normalizeBreweryText(name);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey.values()]
    .map((name) => breweryStats(name))
    .filter((s) => s.beerCount > 0);
}

function sortBreweryBrowseList(list, sort) {
  const mode = BREWERY_BROWSE_SORTS.has(sort) ? sort : 'name';
  const rows = [...(list || [])];
  if (mode === 'rating') {
    rows.sort((a, b) => (
      (b.avg ?? -1) - (a.avg ?? -1)
      || b.beerCount - a.beerCount
      || a.name.localeCompare(b.name)
    ));
  } else if (mode === 'beers') {
    rows.sort((a, b) => (
      b.beerCount - a.beerCount
      || (b.avg ?? -1) - (a.avg ?? -1)
      || a.name.localeCompare(b.name)
    ));
  } else {
    rows.sort((a, b) => a.name.localeCompare(b.name) || b.beerCount - a.beerCount);
  }
  return rows;
}

function syncBreweryBrowseSortPills(sort) {
  const mode = BREWERY_BROWSE_SORTS.has(sort) ? sort : 'name';
  document.querySelectorAll('.sort-pill[data-sort]').forEach((btn) => {
    const on = btn.getAttribute('data-sort') === mode;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function closeBreweryBrowseDetail() {
  selectedBrowseBrewery = '';
  if (breweryBrowseDetail) breweryBrowseDetail.hidden = true;
  if (breweryBrowseListWrap) breweryBrowseListWrap.hidden = false;
}

function openBreweryBrowseDetail(name) {
  const stats = breweryStats(name);
  if (!stats.beerCount || !breweryBrowseDetail) return;
  selectedBrowseBrewery = stats.name;
  if (breweryBrowseListWrap) breweryBrowseListWrap.hidden = true;
  breweryBrowseDetail.hidden = false;
  if (breweryBrowseName) breweryBrowseName.textContent = stats.name;
  if (breweryBrowseStats) {
    const bits = [];
    bits.push(hadStatHtml(
      'checkins',
      String(stats.checkins),
      stats.checkins === 1 ? 'check-in' : 'check-ins'
    ));
    bits.push(hadStatHtml(
      'beers',
      String(stats.beerCount),
      stats.beerCount === 1 ? 'beer' : 'beers'
    ));
    if (stats.avg != null) {
      bits.push(hadStatHtml('rating', fmtAvg(stats.avg) || fmtRating(stats.avg), 'avg'));
    }
    breweryBrowseStats.innerHTML = bits.join('');
  }
  if (breweryBrowseBeers) {
    breweryBrowseBeers.innerHTML = stats.beers.map((item) => {
      const rating = item.rating != null ? fmtRating(item.rating) : '';
      const when = fmtCheckinWhen(item.lastHad);
      const checkins = item.checkins > 1 ? `${item.checkins}×` : '';
      return (
        `<li class="brewery-browse-beer">` +
          `<span class="brewery-browse-beer-name">${escapeHtml(item.beer)}</span>` +
          `<span class="brewery-browse-beer-meta">` +
            (rating ? `<span class="brewery-browse-beer-rating">${escapeHtml(rating)}</span>` : '') +
            (checkins ? `<span>${escapeHtml(checkins)}</span>` : '') +
            (when ? `<span>${escapeHtml(when)}</span>` : '') +
          `</span>` +
        `</li>`
      );
    }).join('');
  }
}

function renderBreweryBrowse() {
  if (!breweryBrowseList) return;
  const settings = loadSettings();
  const sort = settings.breweryBrowseSort || 'name';
  syncBreweryBrowseSortPills(sort);
  if (breweryBrowseFilterInput && breweryBrowseFilterInput.value !== breweryBrowseFilter) {
    // Keep the field in sync when re-rendering from elsewhere.
    if (!document.activeElement || document.activeElement !== breweryBrowseFilterInput) {
      breweryBrowseFilterInput.value = breweryBrowseFilter;
    }
  }

  const all = loggedBreweryStatsList();
  const q = normalizeMatchText(breweryBrowseFilter);
  const filtered = q
    ? all.filter((s) => normalizeMatchText(s.name).includes(q) || normalizeBreweryText(s.name).includes(q))
    : all;
  const list = sortBreweryBrowseList(filtered, sort);

  if (breweryBrowseCount) {
    breweryBrowseCount.textContent = all.length
      ? (q ? `${list.length}/${all.length}` : String(all.length))
      : '';
  }
  if (breweriesEmpty) breweriesEmpty.hidden = all.length > 0;
  if (breweriesFilterEmpty) {
    breweriesFilterEmpty.hidden = !(all.length && q && !list.length);
  }
  if (!all.length) {
    breweryBrowseList.innerHTML = '';
    closeBreweryBrowseDetail();
    return;
  }
  breweryBrowseList.innerHTML = list.map((stats) => {
    const avg = stats.avg != null ? (fmtAvg(stats.avg) || fmtRating(stats.avg)) : '';
    const beerLabel = `${stats.beerCount} beer${stats.beerCount === 1 ? '' : 's'}`;
    return (
      `<li>` +
        `<button type="button" class="brewery-browse-row" data-brewery="${escapeHtml(stats.name)}">` +
          `<span class="brewery-browse-row-name">${escapeHtml(stats.name)}</span>` +
          `<span class="brewery-browse-row-meta">` +
            (avg ? `<span class="brewery-browse-row-avg">${escapeHtml(avg)}</span>` : '') +
            `<span>${escapeHtml(beerLabel)}</span>` +
          `</span>` +
        `</button>` +
      `</li>`
    );
  }).join('');
  if (selectedBrowseBrewery) {
    const still = all.some((s) => normalizeBreweryText(s.name) === normalizeBreweryText(selectedBrowseBrewery));
    if (still) openBreweryBrowseDetail(selectedBrowseBrewery);
    else closeBreweryBrowseDetail();
  } else {
    closeBreweryBrowseDetail();
  }
}

function queueBreweryFromBrowse(name) {
  const brewery = shortBreweryName(name);
  if (!brewery) return;
  activeBrewery = brewery;
  activeBreweryFull = breweryFullFromInput(name) || libraryBreweryFull(brewery) || '';
  breweryField.value = brewery;
  breweryShelfOpen = true;
  syncBreweryChip();
  refreshBeerSuggest();
  showPage('log');
  beerField.focus();
  setHint(entryStatus, `${brewery} — add a beer or pick one below.`);
}

function showPage(page) {
  const onTrends = page === 'trends';
  const onBreweries = page === 'breweries';
  const onLog = !onTrends && !onBreweries;
  if (pageLog) pageLog.hidden = !onLog;
  if (pageBreweries) pageBreweries.hidden = !onBreweries;
  if (pageTrends) pageTrends.hidden = !onTrends;
  navLog?.classList.toggle('is-active', onLog);
  navBreweries?.classList.toggle('is-active', onBreweries);
  navTrends?.classList.toggle('is-active', onTrends);
  navLog?.removeAttribute('aria-current');
  navBreweries?.removeAttribute('aria-current');
  navTrends?.removeAttribute('aria-current');
  if (onTrends) {
    navTrends?.setAttribute('aria-current', 'page');
    renderTrends();
  } else if (onBreweries) {
    navBreweries?.setAttribute('aria-current', 'page');
    renderBreweryBrowse();
  } else {
    navLog?.setAttribute('aria-current', 'page');
  }
}

function refreshAfterLibraryChange() {
  closeCheckinEditor();
  migrateBreweryHistory();
  syncBreweryChip();
  renderSession();
  renderHadLog();
  if (!pageTrends?.hidden) renderTrends();
  if (!pageBreweries?.hidden) renderBreweryBrowse();
}

checkinAdvancedToggle?.addEventListener('click', () => {
  const opening = checkinAdvanced.hidden || !checkinAdvanced.classList.contains('is-open');
  setCollapsibleOpen(checkinAdvanced, opening);
  checkinAdvancedToggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
});

checkinDoneBtn?.addEventListener('click', () => {
  closeCheckinEditor();
  renderHadLog();
});

checkinEditor?.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!saveOpenCheckin()) return;
  closeCheckinEditor();
  renderSession();
  renderHadLog();
});

checkinDeleteBtn?.addEventListener('click', () => {
  if (!editingCheckinId) return;
  if (!confirm('Remove this check-in from this device?')) return;
  removeOpenCheckin();
  closeCheckinEditor();
  renderSession();
  renderHadLog();
});

hadList?.addEventListener('click', (e) => {
  if (e.target.closest('.month-toggle, a')) return;
  const li = e.target.closest('.entry[data-id]');
  if (!li) return;
  openCheckinEditor(li.dataset.id);
});

hadList?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const li = e.target.closest?.('.entry[data-id]');
  if (!li || e.target !== li) return;
  e.preventDefault();
  openCheckinEditor(li.dataset.id);
});

importExportBtn?.addEventListener('click', () => importExportInput?.click());
importExportInput?.addEventListener('change', async () => {
  const files = [...(importExportInput.files || [])];
  if (!files.length) return;
  let wishN = 0;
  const csvParts = [];
  try {
    for (const file of files) {
      const text = await file.text();
      const trimmed = text.trim();
      const isAccount = /\.json$/i.test(file.name) && !/"tappdInCapture"|data-checkin-id/i.test(trimmed);
      const isCapture = /"tappdInCapture"/.test(trimmed) || /data-checkin-id/i.test(trimmed);
      if (isCapture) {
        csvParts.push(describeCheckinImport(importCapturedCheckins(text)));
      } else if (isAccount || (trimmed.startsWith('{') && /custom_lists/.test(trimmed))) {
        const r = importAccountJson(text);
        wishN += r.wish || 0;
      } else {
        csvParts.push(describeCheckinImport(importCheckinsCsv(text)));
      }
    }
    refreshAfterLibraryChange();
    const parts = csvParts.filter(Boolean);
    if (wishN) parts.push(`Noted ${wishN} saved beer${wishN === 1 ? '' : 's'}`);
    const newest = groupCheckinsByMonth(loadLibrary().checkins || [])[0];
    if (newest) hadMonthOpen.set(newest.key, true);
    renderHadLog();
    setHint(settingsStatus, `${parts.join('. ') || 'Nothing new in that file'}.`, 'ok');
  } catch (err) {
    setHint(settingsStatus, err?.message || 'Import failed', 'error');
  }
  importExportInput.value = '';
});

async function applyPastedCheckins(text) {
  const r = importCapturedCheckins(text);
  if (capturePaste) {
    capturePaste.value = '';
    capturePaste.hidden = true;
  }
  refreshAfterLibraryChange();
  const newest = groupCheckinsByMonth(loadLibrary().checkins || [])[0];
  if (newest) hadMonthOpen.set(newest.key, true);
  renderHadLog();
  setHint(settingsStatus, `${describeCheckinImport(r) || 'Check-ins saved'}.`, 'ok');
}

openUntappdProfileBtn?.addEventListener('click', () => {
  const user = untappdUsername(untappdUserInput?.value || '');
  if (!user) {
    setHint(settingsStatus, 'Enter your Untappd username or profile URL.', 'error');
    return;
  }
  const prev = loadSettings();
  saveSettings({ ...prev, untappdUser: untappdUserInput?.value?.trim() || user });
  window.open(`https://untappd.com/user/${encodeURIComponent(user)}`, '_blank', 'noopener');
});

copyCaptureBtn?.addEventListener('click', async () => {
  const url = untappdCaptureBookmarklet();
  try {
    await navigator.clipboard.writeText(url);
    setHint(settingsStatus, 'Bookmark copied. Save it as a bookmark, then run it on your Untappd profile.', 'ok');
  } catch {
    if (capturePaste) {
      capturePaste.hidden = false;
      capturePaste.value = url;
    }
    setHint(settingsStatus, 'Clipboard blocked. The bookmark is in the box — copy it from there.', 'error');
  }
});

syncCheckinsBtn?.addEventListener('click', async () => {
  const user = untappdUsername(untappdUserInput?.value || '');
  if (!user) {
    setHint(settingsStatus, 'Enter your Untappd username or profile URL.', 'error');
    return;
  }
  const prev = loadSettings();
  saveSettings({ ...prev, untappdUser: untappdUserInput?.value?.trim() || user });
  setHint(settingsStatus, 'Reading your public Untappd profile…');
  syncCheckinsBtn.disabled = true;
  try {
    const base = (prev.resolveUrl || DEFAULT_RESOLVE_URL).replace(/\/resolve\/?$/, '/checkins');
    const endpoint = new URL(base);
    endpoint.searchParams.set('user', user);
    const res = await fetch(endpoint.href, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Profile fetch failed (${res.status})`);
    const checkins = Array.isArray(data.checkins) ? data.checkins : [];
    if (!checkins.length) {
      throw new Error('No public check-ins on that profile. Use the capture bookmark while signed in.');
    }
    const imported = importCapturedCheckins(JSON.stringify({ tappdInCapture: 1, checkins }));
    refreshAfterLibraryChange();
    const newest = groupCheckinsByMonth(loadLibrary().checkins || [])[0];
    if (newest) hadMonthOpen.set(newest.key, true);
    renderHadLog();
    const summary = describeCheckinImport(imported) || 'Check-ins saved';
    const limit = data.partial ? ' Public profile only — sign in and use the bookmark for more.' : '';
    setHint(settingsStatus, `${summary}.${limit}`, 'ok');
  } catch (err) {
    setHint(settingsStatus, err?.message || 'Could not read that profile', 'error');
  } finally {
    syncCheckinsBtn.disabled = false;
  }
});

pasteCheckinsBtn?.addEventListener('click', async () => {
  let text = capturePaste?.value?.trim() || '';
  if (!text && navigator.clipboard?.readText) {
    try {
      text = (await navigator.clipboard.readText()).trim();
    } catch {
      text = '';
    }
  }
  if (!text) {
    if (capturePaste) capturePaste.hidden = false;
    setHint(settingsStatus, 'Paste the copied check-ins, then tap Paste check-ins again.', 'error');
    return;
  }
  try {
    await applyPastedCheckins(text);
  } catch (err) {
    if (capturePaste) capturePaste.hidden = false;
    setHint(settingsStatus, err?.message || 'Could not read those check-ins', 'error');
  }
});

// --- Service worker: offline caching only. Updates apply via pull-to-refresh. ---
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}

// --- Pull-to-refresh: check for + apply an update (Gassy-style) ---
const ptrIndicator = document.getElementById('ptr-indicator');
const appContent = document.getElementById('app-content');
const PTR_THRESHOLD = 70;
const PTR_MAX = 110;
let ptrStartY = null;
let ptrPulling = false;
let ptrReady = false;
let ptrRefreshing = false;

document.addEventListener('touchstart', (e) => {
  if (ptrRefreshing) return;
  if (window.scrollY <= 0) {
    ptrStartY = e.touches[0].clientY;
    ptrPulling = true;
  }
}, { passive: true });

document.addEventListener('touchmove', (e) => {
  if (!ptrPulling || ptrStartY == null) return;
  const delta = e.touches[0].clientY - ptrStartY;
  if (delta > 0 && window.scrollY <= 0) {
    e.preventDefault();
    const pull = Math.min(delta * 0.55, PTR_MAX);
    ptrReady = pull >= PTR_THRESHOLD;
    if (prefersReducedMotion()) {
      ptrIndicator.style.opacity = ptrReady ? '1' : '0.35';
      return;
    }
    appContent.classList.add('ptr-dragging');
    ptrIndicator.classList.add('ptr-dragging');
    appContent.style.transform = `translateY(${pull}px)`;
    ptrIndicator.style.transform = `translateY(${pull - 30}px)`;
    ptrIndicator.style.opacity = String(Math.min(pull / PTR_THRESHOLD, 1));
  } else {
    ptrPulling = false;
  }
}, { passive: false });

document.addEventListener('touchend', () => {
  if (!ptrPulling) return;
  ptrPulling = false;
  appContent.classList.remove('ptr-dragging');
  ptrIndicator.classList.remove('ptr-dragging');
  if (ptrReady) {
    triggerPullRefresh();
  } else {
    appContent.style.transform = '';
    ptrIndicator.style.transform = '';
    ptrIndicator.style.opacity = '';
  }
  ptrReady = false;
});

async function triggerPullRefresh() {
  ptrRefreshing = true;
  ptrIndicator.style.opacity = '1';
  if (!prefersReducedMotion()) {
    ptrIndicator.classList.add('ptr-spinning');
    appContent.style.transform = 'translateY(56px)';
    ptrIndicator.style.transform = 'translateY(24px)';
  }

  try {
    await Promise.allSettled([
      fetch('manifest.webmanifest', { cache: 'reload' }),
      fetch('index.html', { cache: 'reload' }),
      fetch('app.js', { cache: 'reload' }),
      fetch('style.css', { cache: 'reload' }),
      fetch('sw.js', { cache: 'reload' }),
      fetch('icons/icon-192.png', { cache: 'reload' }),
      fetch('icons/icon-512.png', { cache: 'reload' }),
      fetch('icons/apple-touch-icon.png', { cache: 'reload' }),
      fetch('icons/favicon-32.png', { cache: 'reload' }),
    ]);
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.update();
        const worker = reg.waiting || reg.installing;
        if (worker) {
          worker.postMessage('SKIP_WAITING');
          await new Promise((resolve) => {
            let done = false;
            navigator.serviceWorker.addEventListener('controllerchange', () => {
              done = true;
              resolve();
            }, { once: true });
            setTimeout(() => { if (!done) resolve(); }, 1500);
          });
        }
      }
    }
  } catch {
    // Network or SW issue — fall through to a plain reload.
  }
  window.location.reload();
}
