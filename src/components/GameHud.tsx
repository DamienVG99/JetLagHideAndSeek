// Spelbalk tijdens een ronde: klokken, de open vraag, en de knoppen die bij
// jouw rol horen (antwoorden, kaarten kiezen, hand, "gevonden").
import { useStore } from "@nanostores/react";
import * as turf from "@turf/turf";
import { useEffect, useState } from "react";
import { toast } from "react-toastify";

import {
    ClaimProofButton,
    CurseCostInfo,
    PendingCurses,
    ProofMedia,
    useCastingCost,
} from "@/components/CurseCost";
import { ExcludeQuestions } from "@/components/ExcludeQuestions";
import { GameGuideButton } from "@/components/GameGuide";
import {
    PhotoQuestionPicker,
    photoQuestionsEnabled,
} from "@/components/PhotoQuestions";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    WeatherAnswer,
    weatherLabel,
    WeatherPreviewBar,
    WeatherQuestionPicker,
    weatherQuestionsEnabled,
} from "@/components/WeatherQuestions";
import { cardCount, t } from "@/i18n";
import { questions } from "@/lib/context";
import {
    computeAnswer,
    curseActive,
    fetchPhoto,
    formatDuration,
    type GameCard,
    gameConnection,
    type GameCurse,
    type GameRound,
    type GameState,
    gameState,
    hiderLock,
    isHost,
    lastKnownPosition,
    lockAtNearestStop,
    type LogEntry,
    pausedTime,
    replayRound,
    sendAction,
    serverNow,
    stopForTimeTrap,
    unreadMessages,
    uploadPhoto,
} from "@/lib/game";
import { MAX_VIDEO_BYTES, shrinkPhoto } from "@/lib/photo";
import { questionLabel } from "@/lib/question-label";
import { canRandomize, randomizeQuestion, serverPicks } from "@/lib/randomize";
import { cn } from "@/lib/utils";
import { findTentacleLocations } from "@/maps/api";

const CATEGORY_LABEL: Record<string, string> = {
    radius: "Radius",
    thermometer: "Thermometer",
    tentacles: "Tentacles",
    matching: "Matching",
    measuring: "Measuring",
    photo: "Photo",
    weather: "Weather",
};

/** Antwoordknoppen voor de ja/nee-vragen. */
const BOOLEAN_ANSWERS: Record<string, [string, string]> = {
    radius: [t("Yes, within"), t("No, outside")],
    thermometer: [t("Warmer"), t("Colder")],
    matching: [t("Same"), t("Different")],
    measuring: [t("Closer"), t("Further")],
};
/** Zeeniveau: "dichterbij" betekent hier lager. */
const SEA_LEVEL_ANSWERS: [string, string] = [t("Lower"), t("Higher")];

const teamName = (game: GameState, teamId: string | null | undefined) =>
    game.teams.find((team) => team.id === teamId)?.name ?? "?";
const playerName = (game: GameState, playerId: string | null | undefined) =>
    game.players.find((p) => p.id === playerId)?.name ?? "?";

