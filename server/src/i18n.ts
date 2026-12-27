// Taal van de servermeldingen. De bronteksten in de code zijn Nederlands met
// `{naam}`-parameters; de Engelse vertaling staat in EN hieronder. De taal
// komt van de telefoon: de app stuurt `Accept-Language` mee (de gekozen taal
// uit Opties of anders die van de browser).

export type Lang = "nl" | "en";

/** Eerste taal uit een Accept-Language-kop die we kennen; anders Nederlands. */
export const pickLang = (header: string | string[] | undefined): Lang => {
    const value = Array.isArray(header) ? header.join(",") : (header ?? "");
    for (const part of value.split(",")) {
        const code = part.trim().toLowerCase().split(/[-;]/)[0];
        if (code === "nl" || code === "en") return code;
    }
    return "nl";
};

export type Params = Record<string, unknown>;

const fill = (text: string, lang: Lang, params?: Params) => {
    let out = text;
    for (const [key, value] of Object.entries(params ?? {})) {
        // Een parameter kan zelf al in beide talen klaarstaan
        const shown =
            value && typeof value === "object" && lang in value
                ? (value as Localized)[lang]
                : value;
        out = out.replaceAll(`{${key}}`, String(shown));
    }
    return out;
};

/** Zet een Nederlandse brontekst met parameters om naar `lang`. */
export const translate = (message: string, lang: Lang, params?: Params) =>
    fill(lang === "en" ? (EN[message] ?? message) : message, lang, params);

/** Beide talen tegelijk, voor meldingen die pas later getoond worden. */
export type Localized = { nl: string; en: string };
export const both = (message: string, params?: Params): Localized => ({
    nl: translate(message, "nl", params),
    en: translate(message, "en", params),
});

