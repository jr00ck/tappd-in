# Tappd In — status

**Version:** 0.9.8-beta  
**Live:** https://jr00ck.github.io/tappd-in/  
**Worker:** https://tappd-in-catalog.rerun-cost-xbox.workers.dev (`GET /resolve`, `POST /resolve-batch`, `GET /checkins?user=`)  
**Updated:** 2026-12-22

## What changed (0.9.8)

- **Ratings** — log ratings keep the decimal places from the check-ins CSV (`4.0` or `4.00`).
- **Check-in CSV** — re-import reuses older `legacy-` / `row-` placeholder rows so a beer is not counted twice. Check-ins that exist only on this device stay.
- **Check-in edit** — the date and time field stays inside the card.
- **Untappd profile** — Settings can open the profile in Safari. A saved profile page can be imported. The public profile still returns only the few check-ins shown before sign-in.

## What changed (0.9.7)

- **Beer names** — HTML entities from Untappd (`Smithwick&#039;s`) decode to a real apostrophe in the log, including already-saved check-ins after an update.

## What changed (0.9.6)

- **Find links** — if Untappd search has one beer, that beer is linked. Typos and missing words no longer have to pass a separate name score.
- **Update check-ins** — saves a profile URL on this device and asks the resolver to read the public profile. Untappd may only return the few check-ins shown before sign-in, or block the fetch. The capture bookmark is the signed-in path.

## What changed (0.9.5)

- **Find links** — the app runs the same Untappd beer search as the Search Untappd link and auto-links one exact hit. A miss shows “Untappd search: N results” so you can see whether the search itself was empty.
- **Check-in CSV** — re-import merges by check-in id: new rows are added, changed ratings and notes are updated, duplicates are skipped, and check-ins that exist only on this device stay.
- **Profile paste** — a bookmarklet copies the check-ins loaded on your Untappd profile (you have to be signed in there). The app cannot read an Untappd login inside its own window.

## Versioning

Stay on `0.x.y-beta` until an explicit **1.0** launch. Do not tag `1.x` before that.

## Spot-checks

| Action | Expected |
|--------|----------|
| Import sample CSV + select North Park | Shelf: 3 beers + avg; expand lists Lupulin 4.4 |
| Import sample CSV | Log ratings show `4.0` for whole-number scores |
| Type “Nort” then tap North Park | Chip shows North Park (not Nort) |
| Breweries tab → North Park | Beers + avg; Queue beers selects chip on Log |
| Type Lupulin under North Park | Hint: Had · 4.4 · North Park avg … |
| Trends tab | Check-ins + brewery charts |
| Tap a log check-in | Date & time stays inside the card |
| Had log with Smithwick&#039;s | Shows Smithwick’s (real apostrophe) |

## Known limits

- Brewery avg = mean of unique beers you’ve rated there (not re-weighted by re-checkins)
- Locate uses Nominatim; never auto-runs on open
- CSV re-import updates fields from the file (ratings, notes, place). Check-ins that are not in the file are kept. A profile paste only fills the fields it could see.
- Public Untappd profile fetch cannot sign in, so it usually sees only the latest few check-ins