export const GameHud = () => {
    const game = useStore(gameState);
    const now = useStore(serverNow);
    const $questions = useStore(questions);
    const host = useStore(isHost);
    const connection = useStore(gameConnection);
    const unread = useStore(unreadMessages);
    const [dialog, setDialog] = useState<
        | null
        | "answer"
        | "offer"
        | "hand"
        | "log"
        | "scores"
        | "chat"
        | "ask-photo"
        | "ask-weather"
        | "photos"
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
    const pendingDetail = pending
        ? (pending.text ??
          (pending.category === "weather"
              ? weatherLabel(pending.metric)
              : undefined) ??
          questionLabel(
              pending.category,
              $questions.find((q) => q.key === pending.key)?.data as any,
          ))
        : "";
    // Foto's horen bij één ronde: een nieuwe ronde begint zonder foto's.
    const hasPhotos = round.asked.some((q) => q.photo);

    return (
        <div
            className="flex flex-col gap-1 rounded-md bg-background/95 p-2 text-sm shadow-md max-w-[min(22rem,calc(100vw-1rem))]"
            data-tutorial-id="game-hud"
        >
            <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">
                    {t("Round")} {round.number}
                    {game.size ? ` (${game.size})` : ""} ·{" "}
                    {hider
                        ? t("You hide")
                        : t("{team} hides", {
                              team: teamName(game, round.hiderTeamId),
                          })}
                </span>
                <span className="font-mono tabular-nums">
                    {ended
                        ? t("Found")
                        : hiding
                          ? t("Hiding {time}", {
                                time: formatDuration(round.hidingEndsAt - now),
                            })
                          : t("Seeking {time}", {
                                time: formatDuration(
                                    now -
                                        round.hidingEndsAt -
                                        pausedTime(round, game.rules, now),
                                ),
                            })}
                </span>
            </div>

            {connection !== "connected" && (
                <div className="rounded bg-red-500/20 px-2 py-1 text-xs">
                    {t(
                        "Offline: reconnecting… Nothing you do is sent until the connection is back.",
                    )}
                </div>
            )}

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
                        {t("{category} question", {
                            category:
                                CATEGORY_LABEL[pending.category] ??
                                pending.category,
                        })}
                        {pendingDetail ? `: ${pendingDetail}` : ""}
                    </span>
                    <span className="font-mono tabular-nums">
                        {now > pending.deadline
                            ? t("late {time}", {
                                  time: formatDuration(now - pending.deadline),
                              })
                            : formatDuration(pending.deadline - now)}
                    </span>
                </div>
            )}

            {pending &&
                !ended &&
                !hiding &&
                now > pending.deadline &&
                game.rules?.lateAnswer?.pauseHiderTime !== false && (
                    <div className="rounded bg-red-500/20 px-2 py-1 text-xs">
                        {t(
                            "Late answer: the hiding time is paused until the question is answered.",
                        )}
                        {game.rules?.lateAnswer?.noCards !== false &&
                            " " + t("No cards for this answer.")}
                    </div>
                )}

            {hider && round.endgameAt && !ended && (
                <div className="rounded bg-orange-500/20 px-2 py-1 text-xs">
                    {t(
                        "Endgame: a seeker is in the hiding zone. A move is no longer possible.",
                    )}
                </div>
            )}
            <MoveStatus round={round} now={now} hider={hider} />

            {round.foundClaim && !ended && (
                <div className="rounded bg-blue-500/20 px-2 py-1">
                    {playerName(game, round.foundClaim.by)}{" "}
                    {t("says the hiders are found.")}
                </div>
            )}

            {hider && !ended && !hiding && <LockStatus game={game} />}

            <TimeTrapList game={game} round={round} now={now} />
            <PendingCurses game={game} round={round} now={now} />
            <CurseList game={game} round={round} now={now} />

            {ended && (
                <div className="rounded bg-green-500/20 px-2 py-1">
                    {t("Found after")}{" "}
                    {formatDuration(
                        game.results.find((r) => r.number === round.number)
                            ?.seekingMs ??
                            (round.endedAt ?? 0) - round.hidingEndsAt,
                    )}{" "}
                    {t("of seeking.")}
                    {(() => {
                        const paused = game.results.find(
                            (r) => r.number === round.number,
                        )?.pausedMs;
                        return paused
                            ? " " +
                                  t("Paused by late answers: {time}.", {
                                      time: formatDuration(paused),
                                  })
                            : "";
                    })()}
                    {(() => {
                        const result = game.results.find(
                            (r) => r.number === round.number,
                        );
                        return result?.bonusMinutes
                            ? " " +
                                  t(
                                      "Time bonus +{minutes} min: score {score}.",
                                      {
                                          minutes: result.bonusMinutes,
                                          score: formatDuration(result.scoreMs),
                                      },
                                  )
                            : "";
                    })()}
                </div>
            )}

            {!hider && <WeatherPreviewBar />}

            <div className="flex flex-wrap gap-1">
                {hider && pending && !ended && (
                    <Button size="sm" onClick={() => setDialog("answer")}>
                        {t("Answer")}
                    </Button>
                )}
                {hider &&
                    pending &&
                    !ended &&
                    round.endgameAt &&
                    game.rules?.expert?.endgame?.cannotAnswer && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                sendAction({
                                    type: "cannot-answer",
                                    key: pending.key,
                                })
                            }
                        >
                            {t("Cannot answer")}
                        </Button>
                    )}
                {!hider &&
                    !ended &&
                    !hiding &&
                    !pending &&
                    !round.foundClaim &&
                    photoQuestionsEnabled(game) && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setDialog("ask-photo")}
                        >
                            {t("Photo question")}
                        </Button>
                    )}
                {!hider &&
                    !ended &&
                    !hiding &&
                    !pending &&
                    !round.foundClaim &&
                    weatherQuestionsEnabled(game) && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setDialog("ask-weather")}
                        >
                            {t("Weather question")}
                        </Button>
                    )}
                {hasPhotos && (
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDialog("photos")}
                    >
                        {t("Photos")}
                    </Button>
                )}
                {hider && round.offer && (
                    <Button size="sm" onClick={() => setDialog("offer")}>
                        {t("Choose cards")}
                    </Button>
                )}
                {hiding && (hider || host) && (
                    <Button
                        size="sm"
                        onClick={() => {
                            if (
                                confirm(
                                    t(
                                        "End the hiding time now? The seekers can start right away.",
                                    ),
                                )
                            ) {
                                sendAction({ type: "end-hiding" });
                            }
                        }}
                    >
                        {t("Start seeking now")}
                    </Button>
                )}
                {hider && (
                    <Button
                        size="sm"
                        variant="outline"
                        data-tutorial-id="hud-hand"
                        onClick={() => setDialog("hand")}
                    >
                        {t("Hand")} {round.handCount ?? 0}/
                        {round.handLimit ?? "?"}
                    </Button>
                )}
                {hider && round.foundClaim && !ended && (
                    <>
                        <Button
                            size="sm"
                            onClick={() => {
                                if (
                                    confirm(t("Confirm that you were found?"))
                                ) {
                                    sendAction({
                                        type: "confirm-found",
                                        // Voor de tijdlijn op de kaart
                                        location:
                                            lastKnownPosition() ?? undefined,
                                    });
                                }
                            }}
                        >
                            {t("Yes, found")}
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => sendAction({ type: "reject-found" })}
                        >
                            {t("Not found")}
                        </Button>
                    </>
                )}
                {!hider && !ended && !hiding && !round.foundClaim && (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            if (confirm(t("Did you find the hiders?"))) {
                                sendAction({ type: "claim-found" });
                            }
                        }}
                    >
                        {t("Found them!")}
                    </Button>
                )}
                {ended && host && (
                    <Button
                        size="sm"
                        onClick={() => sendAction({ type: "next-round" })}
                    >
                        {t("Next round")}
                    </Button>
                )}
                <GameGuideButton />
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDialog("log")}
                >
                    {t("Log")}
                </Button>
                {game.results.length > 0 && (
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDialog("scores")}
                    >
                        {t("Scores")}
                    </Button>
                )}
                {game.options?.chat && (
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            unreadMessages.set(0);
                            setDialog("chat");
                        }}
                    >
                        {t("Chat")}
                        {unread > 0 && (
                            <span className="ml-1 rounded-full bg-red-500 px-1.5 text-xs text-white">
                                {unread}
                            </span>
                        )}
                    </Button>
                )}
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
                                text={pending.text}
                                metric={pending.metric}
                                seekerValues={pending.seekerValues}
                                // Na het antwoord opent het kaartenscherm al.
                                close={() =>
                                    setDialog((d) =>
                                        d === "answer" ? null : d,
                                    )
                                }
                            />
                        )}
                        {dialog === "ask-photo" && (
                            <AskPhotoDialog close={() => setDialog(null)} />
                        )}
                        {dialog === "ask-weather" && (
                            <>
                                <DialogHeader>
                                    <DialogTitle>
                                        {t("Weather question")}
                                    </DialogTitle>
                                    <DialogDescription>
                                        {t(
                                            "The hiders say whether their value is higher or lower than yours.",
                                        )}
                                    </DialogDescription>
                                </DialogHeader>
                                <WeatherQuestionPicker
                                    onAsked={() => setDialog(null)}
                                />
                            </>
                        )}
                        {dialog === "photos" && <PhotosDialog game={game} />}
                        {dialog === "offer" && round.offer?.cards && (
                            <OfferDialog
                                round={round}
                                close={() => setDialog(null)}
                            />
                        )}
                        {dialog === "hand" && <HandDialog round={round} />}
                        {dialog === "log" && <LogDialog game={game} />}
                        {dialog === "scores" && (
                            <ScoresDialog
                                game={game}
                                close={() => setDialog(null)}
                            />
                        )}
                        {dialog === "chat" && <ChatDialog game={game} />}
                    </DialogContent>
                )}
            </Dialog>
        </div>
    );
};

