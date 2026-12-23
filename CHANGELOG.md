# Changelog

All notable changes to Tappd In are listed here.
Generated with [git-cliff](https://git-cliff.org); keep commits conventional when you can.

<!-- git-cliff: end of header -->
## [0.9.7-beta] - 2026-12-20

### Bug Fixes

- Decode HTML entities in Untappd beer names
## [0.9.6-beta] - 2026-11-18

### Features

- A single Untappd search result is the link, including typos and shortened names
- Update check-ins reads a saved public Untappd profile through the resolver

### Bug Fixes

- Tres Maleditci / Brujos now links when Untappd search has one result
## [0.9.5-beta] - 2026-11-18

### Features

- Find links runs Untappd’s own beer search in the app and links a single exact hit
- Misses show how many Untappd search results came back
- Re-importing a check-ins CSV updates ratings and adds new rows without duplicating
- Copy check-ins from a signed-in Untappd profile page and paste them into the app

### Bug Fixes

- Deploy the Algolia-first resolver so Search Untappd’s one-result beers actually link
## [0.9.4-beta] - 2026-11-04

### Features

- Find links uses Untappd Algolia search first; Perplexity is the fallback
- Auto-link single exact Untappd search hits; refresh Algolia keys from site HTML

### Bug Fixes

- Search Untappd opens the real search outside the in-app browser
## [0.9.3-beta] - 2026-10-28

### Features

- Brewery browse sort/search, editable detail brewery, UL beer opens
## [0.9.2-beta] - 2026-10-28

### Bug Fixes

- Keep full brewery names for Untappd search (v0.9.2-beta)

### Chores

- Bump package-lock version to 0.9.2-beta
## [0.9.1-beta] - 2026-10-21

### Features

- V0.9.1-beta brewery browse, typeahead fix, and batch resolve
## [0.9.0-beta] - 2026-10-15

### Features

- V0.9.0-beta trends, typeahead, brewery shelf, and ratings
## [0.8.0-beta] - 2026-10-15

### Features

- V0.8.0-beta month-grouped Had log for imported check-ins
## [0.7.0-beta] - 2026-10-13

### Features

- V0.7.0-beta check-in import, short breweries, tap-to-edit
## [0.6.2-beta] - 2026-10-12

### Features

- V0.6.2-beta clearer match UX and title/brewery cleanup
## [0.6.1-beta] - 2026-10-12

### Features

- V0.6.1-beta cartoon icon + labeled recent breweries
## [0.6.0-beta] - 2026-10-12

### Features

- V0.6.0-beta no-match recovery, faster entry, STATUS.md

### Documentation

- Embed playable demo on Pages and README

### Chores

- Ignore demo video binaries
## [0.5.0-beta] - 2026-10-12

### Features

- List-then-batch Find links, friendlier Settings, match UX
## [0.4.3-beta] - 2026-10-12

### Bug Fixes

- Expand Settings and Updated panels via is-open collapsible
## [0.4.1-beta] - 2026-10-11

### Bug Fixes

- Require beer-name tokens in Untappd slug; prefer /b path filter

### Other

- Improve resolve hit-rate for v0.4.1-beta
## [0.4.0-beta] - 2026-10-11

### Features

- Untappd URL resolver MVP via Perplexity Search

### Bug Fixes

- Extract Untappd beer URLs from search snippets; note unused Catalog secret
## [0.1.0] - 2026-10-08

### Features

- Initial Tappd In PWA for beer can → Untappd
