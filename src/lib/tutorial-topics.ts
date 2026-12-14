// Inhoud van de interactieve tutorial. Alleen uitleg over de werking van de
// app: geen kaartteksten, curses, namen of getallen uit het regelboek. Wat
// voor getallen gelden (tijden, aantallen) stelt de beheerder in op /admin.
import { t } from "@/i18n";

import type { TutorialOpenKey } from "./tutorial";

export type TutorialRole = "hider" | "seeker" | "host" | "admin";

export interface TutorialStep {
    title: string;
    /** Alinea's. */
    body: string[];
    bullets?: string[];
    /** Waarde van data-tutorial-id van het element dat oplicht. */
    target?: string;
    /** Of een CSS-selector (als er geen data-tutorial-id is). */
    selector?: string;
    position?: "top" | "bottom" | "center";
    /** De speler moet op het gemarkeerde element tikken; daarna gaat het door. */
    click?: boolean;
    /** Welke panelen open staan bij deze stap (leeg = alles dicht). */
    open?: TutorialOpenKey[];
}

export interface TutorialTopic {
    id: string;
    page: "map" | "admin" | "planner";
    title: string;
    summary: string;
    /** Voor wie dit onderwerp vooral bedoeld is (leeg = voor iedereen). */
    roles: TutorialRole[];
    /** Alleen voor het verstopteam: zoekers krijgen dit onderwerp niet te zien. */
    hiderOnly?: boolean;
    /** Op /admin en /planner: wacht tot dit element er is (na het inloggen). */
    ready?: string;
    steps: TutorialStep[];
}

