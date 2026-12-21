import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseUntappdBeerUrl,
  scoreCandidate,
  buildResolveResponse,
  buildQueryVariants,
  buildBatchQuery,
  brewerySearchForms,
  breweryLooksBare,
  flattenProviderResults,
  groupProviderResults,
  isConfident,
  cleanUntappdTitle,
  parseTitleParts,
  untappdUrlFromAlgoliaHit,
  scoreUntappdSearchHits,
  applyUntappdSearchHits,
  isUntappdSearchConfident,
  parseUntappdActivityHtml,
  parseUntappdSearchConfig,
  untappdUsernameFromInput,
  decodeHtmlEntities,
} from '../proxy/resolve-core.js';

test('cleanUntappdTitle strips Photos chrome before beer/brewery split', () => {
  assert.equal(
    cleanUntappdTitle('X-Raying Rakau - North Park Beer Co | Photos'),
    'X-Raying Rakau - North Park Beer Co'
  );
  const parts = parseTitleParts('Lupulin - North Park Beer Co | Photos');
  assert.equal(parts.beer, 'Lupulin');
  assert.equal(parts.brewery, 'North Park Beer Co');
});

test('buildResolveResponse prefers cleaned titles without | Photos', () => {
  const body = buildResolveResponse('North Park', 'X-Raying Rakau', [
    {
      title: 'X-Raying Rakau - North Park Beer Co | Photos',
      url: 'https://untappd.com/b/north-park-beer-co-x-raying-rakau/6899298/photos',
      snippet: '',
    },
  ]);
  assert.equal(body.best?.title, 'X-Raying Rakau - North Park Beer Co');
  assert.ok(!/Photos/i.test(body.best?.title || ''));
});

test('parseUntappdBeerUrl accepts /photos, www, query; ignores checkin/venue', () => {
  assert.equal(
    parseUntappdBeerUrl(
      'https://www.untappd.com/b/finback-brewery-something-mosaic/2706030/photos?ref=1'
    ).url,
    'https://untappd.com/b/finback-brewery-something-mosaic/2706030'
  );
  assert.equal(
    parseUntappdBeerUrl('https://untappd.com/user/x/checkin/123'),
    null
  );
  assert.equal(parseUntappdBeerUrl('https://untappd.com/v/some-venue/9'), null);
  assert.equal(parseUntappdBeerUrl('https://untappd.com/w/finback/1'), null);
});

test('buildQueryVariants returns up to 5 strings', () => {
  const q = buildQueryVariants('Finback', 'Something Mosaic');
  assert.ok(q.length >= 4 && q.length <= 5);
  assert.ok(q.some((s) => /untappd/i.test(s)));
  assert.ok(q.some((s) => /Something Mosaic - Finback Brewing Company/i.test(s)));
});

test('bare brewery names expand with Brewing Company for search queries', () => {
  assert.equal(breweryLooksBare('Mortalis'), true);
  assert.equal(breweryLooksBare('Mortalis Brewing Company'), false);
  const forms = brewerySearchForms('Mortalis');
  assert.ok(forms.includes('Mortalis'));
  assert.ok(forms.includes('Mortalis Brewing Company'));
  const q = buildQueryVariants('Mortalis', 'Strange Philosophies');
  assert.ok(q.some((s) => /Mortalis Brewing Company/i.test(s)));
  assert.match(buildBatchQuery('New Wave', 'Hazy IPA'), /New Wave Brewing Company/);
  assert.match(buildBatchQuery('North Park Beer Co', 'Lupulin'), /^North Park Beer Co /);
});

test('flattenProviderResults handles grouped multi-query arrays', () => {
  const flat = flattenProviderResults({
    results: [
      [{ title: 'A', url: 'https://untappd.com/b/a/1', snippet: '' }],
      [{ title: 'B', url: 'https://untappd.com/b/b/2', snippet: '' }],
    ],
  });
  assert.equal(flat.length, 2);
  assert.equal(flat[1].url, 'https://untappd.com/b/b/2');
});

test('groupProviderResults keeps per-query buckets for batch resolve', () => {
  const groups = groupProviderResults({
    results: [
      [{ title: 'A', url: 'https://untappd.com/b/a/1', snippet: '' }],
      [{ title: 'B', url: 'https://untappd.com/b/b/2', snippet: '' }],
    ],
  });
  assert.equal(groups.length, 2);
  assert.equal(groups[0][0].url, 'https://untappd.com/b/a/1');
  assert.equal(groups[1][0].url, 'https://untappd.com/b/b/2');
});

