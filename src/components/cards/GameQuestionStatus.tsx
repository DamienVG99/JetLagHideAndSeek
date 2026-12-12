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

export const GameQuestionStatus = ({
    questionKey,
}: {
    questionKey: number;
}) => {
    const game = useStore(gameState);
    const now = useStore(serverNow);
    const $questions = useStore(questions);
    const [asking, setAsking] = useState(false);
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

    /** Vraag stellen, op de GPS-positie of op de plek van de marker. */
    const ask = async (fromLocation: boolean) => {
        setAsking(true);
        try {
            const question = $questions.find((q) => q.key === questionKey);
            const position = fromLocation ? await currentPosition() : null;
            if (question && position) {
                const data: any = question.data;
                if (question.id === "thermometer") {
                    data.latB = position.latitude;
                    data.lngB = position.longitude;
                } else {
                    data.lat = position.latitude;
                    data.lng = position.longitude;
                }
                questionModified();
            } else if (fromLocation) {
                toast.info(
                    t("Location unavailable: asking at the marker position."),
                );
            }
            if (await pushQuestionsNow()) {
                await sendAction({ type: "ask-question", key: questionKey });
            }
        } finally {
            setAsking(false);
        }
    };

    return (
        <div className="mx-2 mt-2 flex flex-col items-stretch gap-1">
            <Button size="sm" disabled={disabled} onClick={() => ask(true)}>
                {asking ? t("Asking…") : t("Ask from my location")}
            </Button>
            {/* Overrule: als de GPS niet klopt, de marker gebruiken. */}
            <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => ask(false)}
            >
                {t("Ask at the marker")}
            </Button>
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
