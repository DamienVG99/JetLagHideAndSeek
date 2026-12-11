# Testronde op echte telefoons

Een proefronde van een half uur met 2–3 telefoons, vóór het eerste echte spel. Gebruik minstens één Android-telefoon en, als je die hebt, een iPhone. Zet bij elk punt een vinkje of schrijf op wat er misging (met een schermafbeelding). Fouten die de app zelf ziet, staan daarna op de beheerpagina onder **Errors**.

## Voorbereiding

- [ ] De stack is bijgewerkt en `https://<domein>/api/content` geeft JSON.
- [ ] Op `/admin` staan geldige kaarten en regels (een korte verstoptijd, bijv. 2 minuten, is handig voor de test).
- [ ] iPhone: de app staat op het beginscherm (Safari, Delen, Zet op beginscherm) en is vanaf daar geopend.

## Lobby

- [ ] Telefoon 1 maakt een spel; telefoon 2 en 3 doen mee via de QR-code of de link.
- [ ] Teams maken, het verstopteam kiezen, speelgebied en spelgrootte kiezen, uitbreidingen aan/uit.
- [ ] Op elke telefoon: **Notifications** aanzetten en toestemming geven.

## Spelen

- [ ] Spel starten: iedereen ziet de verstoptijd aftellen.
- [ ] De verstopper zet **Start seeking now**; zoekers krijgen een melding (ook met het scherm uit).
- [ ] Een zoeker voegt een Radius-vraag toe en kiest **Ask from my location**: de vraag staat op zijn plek.
- [ ] De verstopper krijgt een melding; in **Answer** staat het berekende antwoord ("Your answer: …"). Klopt het met waar hij staat?
- [ ] Versturen; de zoeker ziet het antwoord op de kaart en krijgt een melding.
- [ ] Kaarten trekken en houden; een kaart spelen (bijv. een curse); de zoekers zien de curse.
- [ ] Een Tentacles- en een Matching-vraag: is het berekende antwoord juist, en hoe lang duurt het?
- [ ] "Found them!" en bevestigen; de scores kloppen.

## Mobiel en verbinding

- [ ] Zoomen en schuiven blijft soepel, ook met 3–4 vragen op de kaart.
- [ ] Vliegtuigmodus aan, een vraag aanpassen, vliegtuigmodus uit: de wijziging komt bij de anderen aan.
- [ ] App een paar minuten op de achtergrond: bij terugkomen is alles direct bijgewerkt.
- [ ] Batterij: hoeveel procent kost een half uur spelen (GPS staat aan)?

## Na afloop

- [ ] Beheerpagina, **Errors**: staan er fouten? Neem ze mee in een nieuw issue.
- [ ] Wat was onduidelijk of onhandig? Schrijf het op; dat zijn de volgende verbeteringen.
