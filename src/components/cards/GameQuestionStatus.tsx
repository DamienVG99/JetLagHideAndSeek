// Status van een vraag in een spel: stellen, wachten op antwoord, beantwoord.
import { useStore } from "@nanostores/react";
import * as turf from "@turf/turf";
import { useEffect, useState } from "react";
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

const formatKm = (km: number) =>
    km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;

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
        /** Startpunt van een thermometer vastleggen, of de vraag stellen. */
        purpose: "start" | "ask";
    } | null>(null);
    /** Thermometer: waar je nu bent, voor de afstand sinds de start. */
    const [here, setHere] = useState<{
        latitude: number;
        longitude: number;
    } | null>(null);
    const round = game?.status === "playing" ? game.round : null;
    const startedThermo = $questions.some(
        (q) =>
            q.key === questionKey &&
            q.id === "thermometer" &&
            !!(q.data as any).startedAt,
    );
    useEffect(() => {
        if (!startedThermo) return;
        let alive = true;
        const update = async () => {
            const position = await currentPosition();
            if (alive && position) setHere(position);
        };
        update();
        const timer = setInterval(update, 5000);
        return () => {
            alive = false;
            clearInterval(timer);
        };
    }, [startedThermo]);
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

    const question = $questions.find((q) => q.key === questionKey);
    const thermometer = question?.id === "thermometer";
    const thermo: any = thermometer ? question!.data : null;
    /** Thermometer: startpunt (A) is vastgelegd; pas dan reizen en vragen. */
    const started = !!thermo?.startedAt;
    // Afstand sinds de start: vanaf je huidige plek, anders het eindpunt (B).
    const travelled = thermo
        ? turf.distance(
              [thermo.lngA, thermo.latA],
              here
                  ? [here.longitude, here.latitude]
                  : [thermo.lngB, thermo.latB],
              { units: "kilometers" },
          )
        : 0;

    /**
     * De marker van de vraag op een positie zetten. Bij een thermometer is
     * "start" punt A (begin van de reis) en "ask" punt B (waar je nu bent).
     */
    const moveMarker = (
        latitude: number,
        longitude: number,
        purpose: "start" | "ask" = "ask",
    ) => {
        if (!question) return;
        const data: any = question.data;
        if (thermometer && purpose === "start") {
            data.latA = latitude;
            data.lngA = longitude;
            // B begint op A; hij schuift mee als je bij het stellen je plek gebruikt.
            data.latB = latitude;
            data.lngB = longitude;
            data.startedAt = Date.now();
        } else if (thermometer) {
            data.latB = latitude;
            data.lngB = longitude;
        } else {
            data.lat = latitude;
            data.lng = longitude;
        }
        questionModified();
    };

    /** Thermometer: genoeg gereisd? Anders eerst bevestigen. */
    const travelledEnough = (latitude: number, longitude: number) => {
        if (!thermo?.travelKm) return true;
        const km = turf.distance(
            [thermo.lngA, thermo.latA],
            [longitude, latitude],
            { units: "kilometers" },
        );
        if (km >= thermo.travelKm) return true;
        return confirm(
            t(
                "You have travelled {done} of the {needed} for this question. Ask anyway?",
                { done: formatKm(km), needed: formatKm(thermo.travelKm) },
            ),
        );
    };

    /**
     * Vraag stellen vanaf de GPS-positie. Is die onnauwkeurig, dan eerst
     * vragen: toch versturen, of de marker zelf goed zetten (overrule).
     */
    const askFromLocation = async (
        force = false,
        purpose: "start" | "ask" = "ask",
    ) => {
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
                setUnsure({ position, accuracy: position.accuracy, purpose });
                return;
            }
            setUnsure(null);
            if (purpose === "start") {
                moveMarker(position.latitude, position.longitude, "start");
                toast.success(
                    t(
                        "Start point saved. Travel, then ask from your location.",
                    ),
                );
                return;
            }
            if (!travelledEnough(position.latitude, position.longitude)) {
                return;
            }
            moveMarker(position.latitude, position.longitude);
            await send();
        } finally {
            setAsking(false);
        }
    };

    /** Overrule: de vraag stellen op de plek van de marker, zonder GPS. */
    const askAtMarker = async () => {
        if (thermo && !travelledEnough(thermo.latB, thermo.lngB)) return;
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
                        onClick={() => askFromLocation(true, unsure.purpose)}
                    >
                        {unsure.purpose === "start"
                            ? t("Use my GPS location as start anyway")
                            : t("Ask at my GPS location anyway")}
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
                                unsure.purpose,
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
            ) : thermometer && !started ? (
                <>
                    <span className="text-center text-xs text-muted-foreground">
                        {thermo?.travelKm
                            ? t(
                                  "Thermometer: save your start point, travel at least {km}, then ask from where you are.",
                                  { km: formatKm(thermo.travelKm) },
                              )
                            : t(
                                  "Thermometer: save your start point, travel, then ask from where you are.",
                              )}
                    </span>
                    <Button
                        size="sm"
                        disabled={asking || round.endedAt !== null}
                        onClick={() => askFromLocation(false, "start")}
                    >
                        {t("Start here (my location)")}
                    </Button>
                </>
            ) : (
                <>
                    {thermometer && (
                        <span className="text-center text-xs text-muted-foreground">
                            {t("Start saved at {time} · {km} from start", {
                                time: new Date(
                                    thermo.startedAt,
                                ).toLocaleTimeString([], {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                }),
                                km: formatKm(travelled),
                            })}
                        </span>
                    )}
                    <Button
                        size="sm"
                        disabled={disabled}
                        onClick={() => askFromLocation()}
                    >
                        {asking
                            ? t("Asking…")
                            : thermometer
                              ? t("Ask: I am at the end point (my location)")
                              : t("Ask from my location")}
                    </Button>
                    {thermometer && (
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={asking}
                            onClick={() => askFromLocation(false, "start")}
                        >
                            {t("Start again here")}
                        </Button>
                    )}
                </>
            )}
            {/* Overrule: als de GPS niet klopt, de marker gebruiken. */}
            {thermometer && !started ? (
                <>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={asking}
                        onClick={() => {
                            thermo.startedAt = Date.now();
                            questionModified();
                        }}
                    >
                        {t("Use Start on the map as start point")}
                    </Button>
                    <span className="text-center text-xs text-muted-foreground">
                        {t(
                            "GPS off? Set Start on the map (drag or type it), then use it as start point.",
                        )}
                    </span>
                </>
            ) : (
                <>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={disabled}
                        onClick={askAtMarker}
                    >
                        {thermometer
                            ? t("Ask with End on the map")
                            : t("Ask at the marker")}
                    </Button>
                    <span className="text-center text-xs text-muted-foreground">
                        {thermometer
                            ? t(
                                  "GPS off? Set End on the map to where you are now, then ask with End on the map.",
                              )
                            : t(
                                  "GPS off? Drag the marker on the map to where you are, then ask at the marker.",
                              )}
                    </span>
                </>
            )}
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