test('Finback Something Mosaic beats Double/Nothing look-alikes; /photos + checkin fixtures', () => {
  const pages = [
    {
      title: 'Double Something Mosaic - Finback Brewery',
      url: 'https://untappd.com/b/finback-brewery-double-something-mosaic/9990001',
      snippet: '',
    },
    {
      title: 'Nothing Mosaic - Finback Brewery',
      url: 'https://untappd.com/b/finback-brewery-nothing-mosaic/9990002/photos',
      snippet: '',
    },
    {
      title: 'Something Mosaic - Finback Brewery',
      url: 'https://untappd.com/b/finback-brewery-something-mosaic/2706030/photos',
      snippet: 'Hoppy IPA',
    },
    {
      title: 'Check-in',
      url: 'https://untappd.com/user/someone/checkin/1600097809',
      snippet: 'had Something Mosaic https://untappd.com/b/finback-brewery-something-mosaic/2706030',
    },
  ];
  const body = buildResolveResponse('Finback', 'Something Mosaic', pages);
  assert.equal(body.best.url, 'https://untappd.com/b/finback-brewery-something-mosaic/2706030');
  assert.equal(body.best.id, '2706030');
  assert.equal(body.confident, true);
  // Dedupe by id — photos + checkin snippet → one candidate id
  const ids = body.candidates.map((c) => c.id);
  assert.equal(ids.filter((id) => id === '2706030').length, 1);
  assert.ok(
    scoreCandidate(
      'Finback',
      'Something Mosaic',
      { slug: 'finback-brewery-something-mosaic', id: '2706030', url: body.best.url },
      'Something Mosaic - Finback Brewery'
    )
    > scoreCandidate(
      'Finback',
      'Something Mosaic',
      { slug: 'finback-brewery-double-something-mosaic', id: '9', url: 'x' },
      'Double Something Mosaic - Finback Brewery'
    )
  );
});

test('Ballast Point Sculpin fixture resolves confidently', () => {
  const body = buildResolveResponse('Ballast Point', 'Sculpin', [
    {
      title: 'Sculpin - Ballast Point Brewing Company',
      url: 'https://untappd.com/b/ballast-point-brewing-company-sculpin/5558',
      snippet: '',
    },
    {
      title: 'Grapefruit Sculpin - Ballast Point',
      url: 'https://www.untappd.com/b/ballast-point-brewing-company-grapefruit-sculpin/285658/nearby',
      snippet: '',
    },
  ]);
  assert.equal(body.best.id, '5558');
  assert.equal(body.confident, true);
});

test('Mortalis Strange Philosophies fixture resolves confidently', () => {
  const body = buildResolveResponse('Mortalis', 'Strange Philosophies', [
    {
      title: 'Strange Philosophies - Mortalis Brewing Company',
      url: 'https://untappd.com/b/mortalis-brewing-company-strange-philosophies/6162765',
      snippet: '',
    },
    {
      title: 'Nemean - Mortalis',
      url: 'https://untappd.com/b/mortalis-brewing-company-nemean/3496237/photos',
      snippet: '',
    },
  ]);
  assert.match(body.best.slug, /strange-philosophies/);
  assert.equal(body.confident, true);
  assert.ok(isConfident(body.best, body.candidates[1], 'Strange Philosophies', 'Mortalis'));
});

test('parseUntappdSearchConfig reads visitor search keys from HTML', () => {
  const html = `<script>window.UNTAPPD_SEARCH_CONFIG = ${JSON.stringify({
    appId: 'APP123',
    searchKey: 'key-abc',
    indexes: { beer: { all: 'beer' } },
  })};</script>`;
  assert.deepEqual(parseUntappdSearchConfig(html), {
    appId: 'APP123',
    searchKey: 'key-abc',
    index: 'beer',
  });
  assert.equal(parseUntappdSearchConfig('<html></html>'), null);
});

test('one Untappd search hit is accepted even when the typed name misses', () => {
  const hit = {
    bid: 7142831,
    beer_name: 'Tres Maledicti',
    brewery_name: 'Brujos Brewing',
    beer_slug: 'brujos-brewing-tres-maledicti',
    objectID: '7142831',
  };
  const scored = scoreUntappdSearchHits('Brujos', 'Tres Maleditci', [hit]);
  assert.equal(scored.length, 0);
  const miss = buildResolveResponse('Brujos', 'Tres Maleditci', []);
  const recovered = applyUntappdSearchHits(miss, 'Brujos', 'Tres Maleditci', [hit], { nbHits: 1 });
  assert.equal(recovered.confident, true);
  assert.equal(recovered.best.id, '7142831');
  assert.equal(recovered.meta.untappdSearchHits, 1);
});