const AnswerDialog = ({
    questionKey,
    category,
    text,
    metric,
    seekerValues,
    close,
}: {
    questionKey: number;
    category: string;
    text?: string;
    metric?: string;
    seekerValues?: Record<string, number>;
    close: () => void;
}) => {
    if (category === "weather") {
        return (
            <>
                <DialogHeader>
                    <DialogTitle>
                        {t("Answer the weather question")}
                    </DialogTitle>
                </DialogHeader>
                <WeatherAnswer
                    questionKey={questionKey}
                    metric={metric}
                    seekerValues={seekerValues}
                    close={close}
                />
            </>
        );
    }
    if (category === "photo") {
        return (
            <PhotoAnswer questionKey={questionKey} text={text} close={close} />
        );
    }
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
            (await sendAction({
                type: "answer-question",
                key: questionKey,
                answer: value,
            })) === true
        ) {
            close();
        }
    };
    const questionType = (
        questions.get().find((q) => q.key === questionKey)?.data as any
    )?.type;
    const labels =
        category === "measuring" && questionType === "sea-level"
            ? SEA_LEVEL_ANSWERS
            : BOOLEAN_ANSWERS[category];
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
                    {t("Answer the {category} question", {
                        category: CATEGORY_LABEL[category] ?? category,
                    })}
                </DialogTitle>
                <DialogDescription>
                    {t(
                        "The app works out the answer from your location. You send it yourself, within the answer time.",
                    )}
                </DialogDescription>
            </DialogHeader>
            {computed === "loading" && <p>{t("Working out the answer…")}</p>}
            {typeof computed === "object" && computed && !manual && (
                <div className="flex flex-col gap-2">
                    <p>
                        {t("Your answer:")}{" "}
                        <strong>{describe(computed.answer)}</strong>
                    </p>
                    {!computed.fromGps && (
                        <p className="text-xs text-muted-foreground">
                            {t(
                                "Based on the location set in hider mode (no GPS yet).",
                            )}
                        </p>
                    )}
                    <Button onClick={() => answer(computed.answer)}>
                        {t("Send answer")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setManual(true)}
                    >
                        {t("Answer manually instead")}
                    </Button>
                </div>
            )}
            {(computed === null || computed === "failed") && (
                <p className="text-sm">
                    {computed === null
                        ? t(
                              "Your location is unknown, so choose the answer yourself.",
                          )
                        : t(
                              "The answer could not be worked out, so choose it yourself.",
                          )}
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
                    <p>
                        {t(
                            "This kind of question cannot be answered in the app.",
                        )}
                    </p>
                ))}
        </>
    );
};

/** Zoekers stellen een foto-vraag: uit het vragenmenu of zelf getypt. */
const AskPhotoDialog = ({ close }: { close: () => void }) => (
    <>
        <DialogHeader>
            <DialogTitle>{t("Photo question")}</DialogTitle>
            <DialogDescription>
                {t(
                    "Pick what the hiders must take a photo of. Answer time and cards work like other questions.",
                )}
            </DialogDescription>
        </DialogHeader>
        <PhotoQuestionPicker onAsked={close} />
    </>
);

/** Verstoppers: foto nemen of kiezen, verkleinen en versturen. */
const PhotoAnswer = ({
    questionKey,
    text,
    close,
}: {
    questionKey: number;
    text?: string;
    close: () => void;
}) => {
    const game = useStore(gameState);
    const [busy, setBusy] = useState(false);
    const asked = game?.round?.asked.find((q) => q.key === questionKey);
    const preset = asked?.subject?.startsWith("photo:")
        ? game?.rules?.questionMenu?.photo.find(
              (q: any) => `photo:${q.id}` === asked.subject,
          )
        : undefined;
    const proof: string = (preset as any)?.proof ?? "photo";
    const count: number = (preset as any)?.count ?? 1;
    const got = asked?.photoGot ?? 0;
    const pick = async (file: File | undefined) => {
        if (!file) return;
        setBusy(true);
        try {
            let blob: Blob = file;
            if (file.type.startsWith("video/")) {
                if (file.size > MAX_VIDEO_BYTES) {
                    toast.error(
                        t("This video is too large (max {mb} MB).", {
                            mb: MAX_VIDEO_BYTES / 1024 / 1024,
                        }),
                    );
                    return;
                }
            } else {
                blob = await shrinkPhoto(file);
            }
            if ((await uploadPhoto(questionKey, blob)) && got + 1 >= count) {
                close();
            }
        } catch {
            toast.error(t("This photo could not be prepared. Try another."));
        } finally {
            setBusy(false);
        }
    };
    const what =
        proof === "video"
            ? t("Record or choose a video")
            : proof === "photo-or-video"
              ? t("Take or choose a photo or video")
              : t("Take or choose a photo");
    return (
        <>
            <DialogHeader>
                <DialogTitle>{t("Answer the photo question")}</DialogTitle>
                <DialogDescription>
                    {text}
                    {" · "}
                    {t(
                        "The photo is shrunk and sent to everyone in the game. It is deleted after the game.",
                    )}
                    {count > 1 &&
                        ` · ${t("{got} of {count} sent", { got, count })}`}
                </DialogDescription>
            </DialogHeader>
            <label
                className={cn(
                    "flex cursor-pointer items-center justify-center rounded-md bg-primary px-4 py-2 text-primary-foreground",
                    busy && "opacity-50",
                )}
            >
                {busy ? t("Sending…") : what}
                <input
                    type="file"
                    accept={
                        proof === "video"
                            ? "video/*"
                            : proof === "photo-or-video"
                              ? "image/*,video/*"
                              : "image/*"
                    }
                    capture={proof === "video" ? "environment" : undefined}
                    className="hidden"
                    disabled={busy}
                    onChange={(e) => {
                        pick(e.target.files?.[0]);
                        e.target.value = "";
                    }}
                />
            </label>
        </>
    );
};

const PhotoImage = ({
    id,
    alt,
    video = false,
}: {
    id: string;
    alt: string;
    video?: boolean;
}) => {
    const [url, setUrl] = useState<string | null | "gone">(null);
    useEffect(() => {
        let cancelled = false;
        fetchPhoto(id)
            .then((u) => !cancelled && setUrl(u))
            .catch(() => !cancelled && setUrl("gone"));
        return () => {
            cancelled = true;
        };
    }, [id]);
    if (url === "gone") {
        return (
            <p className="text-xs text-muted-foreground">
                {t("This photo has been removed.")}
            </p>
        );
    }
    if (!url) return <p className="text-xs">{t("Loading…")}</p>;
    if (video) {
        return (
            <video
                src={url}
                controls
                playsInline
                className="w-full rounded-md"
            />
        );
    }
    return <img src={url} alt={alt} className="w-full rounded-md" />;
};