export const EN: Record<string, string> = {
    "Onbekend voertuig": "Unknown vehicle",
    "Ongeldig kaartgebied": "Invalid map area",
    "Kies precies 1 kaart als casting cost":
        "Choose exactly 1 card as casting cost",
    "Kies precies {n} kaarten als casting cost":
        "Choose exactly {n} cards as casting cost",
    "Deze casting cost vraagt kaarten van een andere soort":
        "This casting cost needs cards of a different type",
    "Deze curse heeft geen kaarten als casting cost":
        "This curse has no cards as casting cost",
    "Bevestig dat de voorwaarde voor de zoekers klopt":
        "Confirm that the condition for the seekers is met",
    "Voor deze curse hoef je niets meer te doen":
        "There is nothing left for you to do for this curse",
    "Voor deze opdracht is bewijs nodig": "This task needs proof",
    "Voor deze opdracht is een video nodig": "This task needs a video",
    "Voor deze opdracht is een foto nodig": "This task needs a photo",
    "Voor deze opdracht is geen bewijs nodig": "This task needs no proof",
    "Vul in wat je gegooid hebt (1 tot en met {n})":
        "Enter what you rolled (1 to {n})",
    "Video is te groot (max {mb} MB)": "The video is too large (max {mb} MB)",
    "Alleen jpeg, png, webp, mp4, mov of webm is toegestaan":
        "Only jpeg, png, webp, mp4, mov or webm is allowed",
    "Dit is geen geldig bestand": "This is not a valid file",
    "alleen curses hebben een casting cost": "only curses have a casting cost",
    "Foto-vragen stel je met 'ask-photo'":
        "Photo questions are asked with 'ask-photo'",
    "Foto-vragen staan niet in de regels van dit spel":
        "Photo questions are not in the rules of this game",
    "Kies een foto-vraag of typ er een": "Pick a photo question or type one",
    "Onbekende foto-vraag": "Unknown photo question",
    "Deze foto-vraag is deze ronde al gesteld":
        "This photo question has already been asked this round",
    "Zelf een foto-vraag typen staat uit: kies er een uit de lijst":
        "Typing your own photo question is off: pick one from the list",
    "Er is geen andere, nog niet gestelde foto-vraag":
        "There is no other photo question that has not been asked yet",
    "Er is geen andere thermometerafstand in het vragenmenu":
        "There is no other thermometer distance in the question menu",
    "Een foto-vraag beantwoord je met een foto":
        "A photo question is answered with a photo",
    "Dit is geen foto-vraag": "This is not a photo question",
    "'Kan niet beantwoorden' kan alleen in de endgame van Expert mode":
        "'Cannot answer' only works in the endgame of Expert mode",
    "Er loopt een vragenstop: vragen stellen kan nu niet":
        "A question ban is running: you cannot ask questions now",
    "Door een curse mag nu alleen een bepaalde vraag":
        "Because of a curse, only certain questions are allowed now",
    "Kies tijdbonussen die samen minstens {minutes} minuten waard zijn":
        "Choose time bonuses worth at least {minutes} minutes together",
    "Je hebt te weinig kaarten om weg te gooien":
        "You do not have enough cards to discard",
    "Er moeten eerst {min} vragen beantwoord zijn (nu {answered})":
        "{min} questions must be answered first (now {answered})",
    "Kies een vraagcategorie": "Choose a question category",
    "Kies een geheime vraag": "Choose a secret question",
    "Die vraag is al gesteld": "That question has already been asked",
    "Kies een kaart uit het deck": "Choose a card from the deck",
    "Er valt niets te dobbelen": "There is nothing to roll for",
    "Deze curse heeft niets af te handelen":
        "This curse has nothing to resolve",
    "Deze curse loopt niet": "This curse is not running",
    "Het deck is leeg": "The deck is empty",
    "Dit is geen weer-vraag": "This is not a weather question",
    "Een weer-vraag beantwoord je met 'answer-weather'":
        "A weather question is answered with 'answer-weather'",
    "Weer-vragen staan niet in de regels van dit spel":
        "Weather questions are not in the rules of this game",
    "Deze weer-vraag staat niet in het menu":
        "This weather question is not in the menu",
    "Deze vraag is al gesteld en mag niet opnieuw":
        "This question has already been asked and cannot be asked again",
    "Er is geen andere, nog niet gestelde weer-vraag":
        "There is no other weather question that has not been asked yet",
    "Kies hoger of lager": "Choose higher or lower",
    "noDraw en noKeep horen bij elkaar": "noDraw and noKeep belong together",
    "noKeep mag niet groter zijn dan noDraw":
        "noKeep must not be larger than noDraw",
    "Foto is te groot (max 5 MB)": "The photo is too large (max 5 MB)",
    "Alleen jpeg, png of webp is toegestaan":
        "Only jpeg, png or webp is allowed",
    "Vraag ontbreekt": "The question is missing",
    "Deze vraag vraagt om een foto, geen video":
        "This question asks for a photo, not a video",
    "Deze vraag vraagt om een video, geen foto":
        "This question asks for a video, not a photo",
    "Dit is geen geldige foto": "This is not a valid photo",
    "Foto niet gevonden": "Photo not found",
    "Foto is al opgeruimd": "The photo has already been removed",
    "Ongeldige actie: {reason}": "Invalid action: {reason}",
    "Te veel pogingen, probeer het later opnieuw":
        "Too many attempts, try again later",
    "Geef de speelgroep een naam": "Give the play group a name",
    "Naam van de speelgroep is te lang": "Play group name is too long",
    "Speelgroep niet gevonden": "Play group not found",
    "Te veel speelgroepen": "Too many play groups",
    "Onbekende back-up": "Unknown backup",
    "Bevestiging ontbreekt": "Confirmation is missing",
    "Terugzetten kan hier niet": "Restoring is not possible here",
    "Dit is geen geldig back-upbestand": "This is not a valid backup file",
    "De database in deze back-up is beschadigd":
        "The database in this backup is damaged",
    "De verstopplek staat al vast": "The hiding spot is already locked",
    "'Gevonden' is al gemeld": "'Found' has already been reported",
    "Al gemeld; wacht op de verstoppers":
        "Already reported; wait for the hiders",
    "Alleen de spelleider kan dit": "Only the game leader can do this",
    "Alleen het verstopteam of de spelleider kan dit":
        "Only the hiding team or the game leader can do this",
    "Alleen zoekers melden 'gevonden'": "Only seekers can report 'found'",
    "Alleen zoekers stellen vragen": "Only seekers ask questions",
    "Alleen zoekers voltooien een curse": "Only seekers complete a curse",
    "Onbekende feed": "Unknown feed",
    "Er loopt al een GTFS-import": "A GTFS import is already running",
    "Er loopt een import voor deze feed": "An import is running for this feed",
    "De zone is geen geldige polygoon": "The zone is not a valid polygon",
    "Onbekend soort dag": "Unknown kind of day",
    "Ongeldig tijdvak": "Invalid time window",
    "Deze feed is nog niet geïmporteerd": "This feed has not been imported yet",
    "Ongeldige waarde voor de reisplanner":
        "Invalid value for the journey planner",
    "Voor deze dag is geen reisplanner-gegevens; importeer de dienstregeling opnieuw":
        "There is no journey planner data for this day; import the timetable again",
    "Onbekende halte": "Unknown stop",
    "De reisplanner is opnieuw gestart": "The journey planner was restarted",
    "Beheer staat uit: zet ADMIN_PASSWORD voor de server":
        "Admin is off: set ADMIN_PASSWORD for the server",
    "Berichten staan uit in dit spel": "Messages are off in this game",
    "Curse niet gevonden": "Curse not found",
    "Dat team kan zich niet verstoppen": "That team cannot hide",
    "De huidige ronde is nog niet afgelopen":
        "The current round has not ended yet",
    "De kaarten of regels op de server ontbreken of bevatten fouten":
        "The cards or rules on the server are missing or contain errors",
    "De spelserver is niet bereikbaar: draait de container server, en stuurt Traefik /api ernaartoe? Zie DOCKHAND.md.":
        "The game server cannot be reached: is the server container running, and does Traefik send /api to it? See DOCKHAND.md.",
    "De verstoptijd is al voorbij": "The hiding time is already over",
    "De verstoptijd is nog niet voorbij": "The hiding time is not over yet",
    "De zoekers hebben niets gemeld": "The seekers have not reported anything",
    "Deze vraagcategorie staat uit door een curse":
        "This question category is switched off by a curse",
    "Deze vraag mag niet meer gesteld worden (curse)":
        "This question can no longer be asked (curse)",
    "Kies precies {n} vragen om uit te sluiten":
        "Choose exactly {n} questions to rule out",
    "Kies vragen uit verschillende categorieën":
        "Choose questions from different categories",
    "Een van die vragen is al gesteld":
        "One of those questions has already been asked",
    "Deze curse sluit geen vragen uit":
        "This curse does not rule out questions",
    "Deze kaart kun je niet in de endgame spelen":
        "You cannot play this card during the endgame",
    "Op deze curse staat geen bonus": "This curse has no bonus",
    "Deze curse is nog niet ingegaan": "This curse has not started yet",
    "Deze overtreding is al gemeld": "This violation was already reported",
    "Deze curse hoeft niet voltooid te worden":
        "This curse does not need to be completed",
    "Deze ronde is afgelopen": "This round has ended",
    "Deze vraag (zelfde soort en waarde) is deze ronde al gesteld":
        "This question (same kind and value) was already asked this round",
    "Deze vraag is al gesteld": "This question has already been asked",
    "Deze vraag staat niet open": "This question is not open",
    "Die kaart kun je niet dupliceren": "You cannot duplicate that card",
    "Die kaart zat niet bij de getrokken kaarten":
        "That card was not among the drawn cards",
    "Die kaart zit niet in je hand": "That card is not in your hand",
    "Kies de halte voor de time trap": "Choose the stop for the time trap",
    "Een time trap leggen kan pas als de verstoptijd voorbij is":
        "You can only place a time trap once the hiding time is over",
    "Je zit {away} m van {stop}, buiten het verstopgebied van {radius} m. Een time trap ligt alleen op een halte waar je kunt verstoppen.":
        "You are {away} m from {stop}, outside the hiding zone of {radius} m. A time trap can only be placed on a stop where you can hide.",
    "Op deze halte ligt al een time trap":
        "There is already a time trap on this stop",
    "Alleen een time trap hoort bij een halte":
        "Only a time trap goes with a stop",
    "Alleen zoekers melden dit": "Only seekers report this",
    "Deze time trap is niet afgegaan": "This time trap has not gone off",
    "Er is geen melding van de zoekers":
        "The seekers have not reported anything",
    "Onbekende time trap": "Unknown time trap",
    "Deze time trap is al afgegaan": "This time trap has already gone off",
    "De ronde loopt niet": "The round is not running",
    "Die straal is te groot": "That radius is too large",
    "Je zit {away} m van {stop}, buiten het verstopgebied van {radius} m. Ga eerst binnen de straal van een halte staan.":
        "You are {away} m from {stop}, outside the hiding zone of {radius} m. First move within the radius of a stop.",
    "De startplek van het verstopteam is nog niet bekend. Wacht tot de telefoon van een verstopper zijn plek heeft doorgegeven.":
        "The hiding team's starting point is not known yet. Wait until a hider's phone has sent its position.",
    "Verstoppen volgens de dienstregeling kan niet: er is geen dienstregeling voor deze dag geïmporteerd.":
        "Hiding by the timetable is not possible: no timetable has been imported for this day.",
    "Deze halte haal je volgens de dienstregeling niet op tijd ({minutes} minuten vanaf je startplek). Kies een halte die je wel kunt bereiken.":
        "According to the timetable you cannot reach this stop in time ({minutes} minutes from your starting point). Choose a stop you can reach.",
    "Alleen het verstopteam kan dit": "Only the hiding team can do this",
    "Een tijdbonus speel je niet: hij telt als hij aan het eind in je hand zit":
        "You don't play a time bonus: it counts when it is in your hand at the end",
    "Eerst moet 'gevonden' afgehandeld zijn": "'Found' must be settled first",
    "Er loopt een curse: vragen stellen kan nu niet":
        "A curse is running: you cannot ask questions now",
    "Er staat geen vraag open": "There is no open question",
    "De verstoppers verhuizen (move): wacht tot de klok afgelopen is":
        "The hiders are moving (move): wait until the clock runs out",
    "De verstoppers hebben na hun move nog geen nieuwe halte vastgezet":
        "The hiders have not locked a new stop since their move",
    "De move-tijd staat niet in de regels (rules.json)":
        "The move time is not set in the rules (rules.json)",
    "In de endgame kun je niet meer verhuizen":
        "You cannot move during the endgame",
    "Verhuizen kan pas als de verstoptijd voorbij is":
        "You can only move after the hiding time is over",
    "Je bent al aan het verhuizen": "You are already moving",
    "Beantwoord eerst de openstaande vraag": "Answer the open question first",
    "Er is geen andere, nog niet gestelde vraag in deze categorie":
        "There is no other unasked question in this category",
    "De vervangende vraag moet een andere, nog niet gestelde vraag zijn":
        "The replacement must be a different, not yet asked question",
    "Er staat nog een vraag open; wacht op het antwoord":
        "A question is still open; wait for the answer",
    "Er zijn geen kaarten om te kiezen": "There are no cards to choose from",
    "Er zijn minstens twee teams met spelers nodig":
        "At least two teams with players are needed",
    "Er zitten geen kaarten in het deck": "There are no cards in the deck",
    "Fout wachtwoord": "Wrong password",
    "Geen geldige JSON": "Not valid JSON",
    "Geen geldige vervangende vraag meegestuurd":
        "No valid replacement question was sent",
    "Het speelgebied kan alleen in de lobby veranderen":
        "The play area can only change in the lobby",
    "Het spel loopt al": "The game is already running",
    "Het spel loopt niet": "The game is not running",
    "Je kunt alleen kaarten uit je hand weggooien":
        "You can only discard cards from your hand",
    "Je kunt de gespeelde kaart niet ook weggooien":
        "You cannot also discard the card you play",
    "Je kunt jezelf niet verwijderen": "You cannot remove yourself",
    "Je zit niet (meer) in dit spel": "You are not (or no longer) in this game",
    "Je zit nog niet in een team": "You are not in a team yet",
    "Kan alleen in de lobby": "Only possible in the lobby",
    "Kies eerst de spelgrootte": "Choose the game size first",
    "Kies eerst het speelgebied": "Choose the play area first",
    "Kies eerst welke kaarten je houdt van de vorige vraag":
        "First choose which cards you keep from the previous question",
    "Kies welk team zich verstopt": "Choose which team hides",
    "Kies welke kaart je wilt dupliceren": "Choose which card to duplicate",
    "Niemand heeft 'gevonden' gemeld": "Nobody has reported 'found'",
    "Niet gevonden": "Not found",
    "Nog niet iedereen zit in een team": "Not everyone is in a team yet",
    "Onbekend bestand": "Unknown file",
    "Onbekende kaart": "Unknown card",
    "Ongeldig aantal dagen": "Invalid number of days",
    "Ongeldig antwoord": "Invalid answer",
    "Ongeldige aanmelding voor meldingen": "Invalid notification subscription",
    "Ongeldige invoer": "Invalid input",
    "Ongeldige positie": "Invalid position",
    "Posities delen staat uit": "Location sharing is off",
    Serverfout: "Server error",
    "Spel is vol": "The game is full",
    "Spel niet gevonden": "Game not found",
    "Deze ronde is nog niet afgelopen": "This round has not ended yet",
    "Kies een waardering van 1 tot 5": "Choose a rating from 1 to 5",
    "Je feedback is te lang": "Your feedback is too long",
    "Schrijf eerst je feedback": "Write your feedback first",
    "Je hebt al veel feedback gestuurd":
        "You have already sent a lot of feedback",
    "Feedback niet gevonden": "Feedback not found",
    "Speler bestaat niet": "Player does not exist",
    "Te vaak een fout wachtwoord; probeer het later":
        "Too many wrong passwords; try again later",
    "Te veel teams": "Too many teams",
    "Team bestaat niet": "Team does not exist",
    "Tekst ontbreekt": "Text is missing",
    "Van team wisselen kan alleen in de lobby":
        "You can only switch teams in the lobby",
    "Verstoppers passen de vragen niet aan":
        "Hiders do not change the questions",
    "Verzoek te groot": "Request too large",
    "Vraag niet gevonden": "Question not found",
    "Vragen stellen kan pas als de verstoptijd voorbij is":
        "You can ask questions once the hiding time is over",
    "Geen regels voor {category}-vragen": "No rules for {category} questions",
    "Kies precies 1 kaart": "Choose exactly 1 card",
    "Kies precies {n} kaarten": "Choose exactly {n} cards",
    "Kies precies 1 kaart om weg te gooien": "Choose exactly 1 card to discard",
    "Kies precies {n} kaarten om weg te gooien":
        "Choose exactly {n} cards to discard",
    "Je hand is vol (max {max}). Gooi eerst 1 kaart weg.":
        "Your hand is full (max {max}). Discard 1 card first.",
    "Je hand is vol (max {max}). Gooi eerst {n} kaarten weg.":
        "Your hand is full (max {max}). Discard {n} cards first.",
    "Daarna zou je hand te vol zijn (max {max}). Gooi eerst kaarten weg.":
        "Your hand would be too full (max {max}). Discard cards first.",
    "{file}: bestand ontbreekt in {dir}": "{file}: file is missing in {dir}",
    "{file}: kan niet gelezen worden ({reason})":
        "{file}: cannot be read ({reason})",
    "{file}: geen geldige JSON ({reason})": "{file}: not valid JSON ({reason})",
    'effect "{kind}" hoort bij type "{expected}", niet "{type}"':
        'effect "{kind}" belongs to type "{expected}", not "{type}"',
    'id "{id}" komt al voor': 'id "{id}" is used more than once',
    'uitbreiding "{expansion}" staat niet in "expansions"':
        'expansion "{expansion}" is not in "expansions"',
    'id "{id}" komt al voor bij cards[{first}]':
        'id "{id}" is already used at cards[{first}]',
    "keep mag niet groter zijn dan draw": "keep must not be larger than draw",
    ontbreekt: "is missing",
    "Ongeldig type: verwacht {expected}, gekregen {received}":
        "Invalid type: expected {expected}, received {received}",
    Verplicht: "Required",
    "Onbekende velden: {keys}": "Unknown fields: {keys}",
    "Ongeldige waarde: verwacht {options}": "Invalid value: expected {options}",
    "Te klein: minimaal {minimum}": "Too small: at least {minimum}",
    "Te groot: maximaal {maximum}": "Too large: at most {maximum}",
    "Moet een geheel getal zijn": "Must be a whole number",
};
