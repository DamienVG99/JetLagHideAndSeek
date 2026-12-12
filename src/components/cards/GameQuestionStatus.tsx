// Status van een vraag in een spel: stellen, wachten op antwoord, beantwoord.
import { useStore } from "@nanostores/react";
import { useState } from "react";
import { toast } from "react-toastify";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { questionModified, questions } from "@/lib/context";
import {
    currentPosition,
    curseActive,
    formatDuration,
    gameState,
    pushQuestionsNow,
    sendAction,
    serverNow,
} from "@/lib/game";
import { cn } from "@/lib/utils";

/** Slechter dan dit (meters) en de app vraagt eerst of de GPS-plek klopt. */
const GPS_ACCURACY_LIMIT_M = 50;

export const GameQuestionStatus = ({
    questionKey,
}: {
    questionKey: number;
}) => {
    const game = useStore(gameState);
    const now = useStore(serverNow);
    const $questions = useStore(questions);
    const [asking, setAsking] = useState(false);
    /** GPS-positie die te onnauwkeurig is om zonder vragen te gebruiken. */
    const [unsure, setUnsure] = useState<{
        position: {
            latitude: number;
            longitude: number;
            accuracy: number | null;
        };
        accuracy: number;
    } | null>(null);
    const round = game?.status === "playing" ? game.round : null;
    if (!game || !round) return null;

    const asked = round.asked.find((q) => q.key === questionKey);
    if (asked) {
        const open = asked.answeredAt === null;
        const late = open ? now > asked.deadline : asked.late;
        return (
            <div
                className={cn(
                    "mx-2 mt-2 rounded px-2 py-1 text-center text-sm",
                    open ? "bg-yellow-500/20" : "bg-green-500/20",
                    late && "bg-red-500/20",
                )}
            >
                {open
                    ? late
                        ? t("Waiting for answer: late {time}", {
                              time: formatDuration(now - asked.deadline),
                          })
                        : t("Waiting for answer: {time}", {
                              time: formatDuration(asked.deadline - now),
                          })
                    : asked.vetoed
                      ? t("Vetoed: no answer")
                      : `Answered${late ? t(" (late)") : ""}`}
                {asked.randomized && t(" · randomized by the hiders")}
            </div>
        );
    }

    if (game.role !== "seeker" || round.endedAt !== null) return null;
    const hiding = now < round.hidingEndsAt;
    const busy = round.pendingKey !== null;
    const cursed = round.curses.some(
        (c) => c.blocksQuestions && curseActive(c, now),
    );
    const disabled = hiding || busy || cursed || !!round.foundClaim || asking;

    /** Vraag versturen zoals hij nu op de kaart staat. */
    const send = async () => {
        if (await pushQuestionsNow()) {
            await sendAction({ type: "ask-question", key: questionKey });
        }
    };

    /** De marker van de vraag op een positie zetten. */
    const moveMarker = (latitude: number, longitude: number) => {
        const question = $questions.find((q) => q.key === questionKey);
        if (!question) return;
        const data: any = question.data;
        if (question.id === "thermometer") {
            data.latB = latitude;
            data.lngB = longitude;
        } else {
            data.lat = latitude;
            data.lng = longitude;
        }
        questionModified();
    };

    /**
     * Vraag stellen vanaf de GPS-positie. Is die onnauwkeurig, dan eerst
     * vragen: toch versturen, of de marker zelf goed zetten (overrule).
     */
    const askFromLocation = async (force = false) => {
        setAsking(true);
        try {
            const position = force
                ? (unsure?.position ?? null)
                : await currentPosition();
            if (!position) {
                toast.warn(
                    t(
                        "No GPS location. Drag the marker to where you are and use Ask at the marker.",
                    ),
                );
                return;
            }
            if (
                !force &&
                position.accuracy !== null &&
                position.accuracy > GPS_ACCURACY_LIMIT_M
            ) {
                setUnsure({ position, accuracy: position.accuracy });
                return;
            }
            setUnsure(null);
            moveMarker(position.latitude, position.longitude);
            await send();
        } finally {
            setAsking(false);
        }
    };

    /** Overrule: de vraag stellen op de plek van de marker, zonder GPS. */
    const askAtMarker = async () => {
        setAsking(true);
        setUnsure(null);
        try {
            await send();
        } finally {
            setAsking(false);
        }
    };

    return (
        <div className="mx-2 mt-2 flex flex-col items-stretch gap-1">
            {unsure ? (
                <div className="flex flex-col gap-1 rounded bg-yellow-500/20 p-2 text-sm">
                    <span>
                        {t(
                            "Your GPS is only accurate to about {meters} m. Ask here anyway, or drag the marker to the right spot and ask at the marker.",
                            { meters: Math.round(unsure.accuracy) },
                        )}
                    </span>
                    <Button
                        size="sm"
                        disabled={disabled}
                        onClick={() => askFromLocation(true)}
                    >
                        {t("Ask at my GPS location anyway")}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => {
                            // Marker naar de GPS-plek als startpunt om te verslepen.
                            moveMarker(
                                unsure.position.latitude,
                                unsure.position.longitude,
                            );
                            setUnsure(null);
                        }}
                    >
                        {t("Put the marker there so I can drag it")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setUnsure(null)}
                    >
                        {t("Cancel")}
                    </Button>
                </div>
            ) : (
                <Button
                    size="sm"
                    disabled={disabled}
                    onClick={() => askFromLocation()}
                >
                    {asking ? t("Asking…") : t("Ask from my location")}
                </Button>
            )}
            {/* Overrule: als de GPS niet klopt, de marker gebruiken. */}
            <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={askAtMarker}
            >
                {t("Ask at the marker")}
            </Button>
            <span className="text-center text-xs text-muted-foreground">
                {t(
                    "GPS off? Drag the marker on the map to where you are, then ask at the marker.",
                )}
            </span>
            {(hiding || busy || cursed) && (
                <span className="text-center text-xs text-muted-foreground">
                    {hiding
                        ? t("You can ask once the hiding time is over.")
                        : busy
                          ? t("Wait for the answer to the open question.")
                          : t("A curse blocks questions right now.")}
                </span>
            )}
        </div>
    );
};