/** De foto's van de huidige ronde, voor beide teams. */
const PhotosDialog = ({ game }: { game: GameState }) => {
    const round = game.round;
    const photos = (round?.asked ?? [])
        .filter((q) => q.photo)
        .map((q) => ({ ...q, round: round!.number }));
    return (
        <>
            <DialogHeader>
                <DialogTitle>{t("Photos")}</DialogTitle>
            </DialogHeader>
            {photos.map((q) => (
                <div key={q.photo!.id} className="flex flex-col gap-1">
                    <p className="text-sm">
                        {t("Round")} {q.round}: {q.text}
                    </p>
                    {(q.photos ?? [q.photo!]).map((file) => (
                        <PhotoImage
                            key={file.id}
                            id={file.id}
                            alt={q.text ?? ""}
                            video={file.type.startsWith("video/")}
                        />
                    ))}
                </div>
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

    if (!places) return <p>{t("Loading places…")}</p>;
    return (
        <div className="flex flex-col gap-2">
            {places.map((place: any, i: number) => (
                <Button key={i} variant="outline" onClick={() => answer(place)}>
                    {place.properties?.name ?? `Place ${i + 1}`}
                </Button>
            ))}
            <Button onClick={() => answer(false)}>
                {t("I'm not within range")}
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
    const isBonus = (instance: string) =>
        offer.cards!.find((c) => c.instance === instance)?.type ===
        "time-bonus";
    const toggle = (instance: string) =>
        setChosen((current) =>
            current.includes(instance)
                ? current.filter((c) => c !== instance)
                : offer.unlimitedBonus
                  ? [...current, instance]
                  : offer.keep === 1
                    ? [instance]
                    : [...current, instance].slice(-offer.keep),
        );
    // Onbeperkt tijdbonussen houden telt samen als één gehouden kaart.
    const effective = offer.unlimitedBonus
        ? chosen.filter((c) => !isBonus(c)).length +
          (chosen.some(isBonus) ? 1 : 0)
        : chosen.length;
    const room = (round.handLimit ?? Infinity) - (round.handCount ?? 0);
    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    {t("You drew {cards}", { cards: cardCount(offer.count) })}
                </DialogTitle>
                <DialogDescription>
                    {t("Keep {n}; the rest is discarded.", { n: offer.keep })}
                    {room < offer.keep &&
                        " " +
                            t(
                                "Your hand is full: discard {cards} from your hand first.",
                                { cards: cardCount(offer.keep - room) },
                            )}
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
            {offer.unlimitedBonus && (
                <p className="text-xs text-muted-foreground">
                    {t(
                        "You may keep as many time bonuses as you like; together they count as one card.",
                    )}
                </p>
            )}
            {offer.gamble && offer.gamble.rolled === undefined && (
                <Button
                    variant="outline"
                    onClick={async () => {
                        if (
                            (await sendAction({ type: "gamble-roll" })) === true
                        ) {
                            setChosen([]);
                        }
                    }}
                >
                    {t(
                        "Roll the die: {threshold} or higher doubles the cards, lower means nothing",
                        { threshold: offer.gamble.threshold },
                    )}
                </Button>
            )}
            {offer.gamble?.rolled !== undefined && (
                <p className="text-sm">
                    {t("You rolled {n}.", { n: offer.gamble.rolled })}
                </p>
            )}
            {room < offer.keep && <HandList round={round} />}
            <Button
                disabled={effective !== offer.keep}
                onClick={async () => {
                    if (
                        (await sendAction({
                            type: "keep-cards",
                            cards: chosen,
                        })) === true
                    ) {
                        close();
                    }
                }}
            >
                {t("Keep")} {effective}/{offer.keep}
            </Button>
        </>
    );
};

const HandList = ({
    round,
    onPlay,
}: {
    round: GameRound;
    onPlay?: (card: GameCard) => void;
}) => (
    <div className="flex flex-col gap-2">
        {round.hand?.length ? (
            round.hand.map((card) => (
                <CardView key={card.instance} card={card}>
                    {card.effect?.kind === "duplicate" &&
                        !card.cost?.discard && (
                            <p className="pt-1 text-xs text-muted-foreground">
                                {t(
                                    "Still in your hand when you are found? Then it counts as a copy of your highest time bonus.",
                                )}
                            </p>
                        )}
                    <div className="flex justify-end gap-1 pt-1">
                        {onPlay && card.type !== "time-bonus" && (
                            <Button size="sm" onClick={() => onPlay(card)}>
                                {t("Play")}
                            </Button>
                        )}
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                if (
                                    confirm(
                                        t('Discard "{0}"?', { 0: card.title }),
                                    )
                                ) {
                                    sendAction({
                                        type: "discard-card",
                                        card: card.instance,
                                    });
                                }
                            }}
                        >
                            {t("Discard")}
                        </Button>
                    </div>
                </CardView>
            ))
        ) : (
            <p className="text-sm text-muted-foreground">
                {t("No cards in your hand.")}
            </p>
        )}
    </div>
);

const HandDialog = ({ round }: { round: GameRound }) => {
    const [playing, setPlaying] = useState<GameCard | null>(null);
    // Kaart is weg (gespeeld of weggegooid): terug naar de hand.
    const stillInHand = round.hand?.some(
        (c) => c.instance === playing?.instance,
    );
    if (playing && stillInHand) {
        return (
            <PlayCard
                round={round}
                card={playing}
                back={() => setPlaying(null)}
            />
        );
    }
    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    {t("Your hand ({count}/{limit})", {
                        count: round.handCount ?? 0,
                        limit: round.handLimit ?? "?",
                    })}
                </DialogTitle>
                <DialogDescription>
                    {t("Only your team sees these cards.")}{" "}
                    {round.deckCount ?? 0}{" "}
                    {t(
                        "cards left in the deck. Time bonuses count when they are in your hand at the end of the round.",
                    )}
                </DialogDescription>
            </DialogHeader>
            <HandList round={round} onPlay={setPlaying} />
        </>
    );
};

const EFFECT_HELP: Record<string, string> = {
    veto: t("Refuses the open question: it gets no answer."),
    randomize: t(
        "Replaces the open question with a random one of the same category, at the same place.",
    ),
    duplicate: t(
        "Becomes a copy of another card in your hand. If you keep it until you are found, it copies your highest time bonus by itself.",
    ),
    "time-trap": t(
        "Places a trap on the nearest stop where you can hide. When a seeker passes that stop, you get extra hiding time right away. The longer the trap is there, the more it is worth. The seekers do not see it until it goes off.",
    ),
    move: t(
        "Pauses the hiding time and blocks questions until the move clock runs out. You discard your whole hand and the seekers see your original stop. Not possible in the endgame.",
    ),
    "discard-draw": t("Discard cards from your hand and draw new ones."),
    "expand-hand": t(
        "Makes your hand bigger for the rest of the round, and may draw cards right away.",
    ),
    curse: t("Played on the seekers."),
};

/** Een kaart spelen: kosten kiezen, doelkaart, en dan naar de server. */
/** De vragen uit het menu als (onderwerp, naam), voor een geheime vraag. */
const secretChoices = (menu: any) => {
    const out: { subject: string; label: string }[] = [];
    for (const q of (menu?.radius ?? []) as any[]) {
        if (q.radius) {
            out.push({
                subject: `radius:${q.radius}${q.unit}`,
                label: `${t("Radius")} ${q.radius} ${q.unit}`,
            });
        }
    }
    for (const q of (menu?.matching ?? []) as any[]) {
        const subject =
            q.adminLevel !== undefined
                ? `matching:${q.type}:${q.adminLevel}`
                : `matching:${q.type}`;
        out.push({ subject, label: `${t("Matching")} ${q.type}` });
    }
    for (const q of (menu?.photo ?? []) as any[]) {
        out.push({
            subject: `photo:${q.id}`,
            label: `${t("Photo")}: ${q.text}`,
        });
    }
    for (const q of (menu?.weather ?? []) as any[]) {
        out.push({
            subject: `weather:${q.metric}`,
            label: `${t("Weather")}: ${weatherLabel(q.metric)}`,
        });
    }
    return out;
};

const PlayCard = ({
    round,
    card,
    back,
}: {
    round: GameRound;
    card: GameCard;
    back: () => void;
}) => {
    const $questions = useStore(questions);
    const game = useStore(gameState);
    const effect = card.effect ?? { kind: "unknown" };
    const others = (round.hand ?? []).filter(
        (c) => c.instance !== card.instance,
    );
    const toDiscard =
        (card.cost?.discard ?? 0) +
        (effect.kind === "discard-draw" ? Number(effect.discard) : 0);
    const [discard, setDiscard] = useState<string[]>([]);
    const [target, setTarget] = useState<string | null>(null);
    const [excluded, setExcluded] = useState<string[]>([]);
    const excludeCount = Number(effect.excludeQuestions ?? 0);
    const casting = useCastingCost(card, others, discard);
    // Expert-curses: een categorie, geheime vraag of kaart uit het deck kiezen.
    const mods = (effect.rewardMods as { chooseCategory?: boolean }[]) ?? [];
    const needsCategory = mods.some((m) => m.chooseCategory);
    const needsSecret = !!effect.secretQuestion;
    const needsDeckCard = !!effect.searchDeck;
    const [category, setCategory] = useState("");
    const [secret, setSecret] = useState("");
    const pending = round.asked.find((q) => q.key === round.pendingKey);

    let blocked: string | null = null;
    if ((effect.kind === "veto" || effect.kind === "randomize") && !pending) {
        blocked = t("There is no open question.");
    } else if (
        effect.kind === "randomize" &&
        pending &&
        !canRandomize(pending.category)
    ) {
        blocked = t("{category} questions cannot be randomized in the app.", {
            category: CATEGORY_LABEL[pending.category] ?? pending.category,
        });
    } else if (others.length < toDiscard) {
        blocked = t("You need {cards} to discard.", {
            cards: cardCount(toDiscard),
        });
    } else if (effect.kind === "duplicate" && others.length === 0) {
        blocked = t("There is no other card to copy.");
    } else if (casting.blocked) {
        blocked = casting.blocked;
    }

    const ready =
        !blocked &&
        discard.length === toDiscard &&
        casting.ready &&
        excluded.length === excludeCount &&
        (!needsCategory || !!category) &&
        (!needsSecret || !!secret) &&
        (!needsDeckCard || target !== null) &&
        (effect.kind !== "duplicate" ||
            (target !== null && !discard.includes(target)));

    const play = async () => {
        const action: Record<string, unknown> = {
            type: "play-card",
            card: card.instance,
            discard,
            castingDiscard: casting.castingDiscard,
            confirmed: casting.confirmed,
            excluded,
        };
        if (effect.kind === "duplicate" || needsDeckCard)
            action.target = target;
        if (needsCategory) action.category = category;
        if (needsSecret) action.secret = secret;
        if (effect.kind === "time-trap") {
            const station = await stopForTimeTrap();
            if (!station) return;
            action.station = station;
        }
        if (
            effect.kind === "randomize" &&
            !serverPicks(pending?.category ?? "")
        ) {
            const replacement = randomizeQuestion(
                $questions.find((q) => q.key === pending?.key),
            );
            if (!replacement) {
                return alert(t("No other question of this kind is available."));
            }
            action.question = replacement;
        }
        if ((await sendAction(action)) === true) back();
    };

    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    {t("Play “")}
                    {card.title}
                    {t("”")}
                </DialogTitle>
                <DialogDescription>
                    {EFFECT_HELP[effect.kind] ?? ""}{" "}
                    {t("The seekers see which card you played.")}
                </DialogDescription>
            </DialogHeader>
            <CardView card={card} />
            {blocked && <p className="text-sm text-red-500">{blocked}</p>}
            {casting.view}
            {!blocked && toDiscard > 0 && (
                <>
                    <p className="text-sm">
                        {t("Choose")} {toDiscard} card
                        {toDiscard === 1 ? "" : "s"} {t("to discard (")}
                        {discard.length}/{toDiscard}):
                    </p>
                    {others.map((c) => (
                        <CardView
                            key={c.instance}
                            card={c}
                            selected={discard.includes(c.instance)}
                            onClick={() =>
                                setDiscard((current) =>
                                    current.includes(c.instance)
                                        ? current.filter(
                                              (x) => x !== c.instance,
                                          )
                                        : [...current, c.instance].slice(
                                              -toDiscard,
                                          ),
                                )
                            }
                        />
                    ))}
                </>
            )}
            {!blocked && excludeCount > 0 && (
                <ExcludeQuestions
                    count={excludeCount}
                    selected={excluded}
                    onChange={setExcluded}
                />
            )}
            {!blocked && needsCategory && (
                <label className="flex flex-col gap-1 text-sm">
                    {t("Choose a question category")}
                    <select
                        className="h-10 rounded-md border border-input bg-background px-2"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                    >
                        <option value="">{t("Choose…")}</option>
                        {Object.keys(game?.rules?.categories ?? {}).map((c) => (
                            <option key={c} value={c}>
                                {CATEGORY_LABEL[c] ?? c}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {!blocked && needsSecret && (
                <label className="flex flex-col gap-1 text-sm">
                    {t(
                        "Choose the secret question. The seekers do not see it until they ask it.",
                    )}
                    <select
                        className="h-10 rounded-md border border-input bg-background px-2"
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                    >
                        <option value="">{t("Choose…")}</option>
                        {secretChoices(game?.rules?.questionMenu).map((c) => (
                            <option key={c.subject} value={c.subject}>
                                {c.label}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {!blocked && needsDeckCard && (
                <>
                    <p className="text-sm">
                        {t("Choose a card from the deck:")}
                    </p>
                    {(round.searchableDeck ?? []).map((c) => (
                        <CardView
                            key={c.instance}
                            card={c}
                            selected={target === c.instance}
                            onClick={() => setTarget(c.instance)}
                        />
                    ))}
                </>
            )}
            {!blocked && effect.kind === "duplicate" && (
                <>
                    <p className="text-sm">{t("Choose the card to copy:")}</p>
                    {others
                        .filter((c) => !discard.includes(c.instance))
                        .map((c) => (
                            <CardView
                                key={c.instance}
                                card={c}
                                selected={target === c.instance}
                                onClick={() => setTarget(c.instance)}
                            />
                        ))}
                </>
            )}
            <div className="flex gap-2">
                <Button variant="outline" onClick={back}>
                    {t("Back")}
                </Button>
                <Button className="flex-1" disabled={!ready} onClick={play}>
                    {t("Play card")}
                </Button>
            </div>
        </>
    );
};

/** Move-klok en (voor de zoekers) de oorspronkelijke halte. */
const MoveStatus = ({
    round,
    now,
    hider,
}: {
    round: NonNullable<GameState["round"]>;
    now: number;
    hider: boolean;
}) => {
    const moves = round.moves ?? [];
    const last = moves[moves.length - 1];
    if (!last || round.endedAt !== null) return null;
    const running = now < last.endsAt;
    return (
        <div className="rounded bg-purple-500/20 px-2 py-1 text-xs">
            {running
                ? hider
                    ? t(
                          "Move: reach your new stop within {time}. The hiding time is paused.",
                          { time: formatDuration(last.endsAt - now) },
                      )
                    : t(
                          "The hiders are moving: stay where you are and ask no questions for {time}.",
                          { time: formatDuration(last.endsAt - now) },
                      )
                : !round.hiderStop &&
                  t("The hiders have not locked a new stop yet.")}
            {!hider && last.from && (
                <> {t("Original stop: {name}.", { name: last.from.name })}</>
            )}
        </div>
    );
};

/**
 * Wat een time trap nu waard is als hij afgaat: de verstoppers zien de
 * waarde groeien; de zoekers zien alleen afgegane vallen.
 */
const TimeTrapList = ({
    game,
    round,
    now,
}: {
    game: GameState;
    round: GameRound;
    now: number;
}) => {
    const traps = round.timeTraps ?? [];
    if (!traps.length) return null;
    const hider = game.role === "hider";
    return (
        <div className="flex flex-col gap-1">
            {traps.map((trap) => (
                <div
                    key={trap.id}
                    className="flex items-center justify-between gap-2 rounded bg-amber-500/20 px-2 py-1 text-xs"
                >
                    <span>
                        {trap.triggeredAt
                            ? t(
                                  "Time trap at {stop} went off: +{minutes} min",
                                  {
                                      stop: trap.name,
                                      minutes: trap.minutes ?? 0,
                                  },
                              )
                            : t("Time trap at {stop}, placed {time} ago", {
                                  stop: trap.name,
                                  time: formatDuration(now - trap.placedAt),
                              })}
                    </span>
                    {trap.triggeredAt && round.endedAt === null && (
                        <>
                            {trap.disputedAt && hider && (
                                <span className="font-semibold">
                                    {t("Seekers say this was wrong")}
                                </span>
                            )}
                            {hider ? (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                        sendAction({
                                            type: "time-trap-revert",
                                            trapId: trap.id,
                                        })
                                    }
                                >
                                    {t("Revert: it went off wrongly")}
                                </Button>
                            ) : null}
                            {hider && trap.disputedAt && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                        sendAction({
                                            type: "time-trap-reject",
                                            trapId: trap.id,
                                        })
                                    }
                                >
                                    {t("Keep: it did go off")}
                                </Button>
                            )}
                            {!hider && !trap.disputedAt && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                        sendAction({
                                            type: "time-trap-dispute",
                                            trapId: trap.id,
                                        })
                                    }
                                >
                                    {t("We did not pass it")}
                                </Button>
                            )}
                        </>
                    )}
                    {hider && !trap.triggeredAt && round.endedAt === null && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                sendAction({
                                    type: "time-trap-trigger",
                                    trapId: trap.id,
                                })
                            }
                        >
                            {t("Seekers passed it")}
                        </Button>
                    )}
                </div>
            ))}
        </div>
    );
};

/** Lopende curses, voor iedereen zichtbaar. */
const CurseList = ({
    game,
    round,
    now,
}: {
    game: GameState;
    round: GameRound;
    now: number;
}) => {
    const active = round.curses.filter((c) => curseActive(c, now));
    if (!active.length || round.endedAt !== null) return null;
    const hider = game.role === "hider";
    return (
        <div className="flex flex-col gap-1">
            {active.map((curse: GameCurse) => (
                <div
                    key={curse.id}
                    className="rounded bg-purple-500/20 px-2 py-1"
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">
                            {t("Curse:")} {curse.card.title}
                        </span>
                        <span className="font-mono tabular-nums">
                            {curse.endsAt !== null
                                ? formatDuration(curse.endsAt - now)
                                : curse.untilRoundEnd
                                  ? t("rest of the round")
                                  : t("until done")}
                        </span>
                    </div>
                    {curse.card.text && (
                        <p className="whitespace-pre-line text-xs">
                            {curse.card.text}
                        </p>
                    )}
                    <CurseCostInfo curse={curse} />
                    {curse.disabledCategory && (
                        <p className="text-xs">
                            {t(
                                "Switched off for the next question: {category}",
                                {
                                    category:
                                        CATEGORY_LABEL[
                                            curse.disabledCategory
                                        ] ?? curse.disabledCategory,
                                },
                            )}
                        </p>
                    )}
                    {curse.blocksQuestions && (
                        <p className="text-xs">
                            {t("No questions while it runs.")}
                        </p>
                    )}
                    {curse.banAfterNoMinutes && (
                        <p className="text-xs">
                            {t(
                                "After every “no” the seekers cannot ask questions for {n} minutes.",
                                { n: curse.banAfterNoMinutes },
                            )}
                        </p>
                    )}
                    {curse.onlyCategories && (
                        <p className="text-xs">
                            {t(
                                "Only {categories} questions until a radius question is answered “yes”.",
                                {
                                    categories: curse.onlyCategories
                                        .map((c) => CATEGORY_LABEL[c] ?? c)
                                        .join(", "),
                                },
                            )}
                        </p>
                    )}
                    {hider && curse.secret && (
                        <p className="text-xs">
                            {t("Secret question: {subject}", {
                                subject: curse.secret,
                            })}
                        </p>
                    )}
                    {hider && curse.resolution && !curse.resolved && (
                        <div className="flex gap-1 pt-1">
                            <Button
                                size="sm"
                                onClick={() =>
                                    sendAction({
                                        type: "curse-resolve",
                                        curseId: curse.id,
                                        success: true,
                                    })
                                }
                            >
                                {t("Seekers succeeded")}
                            </Button>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                    sendAction({
                                        type: "curse-resolve",
                                        curseId: curse.id,
                                        success: false,
                                    })
                                }
                            >
                                {t("Seekers failed")}
                            </Button>
                        </div>
                    )}
                    {hider && curse.perStation && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                sendAction({
                                    type: "curse-station",
                                    curseId: curse.id,
                                })
                            }
                        >
                            {t(
                                "Seekers passed a station: draw {draw}, keep {keep}",
                                {
                                    draw: curse.perStation.draw,
                                    keep: curse.perStation.keep,
                                },
                            )}
                        </Button>
                    )}
                    {hider && !!curse.penaltyMinutes && !curse.penaltyAt && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                                sendAction({
                                    type: "curse-penalty",
                                    curseId: curse.id,
                                })
                            }
                        >
                            {t("Seekers broke it: +{n} min", {
                                n: curse.penaltyMinutes,
                            })}
                        </Button>
                    )}
                    {curse.completionClaim?.file && (
                        <ProofMedia file={curse.completionClaim.file} />
                    )}
                    {curse.requiresCompletion && (
                        <div className="flex flex-wrap items-center gap-1 pt-1">
                            {!hider &&
                                !curse.completionClaim &&
                                curse.completionProof &&
                                curse.completionProof !== "none" && (
                                    <ClaimProofButton
                                        curse={curse}
                                        proof={curse.completionProof}
                                    />
                                )}
                            {!hider &&
                                !curse.completionClaim &&
                                (!curse.completionProof ||
                                    curse.completionProof === "none") && (
                                    <Button
                                        size="sm"
                                        onClick={() =>
                                            sendAction({
                                                type: "curse-done",
                                                curseId: curse.id,
                                            })
                                        }
                                    >
                                        {t("We did it")}
                                    </Button>
                                )}
                            {!hider && curse.completionClaim && (
                                <span className="text-xs">
                                    {t("Waiting for the hiders to confirm…")}
                                </span>
                            )}
                            {hider && curse.completionClaim && (
                                <>
                                    <span className="text-xs">
                                        {playerName(
                                            game,
                                            curse.completionClaim.by,
                                        )}{" "}
                                        {t("says it is done.")}
                                    </span>
                                    <Button
                                        size="sm"
                                        onClick={() =>
                                            sendAction({
                                                type: "confirm-curse",
                                                curseId: curse.id,
                                            })
                                        }
                                    >
                                        {t("Confirm")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() =>
                                            sendAction({
                                                type: "reject-curse",
                                                curseId: curse.id,
                                            })
                                        }
                                    >
                                        {t("Not yet")}
                                    </Button>
                                </>
                            )}
                        </div>
                    )}
                </div>
            ))}
        </div>
    );
};

