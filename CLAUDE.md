# Jet Lag Hide and Seek: kaartgenerator + digitaal spel

Fork van de Hide and Seek-kaartgenerator, uitgebreid tot een digitaal spel voor eigen gebruik: iedere speler op een eigen telefoon, meerdere telefoons per team, kaarten en regels op de eigen server, en de server bewaakt de regels. Gehost met Dockhand achter Traefik (zie `DOCKHAND.md`).

## Harde afspraak

**Nooit officiële kaartteksten, curses, namen of regelboek-getallen in de repo, issues, commits, tests of het Docker-image.** De gebruiker voert die zelf in; ze staan alleen in `/data/cards.json` en `/data/rules.json` op de server (beheerpagina `/admin`). Voorbeelden (`server/examples/`) en tests gebruiken verzonnen kaarten en placeholder-getallen.

## Opbouw

- **App** (`src/`): Astro 5 + React-islands, Leaflet, Turf, nanostores. Statisch gebouwd, geserveerd door nginx (`Dockerfile`, `docker/nginx.conf`).
    - `src/maps/`: vragen (radius, thermometer, tentacles, matching, measuring), Overpass/Nominatim (`maps/api/overpass.ts`), geometrie (`maps/geo-utils/`; zwaar werk in een Web Worker via `offMainThread.ts`; arcgis-rekenmodule wordt meegeleverd, zie `astro.config.mjs`).
    - `src/lib/game.ts` (+ `game-core.ts`, `game-types.ts`, `game-notifications.ts`, `game-groups.ts`, `game-photos.ts`): verbinding met de spelserver (REST + WebSocket), synchronisatie van vragen/kaart, live GPS, hider mode, vastzetten op een halte, meldingen.
    - `src/components/GameDialog.tsx` (lobby), `GameHud.tsx` (spelbalk, kaarten, curses, scores, chat), `TeamLayers.tsx` (teamgenoten, tijdlijn), `AdminPanel.tsx` (`/admin`).
    - Tutorial: `src/lib/tutorial-topics.ts` (onderwerpen en stappen, alleen uitleg, geen regelboek-getallen), `src/lib/tutorial.ts` (stand), `src/components/TutorialDialog.tsx` (menu, markeren, laten klikken). Elementen aanwijzen met `data-tutorial-id`; `tests/tutorial.test.ts` controleert vertalingen en doelen, `e2e/tutorial.spec.ts` de werking.
    - `src/i18n/`: `t("Engelse brontekst")`, Nederlands in `nl.json`; Taal volgt `navigator.languages`, keuze in Opties; de app stuurt die als `Accept-Language` mee en de server antwoordt in die taal (`server/src/i18n.ts`: Nederlandse brontekst met `{param}`, Engels in `EN`; `GameError(tekst, status, params)`).
- **Spelserver** (`server/`): Node 24 met native TypeScript (geen build), `node:sqlite`, `ws`, zod, `web-push`.
    - `game.ts`: ingang (`createGame`, `addPlayer`, `applyAction` als dispatcher); acties per onderwerp in `actions/` (lobby, round, questions, cards, curses, messages), types in `game-state.ts`, schema's in `game-schema.ts`, hulpfuncties in `game-helpers.ts`, `game-view.ts` (`viewFor`: wat elke speler ziet, hand alleen voor het verstopteam, enz.).
    - `round.ts` (rondes, deck, curses, score), `content.ts` (schema's van `cards.json`/`rules.json`), `notify.ts` (pushmeldingen), `admin.ts` (beheer), `store.ts` (SQLite; `normalizeGame` vult velden van oudere versies aan), `server.ts` (HTTP/WS).
- **Stack** (`stack.yml`): `app`, `server` (volume `data`). Eigen Overpass-server in een aparte stack (`stack-overpass.yml`, volume `jetlag-overpass-db`, alias `jetlag-overpass`), zodat een redeploy de import niet herstart. Traefik: `/api` → server, `/overpass/` → overpass, de rest → app.

## Commando's

App (pnpm):

```bash
pnpm install
pnpm exec eslint src
pnpm exec prettier --check .
pnpm exec astro sync && pnpm exec tsc --noEmit
pnpm exec vitest run
pnpm exec playwright test          # e2e (e2e/): start zelf spelserver + astro dev
BASE_PATH=/ pnpm exec astro dev   # /api gaat via de proxy naar localhost:3000
```

Spelserver (`server/`, npm):

```bash
npm ci
npm run typecheck
npm test
DATA_DIR=./data npm run dev       # kopieer eerst server/examples/*.json naar ./data
```

## Conventies

- De server is de scheidsrechter: elke regel wordt in `server/src/game.ts` gecontroleerd, met een test in `server/test/`. De app toont alleen wat mag.
- Nieuwe velden in de spelstand: ook in `normalizeGame` (`server/src/store.ts`), anders crasht de server op oudere spellen.
- Teksten in de app altijd via `t()` met een Nederlandse vertaling in `src/i18n/nl.json`.
- Regels en kaarten instelbaar via `rules.json`/`cards.json` (zod-schema's in `server/src/content.ts`) en de beheerpagina; geen regelboek-getallen hardcoderen.
- Documentatie voor de beheerder in `DOCKHAND.md` (Nederlands). Code-commentaar mag Nederlands of Engels.
- Voortgang staat in GitHub-issues (overzicht: "Overzicht: verbeterplan"). Een PR sluit zijn issues met `Closes #N`.
