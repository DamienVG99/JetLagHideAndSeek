import { useState } from "react";
import { toast } from "react-toastify";

import { Button } from "@/components/ui/button";
import {
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { t } from "@/i18n";
import { sendFeedback } from "@/lib/game";
import { cn } from "@/lib/utils";

const FACES = ["😞", "🙁", "😐", "🙂", "😄"];

/**
 * Feedback aan de beheerder. Met een ronde: "hoe was deze ronde?" (cijfer en
 * tekst); zonder ronde: losse feedback, altijd te sturen.
 */
export const FeedbackDialog = ({
    round,
    close,
}: {
    round: number | null;
    close: () => void;
}) => {
    const [rating, setRating] = useState<number | null>(null);
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const canSend = round === null ? text.trim() !== "" : rating !== null;
    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    {round === null
                        ? t("Feedback")
                        : t("How was round {round}?", { round })}
                </DialogTitle>
                <DialogDescription>
                    {round === null
                        ? t(
                              "Something not working, or an idea? Tell the organizer.",
                          )
                        : t(
                              "Your feedback goes to the organizer, not to the other players.",
                          )}
                </DialogDescription>
            </DialogHeader>
            <form
                className="flex flex-col gap-3"
                onSubmit={async (e) => {
                    e.preventDefault();
                    if (!canSend || busy) return;
                    setBusy(true);
                    const ok = await sendFeedback({
                        round,
                        rating,
                        text: text.trim(),
                    });
                    setBusy(false);
                    if (ok) {
                        toast.success(t("Thanks for your feedback!"));
                        close();
                    }
                }}
            >
                <div
                    className="flex justify-between gap-1"
                    role="radiogroup"
                    aria-label={t("Rating")}
                >
                    {FACES.map((face, i) => (
                        <button
                            key={face}
                            type="button"
                            role="radio"
                            aria-checked={rating === i + 1}
                            aria-label={`${i + 1}/5`}
                            className={cn(
                                "flex-1 rounded-md border py-2 text-2xl",
                                rating === i + 1
                                    ? "border-primary bg-primary/10"
                                    : "opacity-70",
                            )}
                            onClick={() =>
                                setRating(rating === i + 1 ? null : i + 1)
                            }
                        >
                            {face}
                        </button>
                    ))}
                </div>
                <textarea
                    className="min-h-24 rounded-md border border-input bg-background p-2 text-sm"
                    maxLength={2000}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={
                        round === null
                            ? t("Your feedback")
                            : t(
                                  "What went well, what could be better? (optional)",
                              )
                    }
                />
                <Button type="submit" disabled={!canSend || busy}>
                    {t("Send")}
                </Button>
            </form>
        </>
    );
};
