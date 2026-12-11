// Spelbalk tijdens een ronde: klokken, de open vraag, en de knoppen die bij
// jouw rol horen (antwoorden, kaarten kiezen, hand, "gevonden").
import { useStore } from "@nanostores/react";
import * as turf from "@turf/turf";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { questions } from "@/lib/context";
import {
    computeAnswer,
    formatDuration,
    type GameCard,
    type GameRound,
    type GameState,
    gameState,
    isHost,
    sendAction,
    serverNow,
} from "@/lib/game";
import { cn } from "@/lib/utils";
import { findTentacleLocations } from "@/maps/api";

const CATEGORY_LABEL: Record<string, string> = {
    radius: "Radius",
    thermometer: "Thermometer",
    tentacles: "Tentacles",
    matching: "Matching",
    measuring: "Measuring",
};

/** Antwoordknoppen voor de ja/nee-vragen. */
const BOOLEAN_ANSWERS: Record<string, [string, string]> = {
    radius: ["Yes, within", "No, outside"],
    thermometer: ["Warmer", "Colder"],
    matching: ["Same", "Different"],
    measuring: ["Closer", "Further"],
};

const teamName = (game: GameState, teamId: string | null | undefined) =>
    game.teams.find((t) => t.id === teamId)?.name ?? "?";
const playerName = (game: GameState, playerId: string | null | undefined) =>
    game.players.find((p) => p.id === playerId)?.name ?? "?";

