# Zelf hosten met Dockhand

De app draait als Docker Compose-stack in Dockhand, achter je bestaande Traefik. GitHub Actions bouwt het image automatisch bij elke push naar `master` en zet het op `ghcr.io/damienvg99/jetlaghideandseek:latest`. Op de server wordt dus niets gebouwd.

De stack heeft twee containers:

- `app`: een kleine nginx-container met de gebouwde site.
- `server`: de spelserver (`ghcr.io/damienvg99/jetlaghideandseek-server:latest`) voor lobby, teams en gedeelde vragen. Traefik stuurt alles onder `/api` op hetzelfde domein hierheen. Spellen staan in SQLite in het volume `data`, net als je kaarten en regels.

Daarnaast draait de eigen Overpass-server in een **aparte stack** ([`stack-overpass.yml`](stack-overpass.yml), zie [Eigen Overpass-server](#eigen-overpass-server)), zodat het uitrollen van een nieuwe versie hem nooit herstart.

## Vooraf (eenmalig)

1. **GitHub Actions aanzetten.** Dit is een fork, en GitHub zet Actions op forks standaard uit. Ga naar het tabblad _Actions_ van de repo en zet workflows aan. Start daarna **Docker image** één keer met _Run workflow_ (of push naar `master`).
2. **Images beschikbaar maken.** Na de eerste run staan beide images (`jetlaghideandseek` en `jetlaghideandseek-server`) onder _Packages_ op je GitHub-profiel. Ze zijn standaard privé. Kies één van twee:
    - Zet beide packages op **Public** (Package settings, Change visibility). Er staan geen geheimen in het image.
    - Of voeg in Dockhand een registry toe: `ghcr.io`, gebruikersnaam `DamienVG99`, en als wachtwoord een GitHub-token (classic) met alleen `read:packages`.
3. **DNS.** Laat het domein (bijv. `jetlag.example.nl`) naar je server wijzen.
4. **Traefik-netwerk.** Zoek de naam van het Docker-netwerk waar Traefik in zit: `docker network ls` (of bekijk het netwerk van de Traefik-container in Dockhand).

## Stack aanmaken in Dockhand

1. Maak een nieuwe stack aan, bijvoorbeeld `jetlag`.
2. Plak de inhoud van [`stack.yml`](stack.yml) als compose-bestand, of koppel de stack aan deze Git-repo met `stack.yml` als pad.
3. Vul bij de omgevingsvariabelen van de stack in:

    | Variabele              | Verplicht | Wat                                                                                    |
    | ---------------------- | --------- | -------------------------------------------------------------------------------------- |
    | `JLHS_DOMAIN`          | ja        | Domein van de app, zonder `https://`, bijv. `jetlag.example.nl`.                       |
    | `TRAEFIK_NETWORK`      | nee       | Docker-netwerk van Traefik. Standaard `traefik`.                                       |
    | `TRAEFIK_ENTRYPOINT`   | nee       | HTTPS-entrypoint van Traefik. Standaard `websecure`.                                   |
    | `TRAEFIK_CERTRESOLVER` | nee       | Certresolver van Traefik. Standaard `le`.                                              |
    | `JLHS_IMAGE`           | nee       | Ander image of vaste versie, bijv. `ghcr.io/damienvg99/jetlaghideandseek:sha-abc1234`. |
    | `JLHS_ADMIN_PASSWORD`  | nee       | Wachtwoord voor de beheerpagina `/admin`. Zonder wachtwoord staat beheer uit.          |
    | `JLHS_TRUSTED_PROXIES` | nee       | Aantal proxies voor de server (standaard 1: alleen Traefik; 2 met Cloudflare ervoor).  |
    | `JLHS_SERVER_IMAGE`    | nee       | Idem voor de spelserver.                                                               |

4. Deploy de stack. Na een paar seconden is de app bereikbaar op `https://` plus je `JLHS_DOMAIN`.

Zonder Dockhand kan het ook direct op de server:

```bash
JLHS_DOMAIN=jetlag.example.nl docker compose -f stack.yml -p jetlag up -d
```

## Eigen Overpass-server

Bijna alle vragen (bioscopen, stations, hogesnelheidslijnen, tentacles, "dichtstbijzijnde …") halen hun data uit OpenStreetMap via Overpass. De publieke Overpass-servers zijn vaak overbelast of kapot. Daarom draait er een eigen Overpass-server (`overpass`, image `wiktorn/overpass-api`). Traefik stuurt `/overpass/` op je domein daarheen.

**Aparte stack.** De Overpass-server staat in een eigen stack, los van de app en de spelserver. De eerste import duurt uren tot dagen, en zolang die niet klaar is begint de importer na **elke** herstart weer helemaal opnieuw (downloaden én importeren). Stond hij in dezelfde stack, dan gooide elke redeploy voor een nieuwe app-versie het werk weg. Is de import eenmaal klaar, dan overleeft de data elke herstart: alles staat in het volume `jetlag-overpass-db`.

1. Maak in Dockhand een tweede stack aan, bijvoorbeeld `jetlag-overpass`, met de inhoud van [`stack-overpass.yml`](stack-overpass.yml) (of koppel hem aan de repo met dat pad).
2. Zet bij de omgevingsvariabelen van die stack:

    | Variabele                    | Verplicht | Wat                                                                            |
    | ---------------------------- | --------- | ------------------------------------------------------------------------------ |
    | `JLHS_DOMAIN`                | ja        | Hetzelfde domein als de app-stack.                                             |
    | `TRAEFIK_NETWORK`            | nee       | Hetzelfde netwerk als de app-stack. Standaard `traefik`.                       |
    | `TRAEFIK_ENTRYPOINT`         | nee       | Idem. Standaard `websecure`.                                                   |
    | `TRAEFIK_CERTRESOLVER`       | nee       | Idem. Standaard `le`.                                                          |
    | `OVERPASS_COUNTRIES`         | nee       | Landen voor de eigen Overpass-server. Standaard `netherlands` (zie hieronder). |
    | `OVERPASS_FILTER`            | nee       | Welke tags bewaard worden (osmium-filter). Standaard zie `stack-overpass.yml`. |
    | `OVERPASS_DIFF_URL`          | nee       | Updates van één land. Standaard leeg: geen updates.                            |
    | `OVERPASS_SPACE`             | nee       | Maximaal geheugen per query in bytes. Standaard 4 GB.                          |
    | `OVERPASS_IMAGE`             | nee       | Ander image. Standaard een vaste versie van `wiktorn/overpass-api`.            |
    | `OVERPASS_PROGRESS_INTERVAL` | nee       | Seconden tussen de voortgangsregels tijdens de import. Standaard 60.           |

3. Deploy hem één keer en laat hem daarna met rust. Een nieuwe versie van de app uitrollen doe je alleen in de app-stack.

De spelserver vindt hem via het Traefik-netwerk op `http://jetlag-overpass` (voor de status op de beheerpagina).

**Overstappen van de oude opzet** (Overpass in `stack.yml`): redeploy de app-stack met de nieuwe `stack.yml`, verwijder daarna in Dockhand de oude container `overpass` en het oude volume `<stacknaam>_overpass-db`, en maak de Overpass-stack aan zoals hierboven. Was de import in de oude opzet nog niet klaar, dan verlies je niets: die moest toch opnieuw.

De app probeert altijd eerst de eigen server. Geeft die geen goed antwoord (bijvoorbeeld tijdens de import), dan gebruikt de app automatisch de publieke servers. Je hoeft in de app niets in te stellen.

**Landen kiezen.** De variabele `OVERPASS_COUNTRIES` is een lijst met landen (namen zoals op Geofabrik, gescheiden door een spatie). Standaard is dat alleen `netherlands`. Bij het importeren haalt de stack elk land op, houdt alleen de tags over die de app gebruikt (stations en haltes, spoor, wegen, grenzen, plaatsen, water en de plekken voor tentacles, matching en measuring; geen gebouwen, adressen, landgebruik of bomen) en voegt de landen samen. Dat houdt de database klein. Voorbeelden: `netherlands belgium`, `netherlands belgium germany`, of met een pad voor landen die niet direct onder `europe/` staan, zoals `europe/great-britain`. De namen staan op https://download.geofabrik.de/europe.html.

De getallen hieronder zijn ruwe schattingen van de eindgrootte van de database (geschat, niet gemeten; kijk na de eerste import met de commando's hieronder wat het echt is):

| Landen                  | Schijf (na import) | Eerste import |
| ----------------------- | ------------------ | ------------- |
| Nederland (standaard)   | ~3–5 GB            | ~30–60 min    |
| Nederland + België      | ~6–10 GB           | ~1–2 uur      |
| Nederland, België, DE   | ~20–35 GB          | ~3–6 uur      |
| Heel Europa (gefilterd) | ~60–100 GB         | 1–2 dagen     |

Tijdens de import is er tijdelijk extra ruimte nodig: de ruwe downloads worden direct na het filteren weggegooid, dus de piek is ongeveer de grootste download plus de database. Geheugen tijdens het importeren: minimaal 4 GB.

**Een land toevoegen, zonder redeploy.** Terwijl Overpass draait (na de eerste import) voeg je een land toe met één commando op de server. Overpass blijft ondertussen antwoorden en de container herstart niet:

```bash
docker exec -u overpass <overpass-container> bash /db/jl-add-country.sh belgium
```

Het script haalt het land op, filtert het met hetzelfde filter, voegt het bij de bestaande data en berekent de gebieden vanzelf opnieuw (dat kan daarna nog even duren). Meerdere landen tegelijk kan ook: `... jl-add-country.sh belgium germany`. Zet het land daarna ook in `OVERPASS_COUNTRIES` in Dockhand, zodat een latere herimport hetzelfde geeft; dat hoeft niet meteen en geeft zelf geen herstart zolang je niet redeployt. Dit pad is niet getest met een echte import; lukt het niet of ziet het resultaat er raar uit, dan is opnieuw importeren (`OVERPASS_COUNTRIES` aanpassen, volume `jetlag-overpass-db` verwijderen, deployen) de zekere weg.

**Eigen filter.** Mis je iets in de kaart (bijvoorbeeld een soort plek die een vraag niet vindt), dan kun je `OVERPASS_FILTER` aanpassen. Dat zijn osmium-filters, `nwr/` (punten, wegen en relaties), `nw/` of `r/`, gevolgd door een tag, eventueel met waarden: `nwr/amenity=hospital,cinema`. Standaardwaarde: zie `stack-overpass.yml`. Een nieuwe filter werkt pas na opnieuw importeren.

**Updates.** Standaard staat bijwerken uit (`OVERPASS_DIFF_URL` is leeg): de data is een momentopname van de dag van de import. De uurlijkse updates van Geofabrik zijn niet gefilterd en zouden de database juist weer vullen. De beheerpagina meldt daardoor "meer dan 3 uur geleden"; dat is dan normaal. Wil je toch updates met één land, zet dan `OVERPASS_DIFF_URL` op de updatemap van dat land, bijvoorbeeld `https://download.geofabrik.de/europe/netherlands-updates/`.

**Volgen.** Bekijk de logs van de `overpass`-container in Dockhand. Tijdens de eerste import staat daar elke minuut een regel met de stap, hoe ver hij is en hoe lang het nog ongeveer duurt, bijvoorbeeld:

```text
[voortgang 14:05] Downloaden (stap 1 van 4): 12G van 31G (38.7%), nog ongeveer 0u42m. Totaal bezig: 0u27m.
[voortgang 22:40] Importeren in de database (stap 3 van 4): 20G van 58G (34.5%), nog ongeveer 15u10m. Database: 41G. Totaal bezig: 8u35m.
```

De stappen zijn: 1 downloaden, 2 omzetten naar het formaat van de importer, 3 importeren (verreweg de langste), 4 bijwerken met de wijzigingen sinds de download en gebieden berekenen. Bij stap 4 is er geen percentage. Om de hoeveel seconden er een regel komt, stel je in met `OVERPASS_PROGRESS_INTERVAL` (standaard 60). Staat er bij de start "Vorige import is niet afgemaakt", dan is de container tijdens de import herstart en begint hij opnieuw. Herstart of redeploy de Overpass-stack niet tijdens de import, anders begint hij opnieuw. De import is klaar als `https://` + je domein + `/overpass/api/status` een statuspagina geeft. Daarna werkt hij de data elk uur bij met de wijzigingen van Geofabrik.

**Schijfgebruik controleren en ruimte vrijmaken.** Staat de schijf vol (bijvoorbeeld 700 GB voor Overpass), dan heeft de stack waarschijnlijk nog het oude standaardgebied Europa, of is er een import herhaaldelijk herstart en zijn de tussenbestanden blijven staan. Kijk eerst wat er staat (verwijdert niets):

```bash
docker system df -v | grep -E 'VOLUME|jetlag-overpass-db'
docker exec <overpass-container> sh -c 'du -sh /db/* 2>/dev/null'
```

Staat er `planet.osm.*` of `jl-prep.sh` in `/db` en geen `init_done`, dan is de import niet klaar: die bestanden zijn tussenresultaten. Is de database (`/db/db`) groot omdat de stack met heel Europa ongefilterd is geïmporteerd, dan krijg je de ruimte alleen terug door opnieuw te beginnen met de nieuwe stack. Stappen (de data in het volume gaat dan weg, het wordt opnieuw geïmporteerd; de app gebruikt intussen de publieke servers):

1. Merge de PR en haal de nieuwste `stack-overpass.yml` in Dockhand. Laat `OVERPASS_COUNTRIES` leeg (Nederland) of zet hem op je landen. Haal een oude `OVERPASS_PLANET_URL` en `OVERPASS_DIFF_URL` uit de variabelen, want die worden niet meer gebruikt of zetten updates aan.
2. Stop de Overpass-stack (nog niet deployen).
3. Verwijder het volume `jetlag-overpass-db`. In Dockhand bij Volumes, of: `docker volume rm jetlag-overpass-db`. Controleer eerst met `docker volume ls` dat het de goede is. Alleen dit volume, niet `data` van de spelserver.
4. Deploy de Overpass-stack en volg de logs (zie "Volgen"). Daarna kun je de schijf controleren met `docker system df -v`.

Ruim daarna ook ongebruikte Docker-restanten op (let op: dit verwijdert gestopte containers en ongebruikte images, nooit volumes die nog bij een stack horen):

```bash
docker image prune -a
docker builder prune
```

**Ander gebied of opnieuw beginnen.** Stop de Overpass-stack, verwijder het volume `jetlag-overpass-db` en deploy opnieuw. De import begint dan van voren af aan.

## Zoneplanner en dienstregeling (GTFS)

Naast `/admin` staat op `/planner` een tweede pagina, achter hetzelfde wachtwoord. Je tekent daar een speelzone (veelhoek of rechthoek), plakt GeoJSON of neemt de zone over van de kaart in de app, en toetst die aan de dienstregeling: welke haltes in de zone liggen, welke lijnen ze bedienen en hoeveel vertrekken ze hebben op een gekozen dag en in een gekozen tijdvak. Haltes onder je minimum (standaard 2 vertrekken per uur) staan standaard uitgevinkt; vink om te kiezen en download het resultaat als GeoJSON.

**Importeren.** Klik op `/planner` op _Dienstregeling importeren_. De server downloadt de feed eenmalig, telt de vertrekken per halte, lijn en uur voor een gewone doordeweekse dag (dinsdag), een zaterdag en een zondag, en gooit de download weg. Wat blijft staan is een klein SQLite-bestand in het volume `data` (`/data/gtfs/<land>.sqlite`, voor Nederland naar verwachting tientallen MB). Tijdens de import staat de download tijdelijk op het volume (de server weigert te starten als er te weinig ruimte is) en draait het tellen in een apart proces, zodat lopende spellen er geen last van hebben. Update de dienstregeling af en toe opnieuw; dat vervangt het oude bestand pas als de nieuwe klaar is.

**Landen.** Standaard staat alleen Nederland aan (de OVapi-feed `https://gtfs.ovapi.nl/nl/gtfs-nl.zip`). Zet `JLHS_GTFS_FEEDS` op een lijst `code=url`, gescheiden door spaties, om andere of meer feeds toe te voegen, bijvoorbeeld `nl=https://gtfs.ovapi.nl/nl/gtfs-nl.zip be=https://voorbeeld.example/gtfs.zip`. `-` zet de zoneplanner uit.

| Variabele                    | Verplicht | Wat                                                                                                                                                                                           |
| ---------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JLHS_GTFS_FEEDS`            | nee       | Feeds als `code=url`, spatie-gescheiden. Standaard Nederland; `-` = uit.                                                                                                                      |
| `JLHS_GTFS_ROUTING_DAYS`     | nee       | Dagsoorten voor de reisplanner: `weekday saturday sunday` (standaard) of minder; `-` = geen.                                                                                                  |
| `JLHS_GTFS_MEMORY_MB`        | nee       | Geheugen voor het importproces in MB. Standaard 2048 (voor Nederland genoeg).                                                                                                                 |
| `JLHS_VEHICLE_POSITIONS_URL` | nee       | GTFS-realtime VehiclePositions (protobuf) voor live voertuigen. Standaard `https://gtfs.ovapi.nl/nl/vehiclePositions.pb` (NDOV-loket, ook de bron van ovzoeker.nl); `-` = geen live posities. |

**Reisplanner.** Onder de kaart van `/planner` staat een reisplanner: kies een startpunt op de kaart (of het midden van de zone), een dag, een vertrektijd en hoeveel minuten je hebt. De server rekent uit welke haltes je binnen die tijd haalt, met OV en lopend (loopsnelheid en langste loopstuk tussen haltes stel je zelf in; lopen telt hemelsbreed maal 1,3). Op de kaart kleurt elke halte naar aankomsttijd, lichte cirkels tonen hoe ver je vanaf elke halte nog kunt lopen, en een klik op een halte toont de route met lijnen en tijden. Haltes in je zone worden apart geteld.

**Voertuigen op de kaart.** De spelleider kiest in de lobby "Voertuigen op de kaart": _Uit_, _Live_ (echte posities uit de realtime-feed hierboven; alleen Nederland, voertuigen tonen dan alleen een label) of _Gesimuleerde tijden_ (waar elke rit nu zou zijn volgens de geïmporteerde dienstregeling van vandaag, over het echte spoor of de weg als de feed lijnvormen (`shapes.txt`) heeft, anders in een rechte lijn tussen haltes; nachtritten van de vorige dag ontbreken). Simulatie vraagt dat de reisplanner-gegevens van de dagsoort van vandaag zijn geïmporteerd. Tik op een voertuig voor de lijn, de volgende halte, het eindpunt en de komende haltes met tijden; de route is ook zichtbaar als lijn op de kaart. Bij live voertuigen werkt dat als de `trip_id` uit de realtime-feed in de dienstregeling staat. Lijnvormen en trip-id's komen mee bij de import: importeer de dienstregeling opnieuw om ze te krijgen. De app ververst elke 10 seconden en toont voertuigen vanaf zoomniveau 10.

Hiervoor bewaart de import per dagsoort ook de ritten (in `/data/gtfs/<land>.sqlite.route-<dag>.gz`). Ritten met dezelfde haltes en rijtijden worden samengevoegd, dus dat blijft compact (naar verwachting tientallen MB per dag voor Nederland, een schatting). Wil je ruimte besparen, zet dan `JLHS_GTFS_ROUTING_DAYS` op bijvoorbeeld `weekday` (alleen doordeweeks; spaties tussen dagen; `-` = geen reisplanner). Bij een gewijzigde keuze moet je de dienstregeling opnieuw importeren. De berekening draait in een eigen thread en laadt de gegevens van één dagsoort in het geheugen (naar schatting 100 tot 300 MB voor Nederland); na 10 minuten ongebruikt wordt dat weer vrijgegeven.

Goed om te weten: tijden na middernacht (zoals 25:15) tellen mee bij het uur erna van dezelfde dag, en de laatste halte van een rit kan als vertrek meetellen. Het is dus een goede maat voor "rijdt hier iets", niet voor exacte aankomsttijden. De backup op `/admin` neemt de dienstregeling niet mee (hij is opnieuw te importeren).

## Eigen kaart voor offline gebruik

De kaartstijlen van CARTO en OpenStreetMap kun je niet vooraf downloaden: het gebruiksbeleid van OpenStreetMap verbiedt bulk-downloaden van tegels, en de gratis CARTO-tegels zijn alleen voor weergave in de browser. Daarom kan de spelserver zelf een kaart van **alleen het speelgebied** aanbieden, als één PMTiles-bestand (OpenStreetMap-data, vectortegels van [Protomaps](https://docs.protomaps.com/pmtiles/)). Spelers kiezen in Opties de kaartstijl "Eigen kaart (offline)" en drukken op "Kaart offline beschikbaar maken": het bestand wordt dan op de telefoon bewaard en de kaart werkt zonder bereik.

**Bestand maken** (eenmalig, op je eigen computer met de [pmtiles-opdracht](https://docs.protomaps.com/pmtiles/cli)). Kies de datum van een recente build op <https://maps.protomaps.com/builds/> en je speelgebied als `west,zuid,oost,noord`:

```bash
pmtiles extract https://build.protomaps.com/20260101.pmtiles map.pmtiles \
  --bbox=4.5,52.0,5.5,52.6 --maxzoom=15
```

Een stad of provincie is meestal enkele tientallen MB; houd het bestand klein, want elke speler downloadt het geheel.

**Op de server zetten.** Kopieer het als `map.pmtiles` naar het volume `data` (naast `cards.json`), bijvoorbeeld `docker cp map.pmtiles <servercontainer>:/data/map.pmtiles`. Vervang je het bestand later, dan kunnen spelers in Opties op "Kaart bijwerken" drukken. Zonder bestand blijft alles zoals het was.

## Kaarten en regels

Kaarten en regels staan nooit in de repo of in het image, alleen in het volume van de spelserver (`/data` in de container).

**Het makkelijkst: de beheerpagina.** Zet `JLHS_ADMIN_PASSWORD` bij de stack en deploy opnieuw. Ga naar `https://` + je domein + `/admin` en log in met dat wachtwoord. Daar kun je:

- kaarten invoeren met een formulier (titel, tekst, aantal in het deck, wat de kaart doet, kosten), of als JSON;
- de regels invullen: verstoptijd, handlimiet, per categorie trekken/houden/antwoordtijd, en de spelgroottes;
- met **Check** controleren en met **Save** opslaan. Alleen een geldig bestand wordt opgeslagen; de vorige versie komt in `/data/backups/` (de laatste 10 per bestand). Nieuwe spellen gebruiken meteen de nieuwe versie;
- de voorbeelden inladen als begin, en de bestanden downloaden als back-up;
- lopende spellen bekijken, verwijderen en oude spellen opruimen.

Na 10 foute wachtwoorden blokkeert de server dat adres een kwartier.

**Of via de command line:** Zolang ze ontbreken, kun je wel spellen maken en vragen delen. De kaarten werken pas als beide bestanden er staan en kloppen.

1. Begin met de voorbeelden uit [`server/examples`](server/examples): `cards.json` en `rules.json`. Daarin staan alleen verzonnen kaarten en placeholder-getallen.
2. Vul ze met je eigen kaarten en de getallen uit je regelboek, en zet ze in het volume, bijvoorbeeld:

    ```bash
    docker cp cards.json jetlag-server-1:/data/cards.json
    ```

    ```bash
    docker cp rules.json jetlag-server-1:/data/rules.json
    ```

3. Controleer ze. Bij een fout zie je precies welk veld van welke kaart niet klopt:

    ```bash
    docker exec jetlag-server-1 node src/validate-cli.ts /data
    ```

4. Laat de server ze opnieuw inlezen (een herstart mag ook). Een nieuw spel leest ze ook altijd opnieuw in:

    ```bash
    docker exec jetlag-server-1 wget -qO- --post-data= http://localhost:3000/api/content/reload
    ```

**Wat een kaart doet** staat in `effect`. De titel en tekst zijn alleen voor de spelers; de app voert het effect uit:

| `effect.kind`        | Velden                                                                                                                                                                    | Wat de app doet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `time-bonus`         | `minutes`                                                                                                                                                                 | Telt bij de score als hij aan het eind van de ronde in de hand zit. `minutes` is één getal (alle groottes) of `{ "small": 2, "medium": 5, "large": 9 }` per spelgrootte.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `veto`               |                                                                                                                                                                           | De open vraag vervalt zonder antwoord (en zonder kaarten trekken).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `randomize`          |                                                                                                                                                                           | De open vraag wordt een willekeurige andere uit dezelfde categorie, op dezelfde plek.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `duplicate`          |                                                                                                                                                                           | Wordt een kopie van een andere kaart in de hand. Zit hij bij "gevonden" nog ongespeeld in de hand (en heeft hij geen weggooikosten), dan telt hij als kopie van de hoogste tijdbonus in de hand.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `move`               |                                                                                                                                                                           | De zoekers zien dat de verstoppers verplaatsen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `discard-draw`       | `discard`, `draw`                                                                                                                                                         | Gooi zoveel kaarten weg en trek er zoveel nieuwe.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `expand-hand`        | `extra`, `draw` (optioneel, standaard 0)                                                                                                                                  | De handlimiet gaat voor de rest van de ronde omhoog (stapelbaar); met `draw` trek je er meteen kaarten bij.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `time-bonus-percent` | `percent` (per spelgrootte of één getal)                                                                                                                                  | Tijdbonus als percentage van de totale verstopttijd, zonder andere bonussen. Telt aan het einde van de ronde; alleen het hoogste percentage in de hand telt (ze stapelen niet). Zet de kaart op `type: "time-bonus"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `time-trap`          | `minutes`, `growMinutes` + `growEveryMinutes` (optioneel, horen bij elkaar), `maxMinutes` (optioneel), `triggerRadiusMeters` (standaard 75), `minSpeedKmh` (standaard 10) | Val op een halte binnen het verstopgebied. Gaat af als een zoeker met minstens `minSpeedKmh` (dus met vervoer, niet te voet) binnen `triggerRadiusMeters` van de halte komt, of als de verstopper het meldt. Zet `minSpeedKmh` op 0 om de snelheid te negeren. Zoekers kunnen een afgegane val betwisten; de verstoppers bevestigen dat hij onterecht afging door hem terug te draaien (of wijzen de melding af) (de val ligt dan weer klaar en gaat `rearmAfterMinutes`, standaard 5, niet opnieuw af). De opbrengst is `minutes` plus `growMinutes` per volle `growEveryMinutes` sinds het leggen, begrensd door `maxMinutes`, en telt direct mee in de score. Zoekers zien de val pas als hij afgaat. |
| `curse`              | `durationMinutes`, `blocksQuestions`, `requiresCompletion`, `completionProof`                                                                                             | Loopt de opgegeven tijd, of tot de zoekers de opdracht deden en de verstoppers dat bevestigen. Met `completionProof` (`photo`, `video` of `photo-or-video`, alleen samen met `requiresCompletion`) moeten de zoekers daarbij een foto of video sturen die de verstoppers bekijken. Met `blocksQuestions` kunnen de zoekers zolang geen vragen stellen.                                                                                                                                                                                                                                                                                                                                                   |

**Casting cost van curses.** Een curse kan naast zijn effect een `castingCost` hebben: wat de verstoppers moeten doen om hem te spelen. Wat de server kan controleren, controleert hij; de rest is een opdracht met bewijs. Getallen mogen één getal zijn (alle groottes) of `{ "small": 1, "medium": 2, "large": 3 }`.

| `castingCost.kind`  | Velden                                                    | Wat er gebeurt                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `discard-cards`     | `count`, `cardType` (optioneel)                           | De verstoppers kiezen `count` kaarten uit hun hand (alleen van `cardType`: `time-bonus`, `powerup` of `curse`). De server controleert aantal en soort.                                                                                                                                                                                                              |
| `discard-hand`      |                                                           | De hele hand gaat weg; de server doet dat zelf.                                                                                                                                                                                                                                                                                                                     |
| `task`              | `proof`: `photo`, `video`, `photo-or-video` of `none`     | Een opdracht (tekening, foto van een dier, …). De curse gaat pas in als de verstoppers het bewijs sturen (of, bij `none`, bevestigen dat het gedaan is).                                                                                                                                                                                                            |
| `dice`              | `sides` (6), `noEffect`: `even` of `odd`                  | De verstoppers gooien een dobbelsteen op video (verplicht) en vullen het getal in. Bij `noEffect` heeft de curse geen effect; de zoekers kunnen de video zien.                                                                                                                                                                                                      |
| `seekers-condition` | `text`, `minDistanceKm`, `maxDistanceKm` (alle optioneel) | Voorwaarde voor de zoekers in eigen woorden (`text`, bijv. "binnen {distance} van een meer"; `{distance}` wordt de afstand). `minDistanceKm`: minstens zo ver van de verstoppers; `maxDistanceKm`: binnen die afstand van wat de tekst zegt (0.3 = 300 m). De server kan dit niet controleren: de verstoppers bevestigen dat het klopt. Zoekers zien de voorwaarde. |

Zet `{naam}` in de `text` van een kaart en definieer `"variables": { "naam": { "small": 1, "medium": 2, "large": 3 } }`: de spelers zien het getal voor de gekozen spelgrootte. Handig voor "op minstens x km" in de tekst van een curse. Het bestaande veld `cost.discard` (kaarten weggooien, geldt voor elke kaart) blijft werken.

Bewijs van een casting cost is een foto (maximaal 5 MB, de app verkleint hem) of een video (mp4, mov of webm, maximaal 40 MB). Het staat net als foto-vragen in `/data/photos/<spelcode>/` en wordt met het spel opgeruimd. Zet de maximale bodygrootte van Traefik/je proxy niet lager dan 40 MB voor `/api`.

**Uitbreidingen.** Heb je uitbreidingen van het spel, maak ze dan op de beheerpagina aan (tabblad Cards, "Expansions") en kies per kaart bij "Belongs to" waar hij bij hoort. In `cards.json` ziet dat er zo uit:

```json
"expansions": [{ "id": "uitbreiding-1", "name": "Uitbreiding 1" }],
"cards": [{ "id": "...", "expansion": "uitbreiding-1", ... }]
```

Kaarten zonder `expansion` horen bij het basisspel. In de lobby zet de spelleider per spel elke uitbreiding aan of uit (standaard staan ze aan); het deck bevat dan het basisspel plus de uitbreidingen die aan staan.

**Straal van het verstopgebied.** Met `"hidingZone": { "radius": 0.5, "unit": "kilometers" }` krijgen alle telefoons tijdens het spel automatisch die straal in de zijbalk "Verstopgebied". De straal hangt af van de spelgrootte: zet onder `sizes` per grootte een eigen `hidingZone` (op de beheerpagina bij "Spelgroottes"); een grootte zonder eigen straal gebruikt de algemene. De spelleider kan in de lobby voor één spel een andere straal kiezen; die gaat voor op de straal van de grootte. De app controleert er ook mee of de verstopper binnen het verstopgebied van zijn halte staat. Vul de waarden uit je regelboek in; zonder `hidingZone` stellen de spelers de straal zelf in.

**Verstopper vastzetten.** Na de verstoptijd zet de app de verstopper vast op het dichtstbijzijnde station of de dichtstbijzijnde halte; antwoorden worden vanaf die plek berekend. Welke soorten haltes meetellen (trein, halte, tram, bus, …) kiest de spelleider bij het aanmaken van het spel in de lobby. Na een "move"-kaart zet de verstopper zichzelf opnieuw vast.

**Spelgroottes.** Met `sizes` in `rules.json` geef je per grootte (`small`, `medium`, `large`) aan wat anders is dan de algemene regels, bijvoorbeeld de verstoptijd:

```json
"sizes": {
    "small": { "hidingMinutes": 10 },
    "medium": { "hidingMinutes": 20, "handLimit": 6 },
    "large": { "hidingMinutes": 30 }
}
```

Per grootte kun je `hidingMinutes`, `handLimit`, `uniqueQuestions` en `categories` invullen; wat je weglaat komt van de algemene regels. Bij `categories` hoef je alleen in te vullen wat afwijkt, bijvoorbeeld `"large": { "categories": { "photo": { "answerMinutes": 30 } } }` voor een andere antwoordtijd (op de beheerpagina: "Antwoordtijd bij deze grootte"). De getallen hierboven zijn placeholders: vul die uit je regelboek in. Staan er groottes in, dan kiest de spelleider de grootte in de lobby voordat het spel start.

Met `"cost": { "discard": 1 }` moet de verstopper eerst zoveel andere kaarten weggooien om de kaart te spelen. Dezelfde vraag mag meerdere keren per ronde; de verstopper trekt en houdt dan dubbel zoveel kaarten (`draw` en `keep` maal 2) (`uniqueQuestions` in oudere `rules.json` wordt genegeerd).

Het gevolg van een te laat antwoord stel je in met `"lateAnswer": { "pauseHiderTime": true, "noCards": true }`: met `pauseHiderTime` staat de verstoptijd (de zoektijd die de score vormt) stil van de deadline tot het antwoord er is, en met `noCards` krijgen de verstoppers geen kaarten voor dat antwoord. Laat je het blok weg, dan gelden beide als aan; zet een waarde op `false` om dat gevolg uit te zetten. Ook op de beheerpagina in te stellen.

**Move en randomize.** Een move-kaart (`"effect": { "kind": "move" }`) werkt zo: de verstoptijd staat stil, de zoekers mogen geen vragen stellen tot de move-klok om is, de verstoppers gooien meteen hun hele hand weg en de zoekers zien de oorspronkelijke halte. Daarna moeten de verstoppers zich opnieuw op een halte vastzetten voordat er weer gevraagd kan worden. De duur komt uit het getal `{move}` van de kaart (bij **Numbers per game size for the text** op de beheerpagina, per spelgrootte; handig omdat dezelfde waarde dan ook in de kaarttekst staat); is dat er niet, dan geldt `rules.json` met `"move": { "minutes": 10 }` of per spelgrootte (`{ "small": .., "medium": .., "large": .. }`); zonder `{move}` én zonder dat blok kan een move-kaart niet gespeeld worden. In de endgame kan een move niet meer. De endgame begint vanzelf zodra een zoeker binnen het verstopgebied komt (straal rond de vastgezette halte van de verstoppers: de straal uit de lobby, anders die van de spelgrootte of de algemene `hidingZone`) en stopt weer als alle zoekers eruit zijn; alleen het verstopteam ziet dat (de zoekers krijgen geen endgame-status en geen logregel). De server baseert dat op de GPS-positie die de telefoons van de zoekers sturen (ook als live delen uit staat) en negeert posities ouder dan 5 minuten; zonder vastgezette halte of zonder GPS is er geen endgame. Het verstopteam ziet de zoekers tijdens de ronde altijd op de kaart (rode stip met naam en hoe oud de positie is, de laatst bekende positie van deze ronde); dat staat los van live delen, dat alleen bepaalt of teamgenoten elkaar zien. Zoekers zien de verstoppers nooit. **Testmodus:** zet `?mode=test` achter de URL (uit met `?mode=normal` of de knop Uitzetten). Daarmee kan een speler een gesimuleerde locatie kiezen (knop "Op midden van de kaart", daarna de speld verslepen, bijv. naar een echt station); de app gebruikt die dan overal in plaats van de GPS: vragen, positie naar de server (endgame, verstopteam), vastzetten op een halte. De testmodus blijft op dat toestel aan tot je hem uitzet en staat niet in de lobby. Een uitnodigingslink die je in de testmodus deelt, zet de testmodus ook aan bij wie hem opent. Buiten de testmodus geldt altijd de echte GPS. Een willekeurige-vraagkaart (`randomize`) werkt in het antwoordvenster van elke vraag: de vervangende vraag is een andere, nog niet gestelde vraag uit dezelfde categorie en wordt meteen gesteld (antwoordtijd begint opnieuw); de oorspronkelijke vraag telt niet als gesteld. Voor radiusvragen kiest de server uit `"randomize": { "radii": [{ "radius": 1, "unit": "kilometers" }, ...] }` in `rules.json`, of als die lijst leeg is uit de stralen van het vragenmenu; voor foto-vragen uit de andere, nog niet gestelde foto-vragen van het vragenmenu; voor thermometervragen uit een andere nog niet gestelde thermometervraag van de zoekers.

`GET /api/content` laat alleen een samenvatting zien (aantal kaarten per soort, of de regels geladen zijn), nooit de kaartteksten.

**Back-up:** het volume bevat `games.sqlite`, `cards.json`, `rules.json`, `vapid.json` (sleutels voor meldingen) en `backups/`. Spellen worden na 14 dagen zonder activiteit vanzelf opgeruimd (of eerder via de beheerpagina).

_Automatisch:_ de server maakt elke nacht (standaard om 04:00 servertijd) een back-up in `/data/backups/data/`: één JSON-bestand met een consistente kopie van de database (`VACUUM INTO`, ook tijdens een spel) en de kaart-, regel- en sleutelbestanden. De laatste 7 blijven bewaard. Instellen met omgevingsvariabelen van de `server`-service: `BACKUP_KEEP` (aantal bewaren, `0` = uit) en `BACKUP_HOUR` (uur, 0-23); in de stack zijn dat `JLHS_BACKUP_KEEP` en `JLHS_BACKUP_HOUR`. Op de beheerpagina, tab **Back-ups**, zie je de lijst, kun je een back-up downloaden en er direct een maken. Download ze af en toe: een back-up op hetzelfde volume helpt niet als de schijf kapotgaat.

_Terugzetten:_ op de beheerpagina, tab **Back-ups**, klik je bij een back-up op **Terugzetten**, of kies je onderaan een eerder gedownload bestand (bijvoorbeeld op een nieuwe server). Na een bevestiging controleert de server of de back-up heel is, maakt hij eerst zelf een back-up van de huidige stand (zodat je dit kunt terugdraaien), vervangt dan spellen, kaarten, regels en sleutels voor meldingen en start zichzelf opnieuw (Docker doet dat door `restart: unless-stopped`). Iedereen wordt even losgekoppeld; de pagina gaat daarna zelf weer verder. Werkt de beheerpagina niet meer, dan kan het ook met de opdrachtregel: stop de stack, zet het bestand in de huidige map en draai

```bash
docker run --rm --user node -v jetlag_data:/data -v "$PWD":/backup <serverimage> \
  node src/restore-cli.ts /backup/backup-2030-01-01T04-00-00-000Z.json /data
```

en start de stack weer.

_Volledige kopie van het volume_ (bijvoorbeeld voor een verhuizing; de volumenaam is `<stacknaam>_data`, bijvoorbeeld `jetlag_data`):

```bash
docker run --rm -v jetlag_data:/data:ro -v "$PWD":/backup alpine tar czf /backup/jetlag-data.tgz -C /data .
```

Terugzetten (stop eerst de stack):

```bash
docker run --rm -v jetlag_data:/data -v "$PWD":/backup alpine tar xzf /backup/jetlag-data.tgz -C /data
```

## Expert mode

Expert mode is een uitbreiding in `cards.json` met `"expert": true`. Staat die uitbreiding in de lobby aan, dan gelden de regels onder `expert` in `rules.json` en vervalt een deel van het basisdeck. De getallen en kaarten voer je zelf in (Cards en Rules op `/admin`, of in de ruwe JSON).

In `cards.json`:

```json
"expansions": [
    {
        "id": "expert",
        "name": "Expert",
        "expert": true,
        "removeBase": [{ "type": "curse" }, { "type": "time-bonus", "minutes": 5 }]
    }
]
```

`removeBase` haalt basiskaarten uit het deck zolang de uitbreiding aan staat (alle curses, of tijdbonussen van een bepaald aantal minuten). Kaarten van de uitbreiding zelf krijgen `"expansion": "expert"`.

In `rules.json` (alleen wat afwijkt):

```json
"expert": {
    "handLimit": 6,
    "removeCategories": ["measuring", "tentacles"],
    "categories": {
        "radius": { "noDraw": 4, "noKeep": 2 },
        "weather": { "draw": 2, "keep": 1, "answerMinutes": 5 }
    },
    "questionMenu": { "...": "vervangt het vragenmenu" },
    "sizes": { "small": { "categories": {} } },
    "noRepeat": true,
    "startingEffects": ["veto"]
}
```

- `noDraw`/`noKeep`: wat de verstopper trekt en houdt bij het antwoord "nee" (Radar, Thermometer, Matching).
- `weather`: nieuwe categorie; de zoekers kiezen een soort (temperatuur, wind, luchtkwaliteit, kans op regen, luchtvochtigheid) en de verstoppers antwoorden hoger of lager. Een lege `questionMenu.weather` betekent alle soorten.
- `noRepeat`: een vraag mag niet opnieuw tot alle vragen van de categorie uit het menu gesteld zijn.
- `endgame`: `{ "cannotAnswer": true, "leaveAfterMinutes": N }`. Met `cannotAnswer` kunnen de verstoppers in de endgame "Kan niet beantwoorden" kiezen en krijgen ze toch kaarten. Met `leaveAfterMinutes` stopt de endgame pas als alle zoekers N minuten buiten het verstopgebied zijn (zonder: meteen). Foto's moeten vers zijn: de app kan dat niet afdwingen, spreek het af.
- `startingEffects`: de verstoppers beginnen elke ronde met een kaart met dit effect (de server haalt hem uit het deck).

Willekeurige tijdbonus: een kaart met effect `{ "kind": "time-bonus-random", "minutesPerPip": { "small": 1, "medium": 1, "large": 1 }, "dice": 1, "sides": 6 }`. Aan het eind van de ronde gooit de server de dobbelstenen voor elke zo'n kaart in de hand; de som maal `minutesPerPip` telt als tijdbonus. Vaste tijdbonussen blijven gewoon `time-bonus`.

Expert-curses gebruiken extra velden in het `effect` van een curse (zet ze in de ruwe JSON; het kaartformulier laat ze ongemoeid):

- `banAfterNo`: minuten vragenstop na elk antwoord "nee", rest van de ronde (per spelgrootte mogelijk).
- `resolution`: `{ failBanMinutes, failDraw, failKeep }`. De verstoppers melden of de zoekers slaagden; bij mislukken volgt een vragenstop en/of trekken en houden.
- `secretQuestion`: `{ minutes }`. De verstoppers kiezen een geheime vraag; stellen de zoekers hem, dan gaat de curse pas in en loopt `minutes` minuten.
- `onlyCategories` met `repeatReward`: tot een radar-hit alleen die categorieën; een misser telt niet mee en de curse eindigt bij het eerste "ja".
- `rewardMods`: lijst met `categories`, `chooseCategory`, `excludeCategories`, `extraDraw`, `extraKeep`, `unlimitedBonusKeep`, `gamble` (`threshold`, `sides`) en `freeCategories`; ze gelden zolang de curse loopt.
- `handBonus`, `deckOnly` (alleen deze kaartsoorten blijven in het deck), `searchDeck` (kaart uit het deck kiezen) en `perStation` (`{ draw, keep }`, de verstoppers trekken per halte met een knop).

Extra casting costs (`castingCost.kind`): `discard-bonus-minutes` (`minutes`), `discard-random` (`count`), `reduce-hand` (`by`), `questions-answered` (`min`), en `discard-hand` met `except` (bijv. `"time-bonus"`). Twee kosten tegelijk (bijv. zoekers off-transit en twee kaarten weggooien) combineer je met `castingCost` (voorwaarde) plus `cost: { "discard": 2 }` op de kaart.

## Foto-vragen

Zoekers kunnen een foto-vraag stellen (uit het vragenmenu of vrije tekst); de verstoppers beantwoorden die met een foto (jpeg, png of webp, maximaal 5 MB; de app verkleint hem eerst). Zet daarvoor een categorie `photo` in `rules.json` met `draw`, `keep` en `answerMinutes`, net als bij de andere vragen. Zonder die categorie zijn foto-vragen uit. Op de beheerpagina staat `photo` als optionele categorie onder "Per vraagcategorie".

## Vragenmenu

In `questionMenu` in `rules.json` (beheerpagina: "Vragenmenu") zet je per categorie vaste vragen. De zoekers zien ze in het vragenmenu ("Vraag toevoegen") als knoppen; een tik zet de vraag met die waarden op het midden van de kaart. Vragen die deze ronde al gesteld zijn, staan erbij als "al gesteld" (ze mogen opnieuw).

```json
"questionMenu": {
    "radius": [{ "radius": 1, "unit": "kilometers" }],
    "thermometer": [{ "distance": 2, "unit": "kilometers" }],
    "tentacles": [{ "locationType": "museum", "radius": 2, "unit": "kilometers" }],
    "matching": [{ "type": "zone" }],
    "measuring": [{ "type": "rail-measure", "sizes": ["large"] }],
    "photo": [{ "id": "deur", "text": "Een rode deur" }],
    "customPhoto": true
}
```

- `sizes` (optioneel, bij elke vraag): alleen bij die spelgroottes; zonder `sizes` altijd.
- `type` en `locationType` zijn de soorten uit de kaart-app; de beheerpagina biedt ze als keuzelijst.
- Radius met `{ "free": true }` (beheerpagina: "Vrije keuze") zet een radiusvraag in het menu waarvan de zoekers zelf de straal kiezen.
- Zone- en grensvragen (`zone`, `letter-zone`, `admin-measure`) krijgen met `adminLevel` (2 t/m 10, het OSM `admin_level`) een vast bestuurlijk niveau; elk niveau telt als een eigen vraag. Zonder `adminLevel` geldt het standaardniveau van de kaart-app.
- Nieuwe soorten die de app zelf uitrekent: matching `same-street` (zelfde straat of pad: de dichtstbijzijnde straat met een naam, alle stukken met die naam in het speelgebied, met een strook van 30 m), matching `same-landmass` (zelfde eiland, `place=island`/`islet`, of het vasteland), measuring `water` (dichter bij of verder van een waterlichaam met een naam, `natural=water`) en measuring `sea-level` (hoger of lager dan de zoekers; hoogte uit de open Terrain Tiles op `s3.amazonaws.com`, dus de telefoons moeten die kunnen bereiken).
- Tentacles met `"locationType": "metro_line"`: welke metrolijn (OSM `route=subway`) het dichtst bij de verstoppers ligt, van de lijnen binnen de straal. Straal en spelgrootte vul je zelf in.
- Foto-vragen hebben een vaste `id` (de beheerpagina maakt die zelf) zodat de server weet welke al gesteld is: een foto-vraag mag ook meerdere keren per ronde. Een eigen antwoordtijd kan met `answerMinutes` (ook per spelgrootte); anders geldt die van de categorie `photo`.
- `customPhoto: false`: zoekers kunnen alleen foto-vragen uit de lijst stellen, niet zelf typen.
- Foto-vragen: `"proof"` is `"photo"` (standaard), `"video"` of `"photo-or-video"`, en `"count"` (1-20) is het aantal bestanden dat de verstopper moet sturen (bijv. `{ "id": "bomen", "text": "Drie bomen", "count": 3 }` of `{ "id": "tijdlapse", "text": "Een timelapse", "proof": "video" }`). De vraag is pas beantwoord (en de beloning start) na het laatste bestand; een video mag tot 40 MB. Op de beheerpagina staan hiervoor een keuzelijst en een getal naast de vraag.
- Foto-vraag met een willekeurige plek: voeg `"randomSpot": { "max": 4, "unit": "meters" }` toe (`unit` is `meters` of `feet`; `max` is één getal of per grootte `{ "small": .., "medium": .., "large": .. }`). De server loot bij het stellen een richting (1-8, 1 = N, 2 = NE, … 8 = NW), een afstand van 0 t/m `max` keer 100 `unit` en een kijkrichting (1-8). Het verstopteam ziet op de kaart de plek (gemeten vanaf de vastgezette halte) met een pijl voor de kijkrichting; de zoekers zien het pas na de ronde. Een randomize-kaart loot opnieuw. Op de beheerpagina staan een keuzelijst en een getal naast de vraag.
- Matching `same-longitude` en `same-latitude`: zelfde hele graad (71.0001 en 71.9999 zijn gelijk, zonder afronden). Met `"precision": 1` telt één decimaal extra (voor klein/middel); zet dan twee regels in het menu met `sizes`. `same-elevation`: hoogte van de verstopper binnen ±30% van die van de zoekers. Ecoregio en IHO-water zijn er nog niet.
- Weer-vragen werken als de andere vragen: "Add Question" voegt ze toe aan de vragenlijst in de zijbalk (met de meting van de zoekers en een momentopname van het weer op een raster van 10×10 punten, Open-Meteo). De kaart toont direct de zone voor "Hoger" of "Lager" (wissel in de kaart van de vraag), de vraag stel je met de knop in de kaart, en na het antwoord van de verstopper staat de uitkomst in de vraag. Lukt het ophalen niet, dan blijft de vraag zonder zone; sluit de zone de verstopper uit, dan wordt hij niet getekend.

Kaarten en regels worden vastgelegd bij de start van een spel: wijzigingen gelden pas in een nieuw spel.

De foto's staan in `/data/photos/<spelcode>/`. Ze worden verwijderd zodra het spel terug naar de lobby gaat of verwijderd wordt, en uiterlijk 7 dagen na het uploaden.

## Speelgroepen en eindstand

Een speelgroep (naam + code) koppelt spellen aan elkaar, bijvoorbeeld voor een spelavond of een vaste groep spelers. De spelleider maakt of kiest een groep in de lobby (of vult de code in bij "Nieuw spel"); iedereen in het spel ziet daarna de **Eindstand**: per team (spelers met dezelfde namen tellen samen, ook als het team per spel anders heet), per speler en per spel. De rondes staan in `games.sqlite` bij de groep en blijven dus bestaan als het spel wordt opgeruimd. Op `/admin` (tab Spellen) zie en verwijder je groepen.

## Feedback van spelers

Aan het einde van elke ronde vraagt de app iedereen om een cijfer (smileys) en een opmerking. Daarnaast staat in de spelbalk altijd een kleine knop **Feedback** voor losse opmerkingen. Je leest alles op `/admin` in het tabblad **Feedback** (met speler, team, rol, ronde en het gemiddelde cijfer) en kunt een bericht verwijderen. Feedback staat in de database op het volume `data` (dus ook in de back-ups) en blijft bewaard als het spel zelf na 14 dagen wordt opgeruimd.

## Meldingen op de telefoon

In het spelvenster zet iedere speler met **Notifications** meldingen aan voor de eigen telefoon. Ze komen ook als de app op de achtergrond staat. Je krijgt dan een melding bij:

- een nieuwe vraag (verstoppers) en een antwoord (zoekers);
- gespeelde kaarten en curses, en het einde van een curse;
- het einde van de verstoptijd, nog 1 minuut antwoordtijd en een te laat antwoord;
- "gevonden", het einde van een ronde en een nieuwe ronde.

Op een **iPhone** werkt dit alleen als de app op het beginscherm staat: open de site in Safari, kies Delen en dan Zet op beginscherm, en open de app vanaf daar. Op **Android** werkt het in Chrome direct.

De server maakt bij de eerste start zelf de sleutels voor meldingen aan (`/data/vapid.json`). Bewaar dat bestand bij je back-up: zonder deze sleutels moet iedereen meldingen opnieuw aanzetten. De server moet naar buiten kunnen naar de pushdiensten van Google, Apple en Mozilla.

## Monitoring en meldingen

**Overpass-status.** Op de beheerpagina (`/admin`) staat bovenaan of de eigen Overpass-server antwoordt en wanneer de data voor het laatst is bijgewerkt (rood als dat meer dan 3 uur geleden is, want hij werkt elk uur bij). De server vraagt dat zelf op via `OVERPASS_URL` (in `stack.yml` standaard `http://jetlag-overpass`; ander adres met `JLHS_OVERPASS_URL`).

**Uptime-checks.** De spelserver kan zichzelf niet melden als hij uitvalt, gebruik daarom een externe dienst, zoals Better Stack of een Uptime Kuma op een andere machine. Laat die op `https://<domein>` deze adressen controleren (elke minuut is genoeg):

| Adres                  | Wat het controleert           | Goed als                                  |
| ---------------------- | ----------------------------- | ----------------------------------------- |
| `/healthcheck`         | de app (nginx)                | status 200, tekst `ok`                    |
| `/api/content`         | de spelserver (en de kaarten) | status 200                                |
| `/overpass/api/status` | de eigen Overpass-server      | status 200 en tekst met `Rate limit` erin |

Tijdens de eerste import van Overpass (uren) geeft het derde adres de melding van de app; zet die check pas aan als de import klaar is.

**Fouten van telefoons.** Zet in de stack `JLHS_ALERT_WEBHOOK_URL` op een webhook, bijvoorbeeld `https://ntfy.sh/een-lastig-te-raden-naam` (installeer de ntfy-app en abonneer je op dat onderwerp). De server stuurt dan een bericht bij elke _nieuwe_ fout van een telefoon, gebundeld tot hoogstens één bericht per 5 minuten. Herhalingen van dezelfde fout geven geen nieuw bericht. Alle fouten staan ook op `/admin` onder **Errors**.

## Externe diensten

De app laadt geen tracking, lettertypen of code van andere sites meer. Wat overblijft:

- **Kaarttegels** van CARTO (en OpenStreetMap/Thunderforest als je die in de opties kiest).
- **Zoeken naar plaatsen** via Photon (komoot) en **grenzen van regio's** via Nominatim, als terugval wanneer de eigen Overpass-server ze niet heeft.
- **Publieke Overpass-servers**, alleen als de eigen server niet antwoordt.
- **Pushdiensten** van Google/Apple/Mozilla, voor meldingen (vanaf de spelserver).
- **Pastebin**, alleen als je een kaart deelt via Share.

## Problemen oplossen

- **"De spelserver is niet bereikbaar" (of fout 405/503 bij "Create new game").** Het verzoek naar `/api` komt bij de app aan in plaats van bij de spelserver. Controleer:

    1. of de container `server` draait. Lukt het ophalen niet (`denied`/`unauthorized`), zet dan het package `jetlaghideandseek-server` op GitHub op Public;
    2. of de stack de nieuwste `stack.yml` gebruikt (twee services: `app` en `server`; Overpass staat in een eigen stack);
    3. `https://` + je domein + `/api/content`: dit moet JSON geven. Zie je de app, dan mist Traefik de router `jetlag-api` (zelfde netwerk, entrypoint en certresolver als de app).

- **`/overpass/api/status` laat de app zien, of "De eigen Overpass-server is (nog) niet klaar".** Traefik stuurt alleen verkeer naar containers die _healthy_ zijn. Tijdens de import is de `overpass`-container dat nog niet; dan komt het verzoek bij de app uit. Kijk in Dockhand naar de status en de logs van `overpass` in de Overpass-stack. Na de import wordt hij vanzelf healthy en neemt de app hem automatisch over.

## Goed om te weten

- De `app`-container draait op poort 8080, de `server` op poort 3000 en `overpass` op poort 80. Ze zijn alleen via Traefik bereikbaar. Beide geven `ok` terug op `/healthcheck` (binnen de container; via het domein komt `/healthcheck` bij de app uit).
- Het image draait in de root van het domein (`/`). Wil je het onder een submap draaien, bouw het dan zelf met `docker build --build-arg BASE_PATH=/submap .`.
- Een nieuwe versie uitrollen: merge naar `master`, wacht tot de Action klaar is en herstart (redeploy) de app-stack in Dockhand. Door `pull_policy: always` haalt hij dan het nieuwe image op. De Overpass-stack hoef je daarvoor niet aan te raken. Kaarten, regels, spellen, speelgroepen en meldingssleutels blijven bewaard: ze staan in het volume `data`, niet in het image.
- Spelers met de app al open krijgen de nieuwe versie bij de volgende keer laden; de service worker wordt nooit gecachet.
- De Traefik-labels zijn voor Traefik met de Docker-provider (`--providers.docker`), v2 of v3.

## Beveiliging

- **Limieten per IP-adres:** maximaal 20 spellen per uur aanmaken en 30 keer meedoen per 10 minuten (ook foute codes tellen mee). Daarna krijgt de telefoon een melding "Te veel pogingen". Het adres komt uit `X-Forwarded-For`; staat er meer dan Traefik voor de server, zet dan `JLHS_TRUSTED_PROXIES` goed, anders deelt iedereen één adres (of kan een client zijn adres vervalsen).
- **Sessies verlopen** na 30 dagen zonder gebruik. Wie daarna terugkomt, moet opnieuw met de spelcode meedoen.
- **Beveiligingsheaders** (`docker/security-headers.conf`): Content-Security-Policy, Permissions-Policy (alleen locatie voor de site zelf), `nosniff`, en geen inbedding in een frame. De CSP staat `https:` toe voor kaarttegels en Overpass/Photon/Nominatim, zodat ook zelf ingestelde servers werken. Merk je dat iets geblokkeerd wordt, kijk dan in de console van de browser naar "Content-Security-Policy".