const LOG_TEXT: Record<string, string> = {
    "round-start": t("Round started"),
    "hiding-ended": t("ended the hiding time: seeking starts"),
    ask: t("asked a question"),
    answer: t("answered"),
    draw: t("drew"),
    keep: t("kept"),
    discard: t("discarded"),
    "found-claim": t("says the hiders are found"),
    "found-reject": t("says they were not found"),
    "round-end": t("confirmed: found"),
    play: t("played"),
    veto: t("vetoed the question"),
    randomize: t("randomized the question"),
    move: t("started a move"),
    "time-trap": t("placed a time trap"),
    "time-trap-triggered": t("A seeker passed a time trap: extra hiding time"),
    "time-trap-dispute": t("says a time trap went off wrongly"),
    "time-trap-rejected": t("kept a time trap: it did go off"),
    "time-trap-reverted": t("reverted a time trap: it is set again"),
    endgame: t("The endgame started: seekers are in the hiding zone"),
    "endgame-end": t("The endgame ended: seekers left the hiding zone"),
    "curse-done-claim": t("says the curse is done"),
    "curse-done": t("confirmed the curse is done"),
    "curse-done-reject": t("says the curse is not done yet"),
    "curse-penalty": t("reported a violation: bonus minutes"),
    "curse-paid": t("paid the casting cost: the curse starts"),
    "curse-no-effect": t("paid the casting cost: the curse has no effect"),
};

