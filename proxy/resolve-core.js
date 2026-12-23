/**
 * Pure Untappd resolve helpers (shared by Worker + unit tests).
 * No secrets, no fetch — provider I/O stays in resolve-worker.js.
 */

/** /b/{slug}/{id} with optional trailing path (/photos, /nearby, …). */
const BEER_PATH_RE = /^\/b\/([a-z0-9-]+)\/(\d+)(?:\/|$)/i;
const BEER_URL_IN_TEXT_RE =
  /https?:\/\/(?:www\.)?untappd\.com\/b\/([a-z0-9-]+)\/(\d+)/gi;

export function stripDiacritics(s) {
  return String(s || '').normalize('NFD').replace(/\p{M}/gu, '');
}

export function normalizeMatchText(s) {
  let t = stripDiacritics(s).toLowerCase();
  t = t.replace(/&/g, ' and ');
  t = t.replace(/\b(the|brewing|brewery|brew|co|company|llc|inc)\b/g, ' ');
  t = t.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t;
}

export function tokenList(s) {
  // Keep single letters (e.g. "X" in "X-Raying …") — length>1 filter dropped them.
  return normalizeMatchText(s).split(' ').filter((w) => w.length > 1 || /^[a-z]$/.test(w));
}

/** Levenshtein for short OCR/typo soft-matches (e.g. racau → rakau). */
export function editDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (s === t) return 0;
  const m = s.length;
  const n = t.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function tokensSoftMatch(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  return editDistance(a, b) <= 1;
}

export function slugToWords(slug) {
  return normalizeMatchText(String(slug || '').replace(/-/g, ' '));
}

/** Strip Untappd chrome from search titles ("| Photos", etc.). */
export function cleanUntappdTitle(title) {
  let t = String(title || '').trim();
  if (!t) return '';
  t = t.replace(/\s*[|·•]\s*Photos?\b/gi, '');
  t = t.replace(/\s*[|·•]\s*Untappd\b/gi, '');
  t = t.replace(/\s+on\s+Untappd\s*$/i, '');
  t = t.replace(/\s{2,}/g, ' ').trim();
  return t;
}

/** Split cleaned "{Beer} - {Brewery}" titles Untappd uses in search. */
export function parseTitleParts(title) {
  const t = cleanUntappdTitle(title);
  if (t.includes(' - ')) {
    const beer = t.split(' - ')[0].trim();
    let brewery = t.slice(t.indexOf(' - ') + 3).trim();
    brewery = brewery.replace(/\s*[|·•].*$/, '').replace(/\s*-\s*Untappd\s*$/i, '').trim();
    return { beer, brewery };
  }
  return { beer: t, brewery: '' };
}

/**
 * Accept beer pages with www, query strings, and extra path segments.
 * Ignore checkins, venues, brewery-only pages.
 */