export const GameHud = () => {
    const game = useStore(gameState);
    const now = useStore(serverNow);
    const host = useStore(isHost);
    const [dialog, setDialog] = useState<
        null | "answer" | "offer" | "hand" | "log"
    >(null);

    const round = game?.status === "playing" ? game.round : null;
    // Getrokken kaarten: direct het keuzescherm openen bij de verstoppers.
    const offerKey = round?.offer?.questionKey;
    useEffect(() => {
        if (offerKey !== undefined && game?.role === "hider") {
            setDialog("offer");
        }
    }, [offerKey, game?.role]);

    if (!game || !round) return null;
    const hider = game.role === "hider";
    const ended = round.endedAt !== null;
    const hiding = !ended && now < round.hidingEndsAt;
    const pending = round.asked.find((q) => q.key === round.pendingKey);

    return (
        <div className="flex flex-col gap-1 rounded-md bg-background/95 p-2 text-sm shadow-md max-w-[min(22rem,calc(100vw-1rem))]">
            <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">
                    Round {round.number} ·{" "}
                    {hider
                        ? "You hide"
                        : `${teamName(game, round.hiderTeamId)} hides`}
                </span>
                <span className="font-mono tabular-nums">
                    {ended
                        ? "Found"
                        : hiding
                          ? `Hiding ${formatDuration(round.hidingEndsAt - now)}`
                          : `Seeking ${formatDuration(now - round.hidingEndsAt)}`}
                </span>
            </div>

            {pending && !ended && (
                <div
                    className={cn(
                        "flex items-center justify-between gap-2 rounded px-2 py-1",
                        now > pending.deadline
                            ? "bg-red-500/20"
                            : "bg-yellow-500/20",
                    )}
                >
                    <span>
                        {CATEGORY_LABEL[pending.category] ?? pending.category}{" "}
                        question
                    </span>
                    <span className="font-mono tabular-nums">
                        {now > pending.deadline
                            ? `late ${formatDuration(now - pending.deadline)}`
                            : formatDuration(pending.deadline - now)}
                    </span>
                </div>
            )}

            {round.foundClaim && !ended && (
                <div className="rounded bg-blue-500/20 px-2 py-1">
                    {playerName(game, round.foundClaim.by)} says the hiders are
                    found.
                </div>
            )}

            {ended && (
                <div className="rounded bg-green-500/20 px-2 py-1">
                    Found after{" "}
                    {formatDuration((round.endedAt ?? 0) - round.hidingEndsAt)}{" "}
                    of seeking.
                </div>
            )}

            <div className="flex flex-wrap gap-1">
                {hider && pending && !ended && (
                    <Button size="sm" onClick={() => setDialog("answer")}>
                        Answer
                    </Button>
                )}
                {hider && round.offer && (
                    <Button size="sm" onClick={() => setDialog("offer")}>
                        Choose cards
                    </Button>
                )}
                {hider && (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDialog("hand")}
                    >
                        Hand {round.handCount}/{round.handLimit ?? "?"}
                    </Button>
                )}
                {hider && round.foundClaim && !ended && (
                    <>
                        <Button
                            size="sm"
                            onClick={() => {
                                if (confirm("Confirm that you were found?")) {
                                    sendAction({ type: "confirm-found" });
                                }
                            }}
                        >
                            Yes, found
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => sendAction({ type: "reject-found" })}
                        >
                            Not found
                        </Button>
                    </>
                )}
                {!hider && !ended && !hiding && !round.foundClaim && (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            if (confirm("Did you find the hiders?")) {
                                sendAction({ type: "claim-found" });
                            }
                        }}
                    >
                        Found them!
                    </Button>
                )}
                {!hider && (
                    <span className="self-center text-xs text-muted-foreground">
                        Hiders hold {round.handCount} card
                        {round.handCount === 1 ? "" : "s"}
                    </span>
                )}
                {ended && host && (
                    <Button
                        size="sm"
                        onClick={() => sendAction({ type: "next-round" })}
                    >
                        Next round
                    </Button>
                )}
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDialog("log")}
                >
                    Log
                </Button>
            </div>

            <Dialog
                open={dialog !== null}
                onOpenChange={(open) => !open && setDialog(null)}
            >
                {dialog !== null && (
                    <DialogContent className="max-h-[90vh] overflow-y-auto">
                        {dialog === "answer" && pending && (
                            <AnswerDialog
                                questionKey={pending.key}
                                category={pending.category}
                                // Na het antwoord opent het kaartenscherm al.
                                close={() =>
                                    setDialog((d) =>
                                        d === "answer" ? null : d,
                                    )
                                }
                            />
                        )}
                        {dialog === "offer" && round.offer?.cards && (
                            <OfferDialog
                                round={round}
                                close={() => setDialog(null)}
                            />
                        )}
                        {dialog === "hand" && <HandDialog round={round} />}
                        {dialog === "log" && <LogDialog game={game} />}
                    </DialogContent>
                )}
            </Dialog>
        </div>
    );
};