export const topics = (): TutorialTopic[] => [
    {
        id: "start",
        page: "map",
        title: t("Welcome and overview"),
        summary: t("What this tool is and how the pieces fit together."),
        roles: [],
        steps: [
            {
                title: t("Welcome"),
                body: [
                    t(
                        "This tutorial shows the whole tool, one topic at a time. Highlighted buttons light up: where it says so, tap them yourself.",
                    ),
                    t(
                        "You can stop at any moment and start a topic again later with the “Tutorial” button. Topics for your role are marked.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Two ways to use it"),
                body: [
                    t(
                        "On your own: use the map as a helper. You choose a play area, add questions and see where the hider can still be. You can share this with a link.",
                    ),
                    t(
                        "Together: with the “Game” button everyone plays on their own phone. The server keeps the rules, deals the cards and keeps the score. Several phones can be one team.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("The buttons"),
                body: [
                    t(
                        "Game: create or join a game together. Share: send the map and questions as a link. Tutorial: this guide. Options: all settings.",
                    ),
                ],
                target: "tutorial-button",
                position: "top",
            },
            {
                title: t("Topics"),
                body: [
                    t(
                        "Next you choose a topic: the play area, questions, the lobby, hiding, cards, seeking, scores, test mode, and for the administrator the /admin and /planner pages.",
                    ),
                ],
                position: "center",
            },
        ],
    },
    {
        id: "area",
        page: "map",
        title: t("Play area and hiding zones"),
        summary: t("Choose where the game is played and which stops count."),
        roles: ["host"],
        steps: [
            {
                title: t("Choose the play area"),
                body: [
                    t(
                        "Tap the highlighted bar and search for a city, region or country. The map zooms to it.",
                    ),
                ],
                target: "place-picker",
                position: "bottom",
                click: true,
            },
            {
                title: t("Add, subtract, remove"),
                body: [
                    t(
                        "Search for more places and add them with +, or cut them out with −. The X removes a place completely.",
                    ),
                    t(
                        "Use “Clear Questions & Cache” if you change the area a lot.",
                    ),
                ],
                target: "place-picker-content",
                position: "bottom",
                open: ["place-picker"],
            },
            {
                title: t("Draw your own area"),
                body: [
                    t(
                        "Rather draw the area yourself? Use the polygon tool: tap points on the map and close the shape by tapping the first point again.",
                    ),
                ],
                selector: ".leaflet-draw-draw-polygon",
                position: "bottom",
                open: [],
            },
            {
                title: t("Hiding zones"),
                body: [
                    t(
                        "Open the panel on the right. It shows the stops (stations, tram, bus…) that count as hiding zones, with a circle around each of them.",
                    ),
                ],
                target: "right-sidebar-trigger",
                position: "bottom",
                click: true,
                open: [],
            },
            {
                title: t("What the zones do"),
                body: [
                    t(
                        "Questions cut away zones the hider cannot be in. What is left is where the hider can still be. In a game, the game leader sets the kinds of stops and the radius in the lobby.",
                    ),
                ],
                position: "center",
                open: [],
            },
        ],
    },
    {
        id: "questions",
        page: "map",
        title: t("Questions on the map"),
        summary: t(
            "Radius, thermometer, tentacles, matching, measuring and photo.",
        ),
        roles: ["seeker"],
        steps: [
            {
                title: t("Open the question list"),
                body: [
                    t(
                        "Tap the highlighted button to open the list of questions on the left.",
                    ),
                ],
                target: "left-sidebar-trigger",
                position: "bottom",
                click: true,
                open: [],
            },
            {
                title: t("Add a question"),
                body: [
                    t(
                        "“Add Question” makes a new question. You can also right-click on the map (or hold your finger down on a phone): the question is added at that spot.",
                    ),
                ],
                target: "add-questions-buttons",
                position: "top",
                open: ["left-sidebar"],
            },
            {
                title: t("Radius"),
                body: [
                    t(
                        "“Is the hider within this distance of this point?” Choose the distance and unit, move the point, and say inside or outside.",
                    ),
                ],
                position: "center",
                open: [],
            },
            {
                title: t("Thermometer"),
                body: [
                    t(
                        "“Warmer or colder?” You travel from a start to an end point. Warmer means the hider is closer to the end point, colder means closer to the start.",
                    ),
                ],
                bullets: [
                    t(
                        "In a game the app can tell you when you have walked far enough, and you can set the end point by hand.",
                    ),
                    t(
                        "The start is where you were when you asked. When a thermometer is randomized, it starts over; the lobby decides whether you keep the start point.",
                    ),
                ],
                position: "center",
                open: [],
            },
            {
                title: t("Tentacles"),
                body: [
                    t(
                        "“Which place near us is the hider closest to?” The app finds the places of the chosen kind within the distance (museums, zoos…) and cuts the map along the closest-place borders. A metro line is possible too.",
                    ),
                ],
                position: "center",
                open: [],
            },
            {
                title: t("Matching"),
                body: [
                    t(
                        "“Is the hider’s nearest … the same as ours?” For example the same area, the same airport, the same station letter, the same street or the same island.",
                    ),
                ],
                position: "center",
                open: [],
            },
            {
                title: t("Measuring"),
                body: [
                    t(
                        "“Is the hider closer to … than we are?” For example the coast, an airport, a train line, water or the height above sea level. The answer is closer or further.",
                    ),
                ],
                position: "center",
                open: [],
            },
            {
                title: t("Photo questions"),
                body: [
                    t(
                        "A photo question asks the hiders for a picture. They get a photo or video in the app and the seekers see it. There are no photo questions until the administrator adds them.",
                    ),
                ],
                position: "center",
                open: [],
            },
            {
                title: t("Share and hider mode"),
                body: [
                    t(
                        "Without a game you can share the map and questions with a link. A hider can switch on hider mode: the app then answers the questions from the hider’s position, and only the answers are shared.",
                    ),
                ],
                target: "share-questions-button",
                position: "top",
                open: [],
            },
        ],
    },
    {
        id: "lobby",
        page: "map",
        title: t("Create a game and the lobby"),
        summary: t("Create or join a game, teams, settings and start."),
        roles: ["host"],
        steps: [
            {
                title: t("Open the game"),
                body: [
                    t(
                        "Tap “Game”. The dot shows the connection: green is live, red is offline.",
                    ),
                ],
                target: "game-button",
                position: "top",
                click: true,
            },
            {
                title: t("Create or join"),
                body: [
                    t(
                        "Enter your name. The game leader taps “Create new game”. Everyone else joins with the code, the QR code or the link.",
                    ),
                    t(
                        "A play group code keeps the scores of several games together.",
                    ),
                ],
                target: "game-create",
                position: "top",
            },
            {
                title: t("Joining"),
                body: [
                    t(
                        "Players enter the code here, or simply open the invite link. If you close the app by accident, open it again: you return to the same game.",
                    ),
                ],
                target: "game-join",
                position: "top",
            },
            {
                title: t("Invite the others"),
                body: [
                    t(
                        "In the lobby you see a QR code and a button to share the invite link.",
                    ),
                ],
                target: "lobby-invite",
                position: "bottom",
            },
            {
                title: t("Teams"),
                body: [
                    t(
                        "Everyone picks a team with “Join”. The game leader can add teams and chooses which team hides first.",
                    ),
                ],
                target: "lobby-teams",
                position: "top",
            },
            {
                title: t("Settings (game leader)"),
                body: [
                    t(
                        "Choose the game size, the kinds of stops, the hiding zone radius, whether teammates see each other, whether chat is on, and how a randomized thermometer starts.",
                    ),
                    t(
                        "The game leader also picks the play area on the map. The server shows a warning if cards or rules are missing.",
                    ),
                ],
                target: "lobby-options",
                position: "top",
            },
            {
                title: t("Notifications"),
                body: [
                    t(
                        "Turn on notifications on every phone. Then you hear when a question, answer or curse comes in, even if the app is in the background.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Start"),
                body: [
                    t(
                        "When all teams are ready the game leader taps “Start game”. The hiding time begins.",
                    ),
                ],
                target: "lobby-start",
                position: "top",
            },
        ],
    },
    {
        id: "hiding",
        page: "map",
        title: t("Hiding and answering"),
        summary: t("Lock on a stop, answer questions, draw and keep cards."),
        roles: ["hider"],
        steps: [
            {
                title: t("The top bar"),
                body: [
                    t(
                        "The bar shows the round, your role, the hiding time and what is going on: open question, curses, time traps.",
                    ),
                ],
                target: "game-hud",
                position: "top",
            },
            {
                title: t("Lock on a stop"),
                body: [
                    t(
                        "Travel to your hiding spot, then tap “Lock at nearest stop”. That stop is your hiding spot. The seekers never see it. Locking only works inside a valid zone.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Start seeking early"),
                body: [
                    t(
                        "Hiders can end the hiding time early with “Start seeking now”. The seekers start at the normal time, even if you have not locked yet.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Answer"),
                body: [
                    t(
                        "When a question comes in, tap “Answer”. The app works out the answer from your spot. You can also answer by hand. Answer in time: an answer that is late pauses your hiding time and you get no cards for it.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Cards"),
                body: [
                    t(
                        "After an answer you draw cards and keep some of them. A question that is asked again gives you twice as many to draw and keep. A free question gives no cards. A vetoed question does not count.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Your hand"),
                body: [
                    t(
                        "Your hand is only visible to your own team and has a maximum size. Open it with “Hand”.",
                    ),
                ],
                target: "hud-hand",
                position: "top",
            },
        ],
    },
    {
        id: "cards",
        page: "map",
        title: t("Cards, curses and time traps"),
        summary: t("Play cards, casting costs, proof, move and randomize."),
        roles: ["hider"],
        hiderOnly: true,
        steps: [
            {
                title: t("Play a card"),
                body: [
                    t(
                        "Play a card from your hand with “Play”. The server checks that it is allowed. The seekers see which card you played.",
                    ),
                ],
                target: "hud-hand",
                position: "top",
            },
            {
                title: t("Time bonus"),
                body: [
                    t(
                        "Some cards give time bonus: minutes, or a percentage of the hiding time. Bonus cards count at the end of the round, from the hand. Percentages do not add up: only the highest one counts. How much is set per game size on /admin.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Veto and randomize"),
                body: [
                    t(
                        "A veto refuses the open question: it gets no answer. Randomize replaces the open question by a random one of the same kind. A thermometer then starts over.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Curses and casting costs"),
                body: [
                    t(
                        "A curse blocks the seekers or gives them a task. It appears for everyone as soon as it starts. Many curses have a casting cost: you have to discard cards, do a task, roll a die, or the seekers must meet a condition first. Without the cost the curse has no effect.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Proof and confirming"),
                body: [
                    t(
                        "When the seekers say they did what the curse asks, you confirm it or answer “Not yet”. Some curses need proof: the seekers send a photo or video and you see it before you confirm.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Time traps"),
                body: [
                    t(
                        "A time trap is put on a stop. When a seeker passes it, you get extra hiding time right away, and the longer it lies, the more it can be worth. If it goes off wrongly, you can revert it; the seekers can also say it was wrong.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Move"),
                body: [
                    t(
                        "A move gives you time to go to a new hiding spot. The hiding time stands still and the seekers cannot ask questions. Then lock yourself again at your new stop.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Endgame"),
                body: [
                    t(
                        "The endgame starts by itself when a seeker comes inside the hiding zone around your stop. It stops when they leave the zone. A move is no longer possible in the endgame. The seekers are not told that it runs.",
                    ),
                ],
                position: "center",
            },
        ],
    },
    {
        id: "seeking",
        page: "map",
        title: t("Seeking"),
        summary: t("Ask questions, curses, photos and finding the hiders."),
        roles: ["seeker"],
        steps: [
            {
                title: t("Wait for the hiding time"),
                body: [
                    t(
                        "You cannot ask yet. The timer at the top shows the time left. It also shows if something blocks questions, such as a curse.",
                    ),
                ],
                target: "game-hud",
                position: "top",
            },
            {
                title: t("Ask a question"),
                body: [
                    t(
                        "Add a question on the map or in the list. It is shared live and the hiders get a notification. Only one question can be open at a time. New questions start from where you are now.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Photo question"),
                body: [
                    t(
                        "A photo question appears under “Photo question”. The hiders answer with a photo or video, which you see under “Photos”. Photos are cleared every round.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Waiting for an answer"),
                body: [
                    t(
                        "The hiders have a limited time to answer. If they are late, their hiding time is paused.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Curses"),
                body: [
                    t(
                        "A curse shows up in the top bar when it starts, with what you have to do. Tap “We did it” when you are done. Some curses ask for a photo or video as proof. Until the hiders confirm, the curse stays active.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Found them"),
                body: [
                    t(
                        "At the hiding spot, tap “Found them!”. The hiders confirm. Your time counts from the end of the hiding time.",
                    ),
                ],
                position: "center",
            },
        ],
    },
    {
        id: "rounds",
        page: "map",
        title: t("Rounds, scores and chat"),
        summary: t("Results, next round, play groups, log and chat."),
        roles: [],
        steps: [
            {
                title: t("Result of a round"),
                body: [
                    t(
                        "After “Yes, found” you see how long the seekers needed, minus time the hiders were paused, plus bonus.",
                    ),
                ],
                target: "game-hud",
                position: "top",
            },
            {
                title: t("Next round"),
                body: [
                    t(
                        "The game leader taps “Next round”. Another team hides. You can show the hiding spot on the map afterwards.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Scores over several games"),
                body: [
                    t(
                        "“Scores” shows the rounds of this game. With a play group code several games are added up, so a team keeps its score across games.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Log and chat"),
                body: [
                    t(
                        "“Log” shows what happened this round. “Chat” is for messages to your team or to everyone, if the game leader turned it on.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("On the map"),
                body: [
                    t(
                        "Teammates show on the map when location sharing is on. The hiders always see the last known place of the seekers, with its age.",
                    ),
                ],
                position: "center",
            },
        ],
    },
    {
        id: "testmode",
        page: "map",
        title: t("Test mode"),
        summary: t("Try everything without walking: a simulated location."),
        roles: ["host", "admin"],
        steps: [
            {
                title: t("What is it"),
                body: [
                    t(
                        "Test mode lets you try the game without walking around. You choose a simulated location, so questions, locking on a stop and the endgame use that place.",
                    ),
                    t(
                        "It is for testing only, and only works on the phone where you switched it on.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Switch it on"),
                body: [
                    t(
                        "Add ?mode=test to the address of the app. Switch it off again with ?mode=normal or the button in the test panel.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("The test panel"),
                body: [
                    t(
                        "In test mode a panel with a dashed border shows up on the map. Place the simulated location in the middle of the map, then drag it to “walk”. Seekers can also try a simulated hider.",
                    ),
                ],
                target: "test-panel",
                position: "bottom",
            },
        ],
    },
    {
        id: "admin",
        page: "admin",
        title: t("Administration: /admin"),
        summary: t("Cards, rules, games, backups and the map server."),
        roles: ["admin"],
        ready: '[data-tutorial-id="admin-status"]',
        steps: [
            {
                title: t("The administrator"),
                body: [
                    t(
                        "On this page you enter the cards and rules of your own game. They stay on your server and are not part of the app. The data survives updates.",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Status"),
                body: [
                    t(
                        "Green means games can start. Red lists what is missing or wrong in the cards or rules.",
                    ),
                ],
                target: "admin-status",
                position: "bottom",
            },
            {
                title: t("Map server"),
                body: [
                    t(
                        "This shows whether your own Overpass server is reachable and when its data was updated. The app uses it for places and stops.",
                    ),
                ],
                target: "admin-overpass",
                position: "bottom",
            },
            {
                title: t("Cards"),
                body: [
                    t(
                        "Tap “Cards” to enter the deck: the title and text of each card, its effect (bonus, veto, randomize, copy, move, time trap), how many copies, and for curses the casting cost and proof.",
                    ),
                ],
                target: "admin-tab-cards",
                position: "bottom",
                click: true,
            },
            {
                title: t("Rules"),
                body: [
                    t(
                        "“Rules” holds the numbers: game sizes, hiding time, answer times, how many cards are drawn and kept, the hand limit, late answers, move, randomize and the question menu.",
                    ),
                ],
                target: "admin-tab-rules",
                position: "bottom",
                click: true,
            },
            {
                title: t("Games"),
                body: [
                    t(
                        "“Games” lists all games and play groups. You can look at them and remove old ones.",
                    ),
                ],
                target: "admin-tab-games",
                position: "bottom",
                click: true,
            },
            {
                title: t("Backups"),
                body: [
                    t(
                        "“Backups” keeps copies of your cards and rules. Pick one to restore it if you saved something wrong.",
                    ),
                ],
                target: "admin-tab-backups",
                position: "bottom",
                click: true,
            },
            {
                title: t("Errors"),
                body: [
                    t(
                        "“Errors” shows problems that players had in their app, so you can fix them.",
                    ),
                ],
                target: "admin-tab-errors",
                position: "bottom",
            },
        ],
    },
    {
        id: "planner",
        page: "planner",
        title: t("Zone planner: /planner"),
        summary: t("Check the zone, timetable and travel before you play."),
        roles: ["admin"],
        ready: '[data-tutorial-id="planner-feed"]',
        steps: [
            {
                title: t("What it is for"),
                body: [
                    t(
                        "The planner helps you prepare a game: is your zone good, do stops have enough service, and can you reach everything in time?",
                    ),
                ],
                position: "center",
            },
            {
                title: t("Timetable"),
                body: [
                    t(
                        "Load the timetable (GTFS) of your area here. The server imports it and shows its progress.",
                    ),
                ],
                target: "planner-feed",
                position: "bottom",
            },
            {
                title: t("The map"),
                body: [
                    t(
                        "The stops show on the map. Draw a polygon or rectangle to set the zone.",
                    ),
                ],
                target: "planner-map",
                position: "top",
            },
            {
                title: t("The zone"),
                body: [
                    t(
                        "Use the places you chose on the game map as the zone, or paste GeoJSON. The planner then checks how many stops in the zone meet your minimum number of departures per hour.",
                    ),
                ],
                target: "planner-zone",
                position: "top",
            },
            {
                title: t("Transport types"),
                body: [
                    t(
                        "Choose which kinds count: train, bus, metro, tram, ferry. The check and the journey planner use only these.",
                    ),
                ],
                target: "planner-transport",
                position: "top",
            },
            {
                title: t("Journey planner and suggestions"),
                body: [
                    t(
                        "Pick a start and a time to see which stops you can reach within your time by public transport and on foot. The planner also suggests hiding spots that are hard to reach.",
                    ),
                ],
                target: "planner-journey",
                position: "top",
            },
        ],
    },
];