export function parseUntappdBeerUrl(input) {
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
  if (/^\/user\//i.test(url.pathname) || /^\/v\//i.test(url.pathname)) return null;
  if (/^\/w\//i.test(url.pathname)) return null; // brewery pages
  const m = BEER_PATH_RE.exec(url.pathname);
  if (!m) return null;
  const slug = m[1].toLowerCase();
  const id = m[2];
  return {
    slug,
    id,
    url: `https://untappd.com/b/${slug}/${id}`,
  };
}

export function extractBeerUrlsFromText(...parts) {
  const text = parts.filter(Boolean).join(' ');
  const found = [];
  let m;
  const re = new RegExp(BEER_URL_IN_TEXT_RE.source, 'gi');
  while ((m = re.exec(text)) !== null) {
    const parsed = parseUntappdBeerUrl(m[0]);
    if (parsed) found.push(parsed);
  }
  return found;
}

/**
 * Bare colloquial names ("Mortalis") miss Untappd titles that include
 * "Brewing Company" / "Beer Co". Keep the typed form first, then expand.
 */
const BREWERY_SEARCH_SUFFIXES = [
  'Brewing Company',
  'Brewing Co',
  'Brewery',
  'Beer Company',
  'Beer Co',
];

export function breweryLooksBare(name) {
  return !/\b(brewing|brewery|beer|company|co)\b/i.test(String(name || ''));
}

export function brewerySearchForms(brewery) {
  const b = String(brewery || '').trim();
  if (!b) return [];
  const forms = [b];
  if (breweryLooksBare(b)) {
    for (const suffix of BREWERY_SEARCH_SUFFIXES) forms.push(`${b} ${suffix}`);
  }
  return forms;
}

export function buildQueryVariants(brewery, beer) {
  const beerName = String(beer || '').trim();
  const forms = brewerySearchForms(brewery);
  const primary = forms[0] || '';
  // Prefer a suffixed form for title-shaped queries Untappd indexes.
  const rich = forms[1] || primary;
  // Up to 5 variants; one multi-query Search request bills as one.
  // Include an unquoted title-shaped query — brand-new beers often miss when
  // only the quoted "{Beer} - {Brewery}" form is tried.
  return [
    `${rich} ${beerName} untappd`,
    `${beerName} ${rich} untappd.com/b`,
    `${beerName} - ${rich} untappd`,
    `${beerName} by ${primary}`,
    `"${beerName}" "${primary}" untappd.com/b`,
  ].filter(Boolean).slice(0, 5);
}

function hasPhrase(haystack, phrase) {
  if (!phrase) return false;
  return ` ${haystack} `.includes(` ${phrase} `);
}

/**
 * Exact beer-name preference with penalties for extra/missing tokens.
 * Brewery match required (tolerant of brewing/co stripping via normalize).
 */
export function scoreCandidate(brewery, beer, parsed, title) {
  const beerNorm = normalizeMatchText(beer);
  const brewTokens = tokenList(brewery);
  const beerTokens = tokenList(beer);
  if (!beerTokens.length) return 0;

  const slugWords = slugToWords(parsed.slug);
  const slugTokenList = slugWords.split(' ').filter(Boolean);
  const titleNorm = normalizeMatchText(title || '');
  // Untappd titles: "{Beer} - {Brewery}"
  const titleBeer = titleNorm.includes(' - ')
    ? titleNorm.split(' - ')[0].trim()
    : titleNorm;

  // Brewery required in slug or title
  const brewOk = !brewTokens.length
    || brewTokens.some((t) => slugWords.includes(t) || titleNorm.includes(t));
  if (!brewOk) return 0;

  const titleBeerTokens = titleBeer.split(' ').filter(Boolean);
  const beerHits = beerTokens.filter((t) =>
    slugTokenList.some((s) => tokensSoftMatch(s, t))
    || titleBeerTokens.some((s) => tokensSoftMatch(s, t))
  ).length;
  const beerCoverage = beerHits / beerTokens.length;

  // Extra tokens in slug/title-beer beyond brewery+beer (e.g. "double", "nothing")
  const expected = new Set([...brewTokens, ...beerTokens]);
  // "beer" appears in Untappd slugs as "…-beer-company-…" filler — not a look-alike token
  const noise = new Set(['ipa', 'dipa', 'neipa', 'ale', 'lager', 'stout', 'sour', 'hazy', 'beer']);
  const slugExtras = slugTokenList.filter((t) => !expected.has(t) && !noise.has(t) && t.length > 2);
  const titleExtras = titleBeer.split(' ').filter((t) => t && !expected.has(t) && !noise.has(t) && t.length > 2);

  let score = beerCoverage * 0.7;

  const beerPortion = beerPortionFromSlug(parsed.slug, brewery);
  const softPortion = beerPortionSoftEqual(beerPortion, beerNorm);
  const softTitle = beerPortionSoftEqual(titleBeer, beerNorm);

  // Exact beer portion of slug / title — "something mosaic" ≠ "double something mosaic"
  if (beerPortion === beerNorm || titleBeer === beerNorm) {
    score += 0.55;
  } else if (softPortion || softTitle) {
    score += 0.5; // OCR/typo near-exact (racau ≈ rakau)
  } else if (hasPhrase(titleBeer, beerNorm) && titleExtras.length === 0) {
    score += 0.35;
  }

  // Penalize look-alikes hard (extra words in beer portion / title)
  score -= slugExtras.length * 0.35;
  score -= titleExtras.length * 0.2;
  score -= (1 - beerCoverage) * 0.4;
  if (
    beerPortion
    && beerPortion !== beerNorm
    && !softPortion
    && beerNorm
    && beerPortion.includes(beerNorm)
  ) {
    score -= 0.4; // subset look-alike with prefixes like "double"
  }

  if (brewTokens.every((t) => slugWords.includes(t) || titleNorm.includes(t))) {
    score += 0.08;
  }

  return Math.max(0, Math.min(score, 1.35));
}

/** Slug filler after brewery name in Untappd paths (…-beer-company-…). */
const SLUG_FILLER = new Set(['beer', 'brewing', 'brewery', 'brew', 'co', 'company', 'llc', 'inc']);

/** Beer tokens in slug after stripping brewery + filler + trailing numeric variants. */
export function beerPortionFromSlug(slug, brewery) {
  const brewTokens = new Set(tokenList(brewery));
  let parts = slugToWords(slug).split(' ').filter(Boolean);
  while (parts.length && (brewTokens.has(parts[0]) || SLUG_FILLER.has(parts[0]))) {
    parts.shift();
  }
  while (parts.length && /^\d+$/.test(parts[parts.length - 1])) parts.pop();
  return parts.join(' ');
}

/** Token-wise soft equality (edit distance ≤1 on tokens length ≥4). */
export function beerPortionSoftEqual(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const ta = a.split(' ').filter(Boolean);
  const tb = b.split(' ').filter(Boolean);
  if (ta.length !== tb.length) return false;
  return ta.every((tok, i) => tokensSoftMatch(tok, tb[i]));
}

export function isConfident(best, second, beer, brewery) {
  if (!best || best.score < 0.72) return false;
  // Exact / soft beer portion of slug (not a look-alike like "double something mosaic")
  if (beer && brewery) {
    const portion = beerPortionFromSlug(best.slug, brewery);
    const beerNorm = normalizeMatchText(beer);
    if ((portion === beerNorm || beerPortionSoftEqual(portion, beerNorm)) && best.score >= 0.72) {
      return true;
    }
  }
  if (!second) return true;
  return best.score - second.score >= 0.08 || best.score >= 0.95;
}

/** One strong query per beer — used when batching up to 5 beers in one Search call. */
export function buildBatchQuery(brewery, beer) {
  const forms = brewerySearchForms(brewery);
  // Prefer "... Brewing Company" when the client only sent the short display name.
  const b = forms[1] || forms[0] || '';
  const beerName = String(beer || '').trim();
  // Unquoted — quoted OCR typos (racau) over-constrain the provider.
  return `${b} ${beerName} untappd`;
}

/** Preserve Perplexity multi-query grouping: results[i] ↔ queries[i]. */
export function groupProviderResults(payload) {
  const r = payload && payload.results;
  if (!Array.isArray(r)) return [];
  if (r.length && Array.isArray(r[0])) return r.map((g) => (Array.isArray(g) ? g : []));
  if (r.length && r[0] && typeof r[0] === 'object' && Array.isArray(r[0].results)) {
    return r.map((g) => g.results || []);
  }
  return [r];
}

export function untappdSearchWebUrl(brewery, beer) {
  const q = [brewery, beer].map((s) => String(s || '').trim()).filter(Boolean).join(' ');
  const url = new URL('https://untappd.com/search');
  url.searchParams.set('q', q);
  url.searchParams.set('type', 'beer');
  return url.href;
}

/**
 * Untappd’s public site search uses Algolia with a browser search-only key
 * embedded in the page (same keys any visitor’s browser uses). Primary resolve
 * path; Perplexity is the fallback for typos / messy OCR.
 * Seed values are refreshed from untappd.com/search HTML when they rotate.
 */
export const UNTAPPD_ALGOLIA = {
  appId: '9WBO4RQ3HO',
  searchKey: '1d347324d67ec472bb7132c66aead485',
  index: 'beer',
};

/** Parse `window.UNTAPPD_SEARCH_CONFIG = {…}` from Untappd search HTML. */
export function parseUntappdSearchConfig(html) {
  const m = String(html || '').match(/window\.UNTAPPD_SEARCH_CONFIG\s*=\s*(\{[\s\S]*?\});/);
  if (!m) return null;
  try {
    const cfg = JSON.parse(m[1]);
    const appId = String(cfg.appId || '').trim();
    const searchKey = String(cfg.searchKey || '').trim();
    const index = String(cfg.indexes?.beer?.all || 'beer').trim() || 'beer';
    if (!appId || !searchKey) return null;
    return { appId, searchKey, index };
  } catch {
    return null;
  }
}

/** Map an Untappd Algolia beer hit → /b/{slug}/{id} candidate fields. */
export function untappdUrlFromAlgoliaHit(hit) {
  if (!hit || typeof hit !== 'object') return null;
  const slug = String(hit.beer_slug || '').toLowerCase().trim();
  const id = String(hit.bid || hit.objectID || '').trim();
  const beerName = String(hit.beer_name || '').trim();
  const breweryName = String(hit.brewery_name || '').trim();
  if (!slug || !id || !/^\d+$/.test(id)) return null;
  return {
    slug,
    id,
    url: `https://untappd.com/b/${slug}/${id}`,
    title: beerName && breweryName ? `${beerName} - ${breweryName}` : (beerName || slug),
    beerName,
    breweryName,
  };
}

/**
 * Score Algolia hits with the same matcher as Perplexity pages.
 * A single Untappd search hit that covers brewery + beer is treated as confident
 * (matches the common “Search Untappd shows exactly one result” case).
 */
export function scoreUntappdSearchHits(brewery, beer, hits) {
  const scored = [];
  for (const hit of hits || []) {
    const parsed = untappdUrlFromAlgoliaHit(hit);
    if (!parsed) continue;
    const score = scoreCandidate(brewery, beer, parsed, parsed.title);
    if (score <= 0) continue;
    scored.push({
      url: parsed.url,
      id: parsed.id,
      slug: parsed.slug,
      title: parsed.title,
      score: Math.round(score * 1000) / 1000,
      source: 'untappd_search',
    });
  }
  scored.sort((a, b) => b.score - a.score || a.slug.length - b.slug.length);
  return scored;
}

export function isUntappdSearchConfident(best, second, beer, brewery, hitCount) {
  if (!best) return false;
  if (isConfident(best, second, beer, brewery)) return true;
  // One Untappd search result that already matched brewery+beer tokens.
  if (hitCount === 1 && best.score >= 0.55) return true;
  return false;
}

/** Merge Untappd search hits into an existing resolve body (miss recovery). */
export function applyUntappdSearchHits(body, brewery, beer, hits, extras = {}) {
  const list = Array.isArray(hits) ? hits : [];
  const reported = Number(extras.nbHits);
  const nbHits = Number.isFinite(reported) ? reported : list.length;
  // Search Untappd showed one beer. Accept it even when our name score is 0.
  if (nbHits === 1 && list.length === 1) {
    const sole = untappdUrlFromAlgoliaHit(list[0]);
    if (sole) {
      const best = {
        url: sole.url,
        id: sole.id,
        slug: sole.slug,
        title: sole.title,
        score: 1,
        source: 'untappd_search',
      };
      return {
        ...body,
        best,
        candidates: [best],
        confident: true,
        pass: extras.pass || body.pass || 'untappd_search',
        providerCalls: extras.providerCalls != null ? extras.providerCalls : body.providerCalls,
        untappdSearchUrl: body.untappdSearchUrl || untappdSearchWebUrl(brewery, beer),
        meta: {
          ...(body.meta || {}),
          untappdSearchHits: 1,
          untappdSearchMatched: 1,
        },
      };
    }
  }

  const scored = scoreUntappdSearchHits(brewery, beer, list);
  if (!scored.length) {
    return {
      ...body,
      pass: extras.pass || body.pass || 'untappd_search',
      providerCalls: extras.providerCalls != null ? extras.providerCalls : body.providerCalls,
      meta: {
        ...(body.meta || {}),
        untappdSearchHits: nbHits,
        untappdSearchMatched: 0,
      },
    };
  }

  const byId = new Map();
  for (const c of body.candidates || []) byId.set(c.id, c);
  for (const c of scored) {
    const prev = byId.get(c.id);
    if (!prev || c.score > prev.score) byId.set(c.id, c);
  }
  const merged = [...byId.values()].sort((a, b) => b.score - a.score || a.slug.length - b.slug.length);
  const best = merged[0] || null;
  const second = merged[1];
  const confident = isUntappdSearchConfident(best, second, beer, brewery, scored.length)
    || isConfident(best, second, beer, brewery);

  return {
    ...body,
    best,
    candidates: merged.slice(0, 5),
    confident,
    pass: extras.pass || 'untappd_search',
    providerCalls: extras.providerCalls != null ? extras.providerCalls : body.providerCalls,
    untappdSearchUrl: body.untappdSearchUrl || untappdSearchWebUrl(brewery, beer),
    meta: {
      ...(body.meta || {}),
      untappdSearchHits: nbHits,
      untappdSearchMatched: scored.length,
    },
  };
}

/** Flatten single- or multi-query Perplexity `results`. */
export function flattenProviderResults(payload) {
  const r = payload && payload.results;
  if (!Array.isArray(r)) return [];
  // Grouped: [resultsForQ1, resultsForQ2, ...]
  if (r.length && Array.isArray(r[0])) {
    return r.flat().filter(Boolean);
  }
  // Grouped objects: [{ results: [...] }, ...]
  if (r.length && r[0] && typeof r[0] === 'object' && Array.isArray(r[0].results)) {
    return r.flatMap((g) => g.results || []);
  }
  return r;
}

/**
 * @param {Array<{title?: string, url?: string, snippet?: string}>} pages
 */
export function buildResolveResponse(brewery, beer, pages, extras = {}) {
  const byId = new Map();
  const debugRows = [];

  const consider = (parsed, title, sourceUrl) => {
    if (!parsed) return;
    const cleaned = cleanUntappdTitle(title) || title;
    const score = scoreCandidate(brewery, beer, parsed, cleaned);
    const row = {
      url: parsed.url,
      id: parsed.id,
      slug: parsed.slug,
      title: cleaned || parsed.slug,
      score: Math.round(score * 1000) / 1000,
      sourceUrl: sourceUrl || parsed.url,
    };
    debugRows.push(row);
    const prev = byId.get(parsed.id);
    if (!prev || row.score > prev.score) {
      byId.set(parsed.id, row);
    } else if (row.score === prev.score && cleaned.includes(' - ') && !String(prev.title).includes(' - ')) {
      // Prefer a real "{Beer} - {Brewery}" title over a photos/chrome title at equal score.
      byId.set(parsed.id, { ...prev, title: cleaned });
    }
  };

  for (const page of pages || []) {
    const title = String(page.title || '');
    const pageUrl = String(page.url || '');
    consider(parseUntappdBeerUrl(pageUrl), title, pageUrl);
    for (const parsed of extractBeerUrlsFromText(title, page.snippet, pageUrl)) {
      consider(parsed, title, pageUrl);
    }
  }

  const brewTokens = tokenList(brewery);
  const beerTokens = tokenList(beer);

  let scored = [...byId.values()].filter((c) => {
    const slug = slugToWords(c.slug);
    const slugParts = slug.split(' ').filter(Boolean);
    if (brewTokens.length && !brewTokens.some((t) => slug.includes(t) || normalizeMatchText(c.title).includes(t))) {
      return false;
    }
    if (!beerTokens.length) return true;
    const hits = beerTokens.filter((t) => slugParts.some((s) => tokensSoftMatch(s, t))).length;
    return hits >= 1 && hits / beerTokens.length >= 0.5;
  });

  scored = scored.filter((c) => c.score > 0);
  scored.sort((a, b) => b.score - a.score
    || a.slug.length - b.slug.length); // prefer shorter slug among ties (fewer variant suffixes)
  const best = scored[0] || null;
  const second = scored[1];
  const confident = isConfident(best, second, beer, brewery);

  const body = {
    best,
    candidates: scored.slice(0, 5).map(({ sourceUrl, ...rest }) => rest),
    confident,
    untappdSearchUrl: untappdSearchWebUrl(brewery, beer),
    query: { brewery, beer },
    pass: extras.pass || null,
    providerCalls: extras.providerCalls || 0,
    meta: {
      providerResults: (pages || []).length,
      beerUrlsFound: scored.length,
      sampleProviderUrls: (pages || []).slice(0, 8).map((p) => p.url),
      queries: extras.queries || null,
    },
  };

  if (extras.debug) {
    // Dedupe by id for debug (keep best score / prefer higher)
    const debugById = new Map();
    for (const r of debugRows) {
      const prev = debugById.get(r.id);
      if (!prev || r.score > prev.score) debugById.set(r.id, r);
    }
    body.debug = {
      considered: [...debugById.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, 20)
        .map((r) => ({
          url: r.url,
          id: r.id,
          slug: r.slug,
          title: r.title,
          score: r.score,
          from: r.sourceUrl,
        })),
    };
  }

  return body;
}

/** Decode HTML entities Untappd leaves in link text (e.g. Smithwick&#039;s). */
export function decodeHtmlEntities(value) {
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

function stripHtml(value) {
  return decodeHtmlEntities(String(value || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Date string the app can parse: gregtime, a unix stamp, or the time-link text. */
function activityCreatedAt(chunk, links) {
  const greg = (chunk.match(/data-gregtime=["']([^"']+)["']/) || [])[1] || '';
  if (greg) return greg;
  const datetime = (chunk.match(/\bdatetime=["']([^"']+)["']/) || [])[1] || '';
  if (datetime) return datetime;
  const stamp = (chunk.match(/data-timestamp=["'](\d{9,})["']/) || [])[1];
  if (stamp) {
    const d = new Date(Number(stamp) * 1000);
    if (!Number.isNaN(d.getTime())) return d.toUTCString();
  }
  const timeLink = (links || []).find((link) => /\/checkin\/\d+|\/c\/\d+/.test(link.href));
  if (timeLink && timeLink.text.length <= 48) return timeLink.text;
  return '';
}

/** Check-ins from an Untappd profile activity page. Public pages only include what's loaded. */
export function parseUntappdActivityHtml(html) {
  const parts = String(html || '').split('data-checkin-id="').slice(1);
  const out = [];
  const seen = new Set();
  for (const part of parts) {
    const id = (part.match(/^(\d+)/) || [])[1];
    if (!id || seen.has(id)) continue;
    const chunk = part.slice(0, 80000);
    const links = [];
    const re = /<a\b[^>]*href="(\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = re.exec(chunk))) {
      const text = stripHtml(match[2]);
      if (!text) continue;
      links.push({ href: match[1], text });
    }
    const beer = links.find((link) => link.href.startsWith('/b/'));
    if (!beer) continue;
    seen.add(id);
    const venue = links.find((link) => link.href.startsWith('/v/'));
    const brew = links.find((link) => (
      !link.href.startsWith('/b/')
      && !link.href.startsWith('/user/')
      && !link.href.startsWith('/v/')
    ));
    const ratingMatch = chunk.match(/data-rating="([\d.]+)"/);
    const ratingRaw = ratingMatch ? ratingMatch[1] : '';
    const when = activityCreatedAt(chunk, links);
    const comment = stripHtml((chunk.match(/class="comment-text"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '');
    const serving = stripHtml((chunk.match(/class="serving"[\s\S]*?<span>([\s\S]*?)<\/span>/i) || [])[1] || '');
    const bid = (beer.href.match(/\/(\d+)\/?(?:\?|$)/) || [])[1] || '';
    out.push({
      id,
      beer: beer.text,
      brewery: brew ? brew.text : '',
      venue: venue ? venue.text : '',
      rating: ratingMatch ? Number(ratingMatch[1]) : null,
      ratingRaw,
      createdAt: when,
      bid,
      beerUrl: `https://untappd.com${beer.href.split('?')[0]}`,
      comment,
      serving,
      checkinUrl: `https://untappd.com/c/${id}`,
    });
  }
  return out;
}

/** Username from "name", "@name", or an untappd.com/user/name URL. */
export function untappdUsernameFromInput(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const stripped = raw.replace(/^@/, '');
  try {
    const url = new URL(stripped.includes('://') ? stripped : `https://${stripped}`);
    if (url.hostname.replace(/^www\./i, '').toLowerCase() === 'untappd.com') {
      const match = url.pathname.match(/^\/user\/([^/]+)/i);
      return match ? decodeURIComponent(match[1]) : '';
    }
  } catch {
    /* plain username */
  }
  return /^[A-Za-z0-9._-]{1,50}$/.test(stripped) ? stripped : '';
}