const time = (at: number) =>
    new Date(at).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
    });

/** Tijdlijn van een ronde: vragen, antwoorden en kaarten. */
const Timeline = ({
    game,
    entries,
    asked,
}: {
    game: GameState;
    entries: LogEntry[];
    asked: GameRound["asked"];
}) => (
    <ul className="flex flex-col gap-1 text-sm">
        {[...entries].reverse().map((entry, i) => {
            const question = asked.find((q) => q.key === entry.questionKey);
            return (
                <li key={i} className="flex gap-2">
                    <span className="font-mono text-muted-foreground">
                        {time(entry.at)}
                    </span>
                    <span>
                        {entry.by ? `${playerName(game, entry.by)} ` : ""}
                        {LOG_TEXT[entry.kind] ?? entry.kind}
                        {entry.played && ` "${entry.played.title}"`}
                        {question &&
                            ` (${CATEGORY_LABEL[question.category] ?? question.category})`}
                        {entry.late && t(" — late")}
                        {entry.cards
                            ? `${entry.played ? t(", discarding") : ""}: ${entry.cards.map((c) => c.title).join(", ")}`
                            : entry.count !== null
                              ? ` ${entry.played ? t("and discarded ") : ""}${cardCount(entry.count)}`
                              : ""}
                    </span>
                </li>
            );
        })}
    </ul>
);