test('parseUntappdActivityHtml reads a profile check-in card', () => {
  const html = `
    <div class="item" data-checkin-id="988496714">
      <div class="checkin">
        <p class="text">
          <a href="/user/gregavola">Greg</a> is drinking an
          <a href="/b/alvarium-beer-company-i-remember-my-first-check-in-tepache-sour/4138042">I Remember My First Check-In: Tepache Sour</a>
          by <a href="/AlvariumBeer">Alvarium Beer Company</a>
          at <a href="/v/at-home/9917985">Untappd at Home</a>
        </p>
        <p class="comment-text">Nice beer</p>
        <div class="caps" data-rating="4.25"></div>
        <p class="serving"><span>Can</span></p>
        <a class="time" data-gregtime="Wed, 20 Jan 2021 23:48:00 +0000">20 Jan 21</a>
      </div>
    </div>`;
  const rows = parseUntappdActivityHtml(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, '988496714');
  assert.equal(rows[0].beer, 'I Remember My First Check-In: Tepache Sour');
  assert.equal(rows[0].brewery, 'Alvarium Beer Company');
  assert.equal(rows[0].rating, 4.25);
  assert.equal(rows[0].bid, '4138042');
  assert.equal(rows[0].createdAt, 'Wed, 20 Jan 2021 23:48:00 +0000');
  const stamped = parseUntappdActivityHtml(`
    <div data-checkin-id="1">
      <a href="/b/example-beer/9">Example</a>
      <a href="/ExampleBrew">Example Brew</a>
      <a href="/user/someone/checkin/1" data-timestamp="1611186480">20 Jan 21</a>
    </div>`);
  assert.equal(stamped[0].createdAt.includes('2021'), true);
  assert.equal(untappdUsernameFromInput('https://untappd.com/user/jr00ck/'), 'jr00ck');
});

test('parseUntappdActivityHtml decodes &#039; in beer names', () => {
  assert.equal(decodeHtmlEntities("Smithwick&#039;s"), "Smithwick's");
  const rows = parseUntappdActivityHtml(`
    <div data-checkin-id="42">
      <a href="/b/guinness-smithwicks/99">Smithwick&#039;s</a>
      <a href="/Guinness">Guinness</a>
      <a href="/v/tavern/1">Tavern at the End of the World</a>
      <div class="caps" data-rating="4.1"></div>
      <p class="serving"><span>Draft</span></p>
    </div>`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].beer, "Smithwick's");
  assert.equal(rows[0].brewery, 'Guinness');
  assert.equal(rows[0].venue, 'Tavern at the End of the World');
});

test('Mikerphone Driving Up the Coast single search hit auto-resolves', () => {
  const hit = {
    bid: 5210382,
    beer_name: 'Driving Up the Coast',
    brewery_name: 'Mikerphone Brewing',
    beer_slug: 'mikerphone-brewing-driving-up-the-coast',
    objectID: '5210382',
  };
  const scored = scoreUntappdSearchHits('mikerphone brewing', 'Driving up the coast', [hit]);
  assert.equal(scored.length, 1);
  assert.equal(
    isUntappdSearchConfident(scored[0], null, 'Driving up the coast', 'mikerphone brewing', 1),
    true
  );
  const miss = buildResolveResponse('mikerphone brewing', 'Driving up the coast', []);
  const recovered = applyUntappdSearchHits(miss, 'mikerphone brewing', 'Driving up the coast', [hit]);
  assert.equal(recovered.confident, true);
  assert.equal(recovered.best.id, '5210382');
  assert.equal(recovered.meta.untappdSearchHits, 1);
});

test('Untappd Algolia single hit auto-resolves Sparkling Clover', () => {
  const hit = {
    bid: 6799790,
    beer_name: 'Sparkling Clover',
    brewery_name: 'Bone Haus Brewing',
    beer_slug: 'bone-haus-brewing-sparkling-clover',
    objectID: '6799790',
  };
  const parsed = untappdUrlFromAlgoliaHit(hit);
  assert.equal(parsed.url, 'https://untappd.com/b/bone-haus-brewing-sparkling-clover/6799790');
  const scored = scoreUntappdSearchHits('Bone Haus Brewing', 'Sparkling clover', [hit]);
  assert.equal(scored.length, 1);
  assert.ok(scored[0].score >= 0.72);
  assert.equal(
    isUntappdSearchConfident(scored[0], null, 'Sparkling clover', 'Bone Haus Brewing', 1),
    true
  );
  const miss = buildResolveResponse('Bone Haus Brewing', 'Sparkling clover', []);
  assert.equal(miss.confident, false);
  const recovered = applyUntappdSearchHits(miss, 'Bone Haus Brewing', 'Sparkling clover', [hit]);
  assert.equal(recovered.confident, true);
  assert.equal(recovered.best.id, '6799790');
  assert.equal(recovered.pass, 'untappd_search');
});

test('North Park X-Raying Rakau / racau typo beats Nelson look-alike', () => {
  const pages = [
    {
      title: 'X-Raying Nelson - North Park Beer Company',
      url: 'https://untappd.com/b/north-park-beer-company-x-raying-nelson/5559529',
      snippet: '',
    },
    {
      title: 'X-Raying Rakau - North Park Beer Company',
      url: 'https://untappd.com/b/north-park-beer-company-x-raying-rakau/6899298',
      snippet: '',
    },
  ];
  const exact = buildResolveResponse('North Park', 'X-Raying Rakau', pages);
  assert.equal(exact.best.id, '6899298');
  assert.equal(exact.confident, true);
  const typo = buildResolveResponse('North Park', 'x-raying racau', pages);
  assert.equal(typo.best.id, '6899298');
  assert.equal(typo.confident, true);
});
