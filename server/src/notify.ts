// Meldingen op de telefoon (Web Push). Welke gebeurtenis wie een melding
// geeft, staat in gameEvents/timerEvents; Push verstuurt ze.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import webpush from "web-push";

import { cardIdOf, curseActive, curseHasSteps } from "./round.ts";
import type { Game } from "./game.ts";
import type { Store } from "./store.ts";

export type Audience = "hiders" | "seekers" | "all";
export type Note = {
    to: Audience;
    title: string;
    body?: string;
    /** Meldingen met dezelfde tag vervangen elkaar op de telefoon. */
    tag: string;
};

const CATEGORY: Record<string, string> = {
    radius: "Radius",
    thermometer: "Thermometer",
    tentacles: "Tentacles",
    matching: "Matching",
    measuring: "Measuring",
};

const cardTitle = (game: Game, instance: string) =>
    game.content?.cards.find((c) => c.id === cardIdOf(instance))?.title ??
    "a card";
const teamName = (game: Game, teamId: string) =>
    game.teams.find((t) => t.id === teamId)?.name ?? "A team";
const playerName = (game: Game, playerId: string | null) =>
    game.players.find((p) => p.id === playerId)?.name ?? "Someone";

/** Meldingen voor wat er door een actie veranderde. */
export const gameEvents = (prev: Game, next: Game): Note[] => {
    const notes: Note[] = [];
    const round = next.round;
    if (prev.status === "lobby" && next.status === "playing" && round) {
        notes.push({
            to: "all",
            title: "The game has started",
            body: `${teamName(next, round.hiderTeamId)} hides first.`,
            tag: "round",
        });
        return notes;
    }
    if (!round) return notes;
    const before = prev.round;
    if (!before || before.number !== round.number) {
        notes.push({
            to: "all",
            title: `Round ${round.number}`,
            body: `${teamName(next, round.hiderTeamId)} hides now.`,
            tag: "round",
        });
        return notes;
    }
    // Nieuwe regels in het logboek van deze ronde
    for (const entry of round.log.slice(before.log.length)) {
        const asked = round.asked.find((q) => q.key === entry.questionKey);
        const category = asked
            ? (CATEGORY[asked.category] ?? asked.category)
            : "";
        switch (entry.kind) {
            case "ask":
                notes.push({
                    to: "hiders",
                    title: `New ${category} question`,
                    body: "Open the app to answer it.",
                    tag: "question",
                });
                break;
            case "answer":
                notes.push({
                    to: "seekers",
                    title: `${category} question answered`,
                    body: entry.late ? "The answer was late." : undefined,
                    tag: "question",
                });
                break;
            case "veto":
                notes.push({
                    to: "seekers",
                    title: `The hiders vetoed your ${category} question`,
                    tag: "question",
                });
                break;
            case "play": {
                // Alleen een curse die direct ingaat; wat voor kaart het verder
                // was (veto, move, weggooien, ...) blijft geheim voor de zoekers.
                const played = round.curses.find(
                    (c) => c.card === entry.played,
                );
                // Opdracht of dobbelsteen: pas na het bewijs.
                if (!played || curseHasSteps(played)) break;
                notes.push({
                    to: "seekers",
                    title: `Curse: ${cardTitle(next, played.card)}`,
                    tag: "curse",
                });
                break;
            }
            case "randomize":
                notes.push({
                    to: "seekers",
                    title: `The hiders randomized your ${category} question`,
                    tag: "question",
                });
                break;
            case "move":
                notes.push({
                    to: "seekers",
                    title: "The hiders are moving",
                    body: "Stand still until the move timer ends.",
                    tag: "card",
                });
                break;
            case "curse-paid":
            case "curse-no-effect":
                if (entry.played) {
                    notes.push({
                        to: "seekers",
                        title: `Curse: ${cardTitle(next, entry.played)}`,
                        tag: "curse",
                    });
                }
                break;
            case "hiding-ended":
                notes.push({
                    to: "seekers",
                    title: "Seeking starts now",
                    body: "The hiders ended the hiding time.",
                    tag: "hiding",
                });
                break;
            case "found-claim":
                notes.push({
                    to: "hiders",
                    title: "The seekers say they found you",
                    body: `${playerName(next, entry.by)} is waiting for you to confirm.`,
                    tag: "found",
                });
                break;
            case "round-end":
                notes.push({
                    to: "all",
                    title: "Round over: the hiders were found",
                    tag: "round",
                });
                break;
            case "curse-done-claim":
                notes.push({
                    to: "hiders",
                    title: "The seekers say they did the curse",
                    body: "Confirm it in the app.",
                    tag: "curse",
                });
                break;
        }
    }
    return notes;
};

/** Melding bij klokken die aflopen, met een vaste sleutel tegen dubbele meldingen. */
export const timerEvents = (
    game: Game,
    now: number,
): (Note & { key: string })[] => {
    const round = game.round;
    if (game.status !== "playing" || !round || round.endedAt !== null) {
        return [];
    }
    const id = `${game.code}:${round.number}`;
    const events: (Note & { key: string })[] = [];
    // Alleen wat net gebeurd is (bijv. niet na een herstart van gisteren).
    const recent = (at: number) => now >= at && now - at < 2 * 60_000;

    if (recent(round.hidingEndsAt)) {
        events.push({
            key: `${id}:hiding`,
            to: "seekers",
            title: "Seeking starts now",
            tag: "hiding",
        });
    }
    const pending = round.asked.find((q) => q.key === round.pendingKey);
    if (pending) {
        if (recent(pending.deadline - 60_000) && now < pending.deadline) {
            events.push({
                key: `${id}:q${pending.key}:1min`,
                to: "hiders",
                title: "1 minute left to answer",
                tag: "question",
            });
        }
        if (recent(pending.deadline)) {
            events.push({
                key: `${id}:q${pending.key}:late`,
                to: "hiders",
                title: "Answer time is up",
                body: "Your answer will count as late.",
                tag: "question",
            });
        }
    }
    for (const curse of round.curses) {
        if (
            curse.endsAt !== null &&
            recent(curse.endsAt) &&
            !curseActive(curse, now) &&
            curse.completedAt === null
        ) {
            events.push({
                key: `${id}:curse:${curse.id}`,
                to: "seekers",
                title: `Curse over: ${cardTitle(game, curse.card)}`,
                tag: "curse",
            });
        }
    }
    return events;
};