const AnswerDialog = ({
    questionKey,
    category,
    close,
}: {
    questionKey: number;
    category: string;
    close: () => void;
}) => {
    // De app rekent het antwoord uit; de verstopper verstuurt het zelf.
    const [computed, setComputed] = useState<
        "loading" | "failed" | null | { answer: unknown; fromGps: boolean }
    >("loading");
    const [manual, setManual] = useState(false);
    useEffect(() => {
        let cancelled = false;
        computeAnswer(questionKey)
            .then((result) => !cancelled && setComputed(result))
            .catch((error) => {
                console.warn("Could not work out the answer", error);
                if (!cancelled) setComputed("failed");
            });
        return () => {
            cancelled = true;
        };
    }, [questionKey]);

    const answer = async (value: unknown) => {
        if (
            await sendAction({
                type: "answer-question",
                key: questionKey,
                answer: value,
            })
        ) {
            close();
        }
    };
    const labels = BOOLEAN_ANSWERS[category];
    const describe = (value: unknown) =>
        labels
            ? labels[value ? 0 : 1]
            : value === false
              ? "Not within range"
              : ((value as any)?.properties?.name ?? "A place");

    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    Answer the {CATEGORY_LABEL[category] ?? category} question
                </DialogTitle>
                <DialogDescription>
                    The app works out the answer from your location. You send it
                    yourself, within the answer time.
                </DialogDescription>
            </DialogHeader>
            {computed === "loading" && <p>Working out the answer…</p>}
            {typeof computed === "object" && computed && !manual && (
                <div className="flex flex-col gap-2">
                    <p>
                        Your answer:{" "}
                        <strong>{describe(computed.answer)}</strong>
                    </p>
                    {!computed.fromGps && (
                        <p className="text-xs text-muted-foreground">
                            Based on the location set in hider mode (no GPS
                            yet).
                        </p>
                    )}
                    <Button onClick={() => answer(computed.answer)}>
                        Send answer
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setManual(true)}
                    >
                        Answer manually instead
                    </Button>
                </div>
            )}
            {(computed === null || computed === "failed") && (
                <p className="text-sm">
                    {computed === null
                        ? "Your location is unknown, so choose the answer yourself."
                        : "The answer could not be worked out, so choose it yourself."}
                </p>
            )}
            {(computed === null || computed === "failed" || manual) &&
                (labels ? (
                    <div className="flex gap-2">
                        <Button
                            className="flex-1"
                            variant="outline"
                            onClick={() => answer(true)}
                        >
                            {labels[0]}
                        </Button>
                        <Button
                            className="flex-1"
                            variant="outline"
                            onClick={() => answer(false)}
                        >
                            {labels[1]}
                        </Button>
                    </div>
                ) : category === "tentacles" ? (
                    <TentacleAnswer questionKey={questionKey} answer={answer} />
                ) : (
                    <p>This kind of question cannot be answered in the app.</p>
                ))}
        </>
    );
};

/** Tentacles: kies de plek die het dichtst bij je is (of geen). */
const TentacleAnswer = ({
    questionKey,
    answer,
}: {
    questionKey: number;
    answer: (value: unknown) => void;
}) => {
    const $questions = useStore(questions);
    const question = $questions.find((q) => q.key === questionKey);
    const [places, setPlaces] = useState<any[] | null>(null);

    useEffect(() => {
        if (question?.id !== "tentacles") return;
        const data: any = question.data;
        let cancelled = false;
        const load = async () => {
            const all =
                data.locationType === "custom"
                    ? turf.featureCollection(data.places ?? [])
                    : await findTentacleLocations(data);
            const center = turf.point([data.lng, data.lat]);
            const within = all.features.filter(
                (f: any) =>
                    turf.distance(center, f, { units: data.unit }) <=
                    data.radius,
            );
            if (!cancelled) setPlaces(within);
        };
        load().catch(() => !cancelled && setPlaces([]));
        return () => {
            cancelled = true;
        };
    }, [question]);

    if (!places) return <p>Loading places…</p>;
    return (
        <div className="flex flex-col gap-2">
            {places.map((place: any, i: number) => (
                <Button key={i} variant="outline" onClick={() => answer(place)}>
                    {place.properties?.name ?? `Place ${i + 1}`}
                </Button>
            ))}
            <Button onClick={() => answer(false)}>
                I&apos;m not within range
            </Button>
        </div>
    );
};

const CardView = ({
    card,
    selected,
    onClick,
    children,
}: {
    card: GameCard;
    selected?: boolean;
    onClick?: () => void;
    children?: React.ReactNode;
}) => (
    <div
        className={cn(
            "rounded-md border p-2",
            onClick && "cursor-pointer",
            selected && "border-green-500 bg-green-500/10",
        )}
        onClick={onClick}
    >
        <div className="flex items-center justify-between gap-2">
            <span className="font-semibold">{card.title}</span>
            <span className="text-xs text-muted-foreground">{card.type}</span>
        </div>
        {card.text && (
            <p className="whitespace-pre-line text-sm">{card.text}</p>
        )}
        {children}
    </div>
);