const LogDialog = ({ game }: { game: GameState }) => {
    const round = game.round!;
    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    {t("Round")} {round.number} log
                </DialogTitle>
            </DialogHeader>
            <Timeline game={game} entries={round.log} asked={round.asked} />
        </>
    );
};

/** Score per ronde en de stand over alle rondes. */
const ScoresDialog = ({
    game,
    close,
}: {
    game: GameState;
    close: () => void;
}) => {
    const [open, setOpen] = useState<number | null>(null);
    const teams = game.teams
        .map((team) => {
            const rounds = game.results.filter(
                (r) => r.hiderTeamId === team.id,
            );
            return {
                team,
                rounds: rounds.length,
                best: Math.max(0, ...rounds.map((r) => r.scoreMs)),
                total: rounds.reduce((sum, r) => sum + r.scoreMs, 0),
            };
        })
        .filter((row) => row.rounds > 0)
        .sort((a, b) => b.best - a.best);
    return (
        <>
            <DialogHeader>
                <DialogTitle>{t("Scores")}</DialogTitle>
                <DialogDescription>
                    {t(
                        "Score = time hidden after the hiding time + time bonuses in hand at the end.",
                    )}
                </DialogDescription>
            </DialogHeader>
            <table className="w-full text-sm">
                <thead>
                    <tr className="text-left text-muted-foreground">
                        <th>{t("Team")}</th>
                        <th className="text-right">{t("Best")}</th>
                        <th className="text-right">{t("Total")}</th>
                    </tr>
                </thead>
                <tbody>
                    {teams.map((row, i) => (
                        <tr key={row.team.id}>
                            <td>
                                {i === 0 ? "🏆 " : ""}
                                {row.team.name}
                            </td>
                            <td className="text-right font-mono">
                                {formatDuration(row.best)}
                            </td>
                            <td className="text-right font-mono">
                                {formatDuration(row.total)}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <div className="flex flex-col gap-2">
                {[...game.results].reverse().map((result) => (
                    <div key={result.number} className="rounded-md border p-2">
                        <button
                            className="flex w-full items-center justify-between gap-2 text-left text-sm"
                            onClick={() =>
                                setOpen(
                                    open === result.number
                                        ? null
                                        : result.number,
                                )
                            }
                        >
                            <span className="font-semibold">
                                {t("Round")} {result.number}:{" "}
                                {teamName(game, result.hiderTeamId)}
                            </span>
                            <span className="font-mono">
                                {formatDuration(result.seekingMs)}
                                {result.bonusMinutes
                                    ? ` + ${result.bonusMinutes} min = ${formatDuration(result.scoreMs)}`
                                    : ""}
                            </span>
                        </button>
                        {open === result.number && (
                            <div className="pt-2">
                                {(result.questions?.length ||
                                    result.hiderLocation) && (
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        className="mb-2"
                                        onClick={() => {
                                            replayRound.set(result);
                                            close();
                                        }}
                                    >
                                        {t("Show on map")}
                                    </Button>
                                )}
                                {result.finalHand.length > 0 && (
                                    <p className="pb-1 text-xs">
                                        {t("Hand at the end:")}{" "}
                                        {result.finalHand
                                            .map((c) => c.title)
                                            .join(", ")}
                                    </p>
                                )}
                                <Timeline
                                    game={game}
                                    entries={result.log}
                                    asked={result.asked ?? []}
                                />
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </>
    );
};

/** Berichten: naar je eigen team of naar iedereen. */
const ChatDialog = ({ game }: { game: GameState }) => {
    const [text, setText] = useState("");
    const [to, setTo] = useState<"team" | "all">("team");
    const messages = game.messages ?? [];
    useEffect(() => {
        unreadMessages.set(0);
    }, [messages.length]);
    return (
        <>
            <DialogHeader>
                <DialogTitle>{t("Chat")}</DialogTitle>
                <DialogDescription>
                    {t("Team messages are only for your own team.")}
                </DialogDescription>
            </DialogHeader>
            <ul className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto text-sm">
                {messages.length === 0 && (
                    <li className="text-muted-foreground">
                        {t("No messages yet.")}
                    </li>
                )}
                {messages.map((message) => (
                    <li key={message.id}>
                        <span className="font-mono text-xs text-muted-foreground">
                            {time(message.at)}{" "}
                        </span>
                        <span className="font-semibold">
                            {playerName(game, message.from)}
                        </span>
                        {message.to === "team" && (
                            <span className="text-xs text-muted-foreground">
                                {" "}
                                {t("(team)")}
                            </span>
                        )}
                        : {message.text}
                    </li>
                ))}
            </ul>
            <form
                className="flex flex-col gap-2"
                onSubmit={async (e) => {
                    e.preventDefault();
                    if (!text.trim()) return;
                    if (
                        (await sendAction({
                            type: "send-message",
                            text: text.trim(),
                            to,
                        })) === true
                    ) {
                        setText("");
                    }
                }}
            >
                <textarea
                    className="min-h-16 rounded-md border border-input bg-background p-2 text-sm"
                    maxLength={500}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={t("Message")}
                />
                <div className="flex gap-2">
                    <Button
                        type="button"
                        variant={to === "team" ? "default" : "outline"}
                        onClick={() => setTo("team")}
                    >
                        {t("My team")}
                    </Button>
                    <Button
                        type="button"
                        variant={to === "all" ? "default" : "outline"}
                        onClick={() => setTo("all")}
                    >
                        {t("Everyone")}
                    </Button>
                    <Button type="submit" className="flex-1">
                        {t("Send")}
                    </Button>
                </div>
            </form>
        </>
    );
};

/** Waar de verstopper vaststaat (na de verstoptijd), of een knop om vast te zetten. */
const UNIT_SHORT = { meters: "m", kilometers: "km", miles: "mi" } as const;

const LockStatus = ({ game }: { game: GameState }) => {
    const lock = useStore(hiderLock);
    const zone = game.rules?.hidingZone;
    const current =
        lock?.code === game.code && lock.round === game.round?.number
            ? lock
            : null;
    if (current?.stop) {
        return (
            <div className="rounded bg-sky-500/20 px-2 py-1 text-xs">
                {t("📍 Locked at {stop}", { stop: current.stop.name })}
                {current.stop.distanceM > 0 &&
                    ` ${t("({distance} m away)", { distance: Math.round(current.stop.distanceM) })}`}
                {zone &&
                    ` · ${t("hiding zone {radius}", { radius: `${zone.radius} ${UNIT_SHORT[zone.unit]}` })}`}
            </div>
        );
    }
    return (
        <div className="flex items-center justify-between gap-2 rounded bg-sky-500/20 px-2 py-1 text-xs">
            <span>
                {current
                    ? t("Moving: lock yourself again at your new spot.")
                    : t("Locking you at the nearest stop…")}
            </span>
            {current && (
                <Button size="sm" onClick={() => lockAtNearestStop()}>
                    {t("Lock at nearest stop")}
                </Button>
            )}
        </div>
    );
};