/** Wie een melding krijgt. */
export const recipients = (game: Game, to: Audience, except?: string) => {
    const hiderTeam = game.round?.hiderTeamId;
    return game.players
        .filter((p) => p.id !== except)
        .filter((p) =>
            to === "all"
                ? true
                : to === "hiders"
                  ? p.teamId === hiderTeam
                  : p.teamId !== hiderTeam,
        )
        .map((p) => p.id);
};

/** Meldingen worden in het Engels opgebouwd; dit maakt er Nederlands van. */
const DUTCH: [RegExp, string][] = [
    [/^The game has started$/, "Het spel is begonnen"],
    [/^(.+) hides first\.$/, "$1 verstopt zich als eerste."],
    [/^Round (\d+)$/, "Ronde $1"],
    [/^(.+) hides now\.$/, "$1 verstopt zich nu."],
    [/^New (.+) question$/, "Nieuwe $1-vraag"],
    [/^Open the app to answer it\.$/, "Open de app om te antwoorden."],
    [/^(.+) question answered$/, "$1-vraag beantwoord"],
    [/^The answer was late\.$/, "Het antwoord was te laat."],
    [
        /^The hiders vetoed your (.+) question$/,
        "De verstoppers weigerden jullie $1-vraag",
    ],
    [/^Curse: (.+)$/, "Curse: $1"],
    [
        /^The hiders randomized your (.+) question$/,
        "De verstoppers hebben jullie $1-vraag vervangen",
    ],
    [/^The hiders are moving$/, "De verstoppers verhuizen"],
    [
        /^Stand still until the move timer ends\.$/,
        "Blijf staan tot de verhuistimer afloopt.",
    ],
    [/^Seeking starts now$/, "Het zoeken begint nu"],
    [
        /^The hiders ended the hiding time\.$/,
        "De verstoppers beëindigden de verstoptijd.",
    ],
    [
        /^The seekers say they found you$/,
        "De zoekers zeggen dat ze je gevonden hebben",
    ],
    [/^(.+) is waiting for you to confirm\.$/, "$1 wacht op je bevestiging."],
    [
        /^Round over: the hiders were found$/,
        "Ronde voorbij: de verstoppers zijn gevonden",
    ],
    [
        /^The seekers say they did the curse$/,
        "De zoekers zeggen dat ze de curse gedaan hebben",
    ],
    [/^Confirm it in the app\.$/, "Bevestig het in de app."],
    [/^1 minute left to answer$/, "Nog 1 minuut om te antwoorden"],
    [/^Answer time is up$/, "De antwoordtijd is voorbij"],
    [/^Your answer will count as late\.$/, "Je antwoord telt als te laat."],
    [/^Curse over: (.+)$/, "Curse voorbij: $1"],
];
export const localize = (text: string | undefined, lang: "en" | "nl") => {
    if (!text || lang === "en") return text;
    for (const [pattern, dutch] of DUTCH) {
        if (pattern.test(text)) return text.replace(pattern, dutch);
    }
    return text;
};

export type PushSubscriptionJson = {
    endpoint: string;
    keys: { p256dh: string; auth: string };
};

export const createPush = async (
    dataDir: string,
    store: Store,
    subject: string,
    /** Extra opties per verzoek (tests: eigen https-agent). */
    requestOptions: webpush.RequestOptions = {},
) => {
    // Sleutels één keer maken en bewaren: anders werken bestaande
    // aanmeldingen na een herstart niet meer.
    const file = join(dataDir, "vapid.json");
    let keys: { publicKey: string; privateKey: string };
    try {
        keys = JSON.parse(await readFile(file, "utf8"));
    } catch {
        keys = webpush.generateVAPIDKeys();
        await writeFile(file, JSON.stringify(keys), { mode: 0o600 });
    }
    webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);

    const send = async (game: Game, note: Note, except?: string) => {
        const payloadFor = (lang: "en" | "nl") =>
            JSON.stringify({
                title: localize(note.title, lang),
                body: localize(note.body, lang),
                tag: `${game.code}:${note.tag}`,
            });
        const ids = recipients(game, note.to, except);
        await Promise.all(
            store
                .pushSubscriptions(game.code, ids)
                .map(async ({ lang, ...subscription }) => {
                    try {
                        await webpush.sendNotification(
                            subscription,
                            payloadFor(lang),
                            {
                                TTL: 300,
                                urgency: "high",
                                ...requestOptions,
                            },
                        );
                    } catch (error: any) {
                        // Aanmelding bestaat niet meer: opruimen.
                        if ([404, 410].includes(error?.statusCode)) {
                            store.deletePushSubscription(subscription.endpoint);
                        } else {
                            console.warn(
                                "Melding niet verstuurd:",
                                error?.statusCode ?? error?.message,
                            );
                        }
                    }
                }),
        );
    };

    return { publicKey: keys.publicKey, send };
};