const OfferDialog = ({
    round,
    close,
}: {
    round: GameRound;
    close: () => void;
}) => {
    const offer = round.offer!;
    const [chosen, setChosen] = useState<string[]>([]);
    const toggle = (instance: string) =>
        setChosen((current) =>
            current.includes(instance)
                ? current.filter((c) => c !== instance)
                : offer.keep === 1
                  ? [instance]
                  : [...current, instance].slice(-offer.keep),
        );
    const room = (round.handLimit ?? Infinity) - round.handCount;
    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    You drew {offer.count} card{offer.count === 1 ? "" : "s"}
                </DialogTitle>
                <DialogDescription>
                    Keep {offer.keep}; the rest is discarded.
                    {room < offer.keep &&
                        ` Your hand is full: discard ${offer.keep - room} card${offer.keep - room === 1 ? "" : "s"} from your hand first.`}
                </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2">
                {offer.cards!.map((card) => (
                    <CardView
                        key={card.instance}
                        card={card}
                        selected={chosen.includes(card.instance)}
                        onClick={() => toggle(card.instance)}
                    />
                ))}
            </div>
            {room < offer.keep && <HandList round={round} />}
            <Button
                disabled={chosen.length !== offer.keep}
                onClick={async () => {
                    if (
                        await sendAction({ type: "keep-cards", cards: chosen })
                    ) {
                        close();
                    }
                }}
            >
                Keep {chosen.length}/{offer.keep}
            </Button>
        </>
    );
};

const HandList = ({ round }: { round: GameRound }) => (
    <div className="flex flex-col gap-2">
        {round.hand?.length ? (
            round.hand.map((card) => (
                <CardView key={card.instance} card={card}>
                    <div className="flex justify-end pt-1">
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                if (confirm(`Discard "${card.title}"?`)) {
                                    sendAction({
                                        type: "discard-card",
                                        card: card.instance,
                                    });
                                }
                            }}
                        >
                            Discard
                        </Button>
                    </div>
                </CardView>
            ))
        ) : (
            <p className="text-sm text-muted-foreground">
                No cards in your hand.
            </p>
        )}
    </div>
);

const HandDialog = ({ round }: { round: GameRound }) => (
    <>
        <DialogHeader>
            <DialogTitle>
                Your hand ({round.handCount}/{round.handLimit ?? "?"})
            </DialogTitle>
            <DialogDescription>
                Only your team sees these cards. {round.deckCount} cards left in
                the deck.
            </DialogDescription>
        </DialogHeader>
        <HandList round={round} />
    </>
);

const LOG_TEXT: Record<string, string> = {
    "round-start": "Round started",
    ask: "asked a question",
    answer: "answered",
    draw: "drew",
    keep: "kept",
    discard: "discarded",
    "found-claim": "says the hiders are found",
    "found-reject": "says they were not found",
    "round-end": "confirmed: found",
};

const LogDialog = ({ game }: { game: GameState }) => {
    const round = game.round!;
    const time = (at: number) =>
        new Date(at).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
        });
    return (
        <>
            <DialogHeader>
                <DialogTitle>Round {round.number} log</DialogTitle>
            </DialogHeader>
            <ul className="flex flex-col gap-1 text-sm">
                {[...round.log].reverse().map((entry, i) => {
                    const asked = round.asked.find(
                        (q) => q.key === entry.questionKey,
                    );
                    return (
                        <li key={i} className="flex gap-2">
                            <span className="font-mono text-muted-foreground">
                                {time(entry.at)}
                            </span>
                            <span>
                                {entry.by
                                    ? `${playerName(game, entry.by)} `
                                    : ""}
                                {LOG_TEXT[entry.kind] ?? entry.kind}
                                {asked &&
                                    ` (${CATEGORY_LABEL[asked.category] ?? asked.category})`}
                                {entry.late && " — late"}
                                {entry.cards
                                    ? `: ${entry.cards.map((c) => c.title).join(", ")}`
                                    : entry.count !== null
                                      ? ` ${entry.count} card${entry.count === 1 ? "" : "s"}`
                                      : ""}
                            </span>
                        </li>
                    );
                })}
            </ul>
        </>
    );
};
