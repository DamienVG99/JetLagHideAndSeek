import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

interface GuideStep {
    title: string;
    intro?: string;
    points: string[];
}

/** Stappen van de uitleg voor het spelgedeelte (geen regelboek-getallen). */
const guideSteps = (): GuideStep[] => [
    {
        title: t("How playing together works"),
        intro: t(
            "Everyone plays on their own phone. The hiders hide, the seekers narrow down where they are by asking questions. The server keeps the rules, so you cannot do things that are not allowed.",
        ),
        points: [
            t("One phone creates the game and becomes the game leader."),
            t("Everyone else joins with the code, the QR code or the link."),
            t("Several phones can be one team."),
            t("Every round one team hides and the other teams seek."),
        ],
    },
    {
        title: t("1. Create or join a game"),
        points: [
            t("Tap “Game” on the map and enter your name."),
            t(
                "Game leader: tap “Create new game” and share the invite link or QR code.",
            ),
            t(
                "Everyone else: scan the QR code, open the link, or enter the code and tap “Join”.",
            ),
            t(
                "If you close the app by accident, open it again: you return to the same game.",
            ),
        ],
    },
    {
        title: t("2. Teams and settings in the lobby"),
        points: [
            t("Everyone picks a team. The game leader can add more teams."),
            t(
                "The game leader picks the play area on the map and sets the options (hiding zone, kinds of stops, chat).",
            ),
            t(
                "Turn on notifications on your phone, so you hear when a question or answer comes in.",
            ),
            t("When all teams are ready, the game leader starts the game."),
        ],
    },
    {
        title: t("3. Hiding"),
        points: [
            t(
                "The hiders get time to travel and hide. The timer is shown at the top.",
            ),
            t(
                "Hiders: lock yourself on a stop with “Lock at nearest stop”. That is your hiding spot; the seekers never see it.",
            ),
            t(
                "Seekers: wait until the hiding time is over. You cannot ask yet.",
            ),
            t("Hiders can end the hiding time early with “Start seeking now”."),
        ],
    },
    {
        title: t("4. Asking questions (seekers)"),
        points: [
            t(
                "Add a question on the map or in the question list: radius, thermometer, tentacles, matching or measuring.",
            ),
            t("Questions are shared live with everyone, also with the hiders."),
            t("Only one question can be open at a time."),
            t(
                "Some curses forbid questions for a while. A banner shows when that is the case.",
            ),
        ],
    },
    {
        title: t("5. Answering and cards (hiders)"),
        points: [
            t(
                "Hiders: tap “Answer”. The app works out the answer from your hiding spot. You can also answer manually.",
            ),
            t(
                "After an answer you draw cards and keep some of them. Choose with “Choose cards”.",
            ),
            t(
                "The hand is only visible to your own team, and has a maximum size.",
            ),
            t(
                "Play cards from “Hand”: for example to refuse a question, copy a card, or put a curse on the seekers.",
            ),
        ],
    },
    {
        title: t("6. Curses"),
        points: [
            t(
                "A played curse appears in the top bar for everyone, with what the seekers have to do.",
            ),
            t(
                "When the seekers have done it, they tap “We did it”. The hiders confirm, or answer “Not yet”.",
            ),
            t("Until then the curse stays active."),
        ],
    },
    {
        title: t("7. Finding the hiders"),
        points: [
            t("Seekers: when you are at the hiding spot, tap “Found them!”."),
            t(
                "Hiders: confirm with “Yes, found”, or tap “Not found” if it is not true.",
            ),
            t("The time the seekers needed is used for the score."),
        ],
    },
    {
        title: t("8. Scores and next round"),
        points: [
            t(
                "After every round you see the result under “Scores”. You can also show the hiding spot on the map.",
            ),
            t(
                "The game leader starts the next round with “Next round”. Then another team hides.",
            ),
            t("“Log” shows everything that happened this round."),
            t(
                "“Chat” is for messages to your own team or to everybody, if the game leader turned it on.",
            ),
        ],
    },
    {
        title: t("Tips and administration"),
        points: [
            t(
                "Keep the app open and allow location access. Your teammates then see you on the map.",
            ),
            t(
                "Lost connection? The dot next to “Game” turns red. The app reconnects by itself.",
            ),
            t(
                "Cards and rules are entered by the administrator on the /admin page of the server. If cards or rules are missing, the lobby tells you.",
            ),
            t(
                "The explanation of the map and questions is in the tutorial under Options.",
            ),
        ],
    },
];

/** Knop + venster met uitleg voor het samen spelen. */
export const GameGuideButton = ({
    className,
    label,
    variant = "ghost",
    size = "sm",
}: {
    className?: string;
    label?: string;
    variant?: "ghost" | "outline" | "secondary";
    size?: "sm" | "default";
}) => {
    const [open, setOpen] = useState(false);
    const [step, setStep] = useState(0);
    const steps = guideSteps();
    const current = steps[step];
    const last = step === steps.length - 1;

    return (
        <>
            <Button
                size={size}
                variant={variant}
                className={className}
                onClick={() => {
                    setStep(0);
                    setOpen(true);
                }}
            >
                {label ?? t("How to play")}
            </Button>
            {open && (
                <Dialog open={open} onOpenChange={setOpen}>
                    <DialogContent className="max-h-[90vh] overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle>{current.title}</DialogTitle>
                            <DialogDescription
                                className={cn(!current.intro && "sr-only")}
                            >
                                {current.intro ?? current.title}
                            </DialogDescription>
                        </DialogHeader>
                        <ul className="list-disc space-y-2 pl-5 text-sm">
                            {current.points.map((point) => (
                                <li key={point}>{point}</li>
                            ))}
                        </ul>
                        <div className="flex gap-1">
                            {steps.map((_, index) => (
                                <div
                                    key={index}
                                    className={cn(
                                        "h-1.5 flex-1 rounded-full",
                                        index <= step
                                            ? "bg-blue-500"
                                            : "bg-gray-300",
                                    )}
                                />
                            ))}
                        </div>
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-muted-foreground">
                                {step + 1} / {steps.length}
                            </span>
                            <div className="flex gap-2">
                                <Button
                                    variant="outline"
                                    disabled={step === 0}
                                    onClick={() => setStep(step - 1)}
                                >
                                    {t("Previous")}
                                </Button>
                                {last ? (
                                    <Button onClick={() => setOpen(false)}>
                                        {t("Close")}
                                    </Button>
                                ) : (
                                    <Button onClick={() => setStep(step + 1)}>
                                        {t("Next")}
                                    </Button>
                                )}
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
};
