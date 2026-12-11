# Zelf hosten met Dockhand

De app draait als Docker Compose-stack in Dockhand, achter je bestaande Traefik. GitHub Actions bouwt het image automatisch bij elke push naar `master` en zet het op `ghcr.io/damienvg99/jetlaghideandseek:latest`. Op de server wordt dus niets gebouwd.

Het image is een kleine nginx-container met de gebouwde site. Er is geen database en er zijn geen volumes: alle gegevens (vragen, gekozen regio, cache) staan in de browser van de speler.

## Vooraf (eenmalig)

1. **GitHub Actions aanzetten.** Dit is een fork, en GitHub zet Actions op forks standaard uit. Ga naar het tabblad _Actions_ van de repo en zet workflows aan. Start daarna **Docker image** één keer met _Run workflow_ (of push naar `master`).
2. **Image beschikbaar maken.** Na de eerste run staat het image onder _Packages_ op je GitHub-profiel. Het is standaard privé. Kies één van twee:
    - Zet het package op **Public** (Package settings, Change visibility). Er staan geen geheimen in het image.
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

4. Deploy de stack. Na een paar seconden is de app bereikbaar op `https://` plus je `JLHS_DOMAIN`.

Zonder Dockhand kan het ook direct op de server:

```bash
JLHS_DOMAIN=jetlag.example.nl docker compose -f stack.yml -p jetlag up -d
```

## Goed om te weten

- Er draait één container, `app`, op poort 8080 (alleen via Traefik bereikbaar). `/healthcheck` geeft `ok` terug.
- Het image draait in de root van het domein (`/`). Wil je het onder een submap draaien, bouw het dan zelf met `docker build --build-arg BASE_PATH=/submap .`.
- Een nieuwe versie uitrollen: merge naar `master`, wacht tot de Action klaar is en herstart (redeploy) de stack in Dockhand. Door `pull_policy: always` haalt hij dan het nieuwe image op.
- Spelers met de app al open krijgen de nieuwe versie bij de volgende keer laden; de service worker wordt nooit gecachet.
- De Traefik-labels zijn voor Traefik met de Docker-provider (`--providers.docker`), v2 of v3.
