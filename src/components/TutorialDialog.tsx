import { useStore } from "@nanostores/react";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { t } from "@/i18n";
import { gameState, isHost } from "@/lib/game-core";
import {
    closeTutorial,
    markTutorialDone,
    openTutorialMenu,
    showTutorial,
    startTutorial,
    tutorialDone,
    tutorialMenu,
    tutorialOpen,
    tutorialRun,
} from "@/lib/tutorial";
import {
    topics,
    type TutorialRole,
    type TutorialStep,
    type TutorialTopic,
} from "@/lib/tutorial-topics";
import { cn } from "@/lib/utils";

type Page = TutorialTopic["page"];

const currentPage = (): Page => {
    const path = window.location.pathname.replace(/\/$/, "");
    if (path.endsWith("/admin")) return "admin";
    if (path.endsWith("/planner")) return "planner";
    return "map";
};

const base = () => import.meta.env.BASE_URL.replace(/\/$/, "");

const pageHref = (topic: TutorialTopic) =>
    `${base()}${topic.page === "map" ? "/" : `/${topic.page}`}?tutorial=${topic.id}`;

const findTarget = (step: TutorialStep): HTMLElement | null => {
    const selector = step.target
        ? `[data-tutorial-id="${step.target}"]`
        : step.selector;
    if (!selector) return null;
    return document.querySelector<HTMLElement>(selector);
};

/** Welke rol heeft deze speler nu: bepaalt welke onderwerpen bovenaan staan. */
const useRoles = (page: Page): { roles: TutorialRole[]; seeker: boolean } => {
    const game = useStore(gameState);
    const host = useStore(isHost);
    return useMemo(() => {
        const roles: TutorialRole[] = [];
        if (page !== "map") roles.push("admin");
        if (game?.status === "playing" || game?.status === "lobby") {
            if (host) roles.push("host");
            if (game.role === "hider") roles.push("hider");
            if (game.role === "seeker") roles.push("seeker");
        }
        return {
            roles,
            seeker: game?.status === "playing" && game.role === "seeker",
        };
    }, [game, host, page]);
};

const TopicList = () => {
    const done = useStore(tutorialDone);
    const page = currentPage();
    const { roles, seeker } = useRoles(page);
    const all = topics().filter((topic) => !(topic.hiderOnly && seeker));

    const forYou = (topic: TutorialTopic) =>
        topic.roles.length === 0 ||
        topic.roles.some((role) => roles.includes(role));
    const recommended = all.filter(forYou);
    const others = all.filter((topic) => !forYou(topic));
    // Zonder spel of beheer: alles in de volgorde van de lijst.
    const groups =
        roles.length === 0
            ? [{ label: "", items: all }]
            : [
                  { label: t("For you"), items: recommended },
                  { label: t("More topics"), items: others },
              ];

    const row = (topic: TutorialTopic) => {
        const body = (
            <>
                <span className="flex flex-col text-left">
                    <span className="font-semibold">{topic.title}</span>
                    <span className="text-xs text-muted-foreground">
                        {topic.summary}
                    </span>
                    {topic.page !== page && (
                        <span className="text-xs text-blue-500">
                            {t("Opens another page")}
                        </span>
                    )}
                </span>
                {done.includes(topic.id) ? (
                    <Check className="h-4 w-4 shrink-0 text-green-500" />
                ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 opacity-50" />
                )}
            </>
        );
        const className =
            "flex w-full items-center justify-between gap-2 rounded-md border p-2 hover:bg-accent";
        return topic.page === page ? (
            <button
                key={topic.id}
                type="button"
                className={className}
                data-testid={`tutorial-topic-${topic.id}`}
                onClick={() => startTutorial(topic.id)}
            >
                {body}
            </button>
        ) : (
            <a
                key={topic.id}
                href={pageHref(topic)}
                className={className}
                data-testid={`tutorial-topic-${topic.id}`}
            >
                {body}
            </a>
        );
    };

    return (
        <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
            {groups.map(
                (group) =>
                    group.items.length > 0 && (
                        <div
                            key={group.label}
                            className="flex flex-col gap-1.5"
                        >
                            {group.label && (
                                <span className="text-xs font-semibold uppercase text-muted-foreground">
                                    {group.label}
                                </span>
                            )}
                            {group.items.map(row)}
                        </div>
                    ),
            )}
        </div>
    );
};

const TutorialMenu = () => {
    const open = useStore(tutorialMenu);
    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next) closeTutorial();
            }}
        >
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{t("Interactive tutorial")}</DialogTitle>
                    <DialogDescription>
                        {t(
                            "Pick a topic. You can stop at any time and come back later.",
                        )}
                    </DialogDescription>
                </DialogHeader>
                <TopicList />
                <Button variant="outline" onClick={closeTutorial}>
                    {t("Close")}
                </Button>
            </DialogContent>
        </Dialog>
    );
};

interface Box {
    left: number;
    top: number;
    width: number;
    height: number;
}

const PADDING = 8;

/** Het kaartje met uitleg, naast het gemarkeerde element. */
const TutorialCard = ({
    topic,
    stepIndex,
}: {
    topic: TutorialTopic;
    stepIndex: number;
}) => {
    const step = topic.steps[stepIndex];
    const last = stepIndex === topic.steps.length - 1;
    const cardRef = useRef<HTMLDivElement>(null);
    const [box, setBox] = useState<Box | null>(null);
    const [cardHeight, setCardHeight] = useState(200);
    const [viewport, setViewport] = useState({
        width: window.innerWidth,
        height: window.innerHeight,
    });

    const go = useCallback(
        (index: number) => {
            tutorialRun.set({ topic: topic.id, step: index });
        },
        [topic.id],
    );
    const next = useCallback(() => {
        if (last) {
            markTutorialDone(topic.id);
            openTutorialMenu();
        } else go(stepIndex + 1);
    }, [go, last, stepIndex, topic.id]);
    const previous = useCallback(() => {
        if (stepIndex > 0) go(stepIndex - 1);
    }, [go, stepIndex]);

    // Welke panelen deze stap open of dicht wil
    useEffect(() => {
        tutorialOpen.set(step.open ?? null);
    }, [step]);
    useEffect(() => () => tutorialOpen.set(null), []);

    // Positie van het gemarkeerde element bijhouden (het kan bewegen)
    useEffect(() => {
        let scrolled = false;
        const update = () => {
            setViewport({
                width: window.innerWidth,
                height: window.innerHeight,
            });
            const element = findTarget(step);
            if (!element) return setBox(null);
            if (!scrolled) {
                scrolled = true;
                element.scrollIntoView?.({ block: "nearest" });
            }
            const rect = element.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) return setBox(null);
            setBox((old) =>
                old &&
                old.left === rect.left &&
                old.top === rect.top &&
                old.width === rect.width &&
                old.height === rect.height
                    ? old
                    : {
                          left: rect.left,
                          top: rect.top,
                          width: rect.width,
                          height: rect.height,
                      },
            );
        };
        update();
        const timer = setInterval(update, 250);
        window.addEventListener("resize", update);
        return () => {
            clearInterval(timer);
            window.removeEventListener("resize", update);
        };
    }, [step]);

    useLayoutEffect(() => {
        if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
    });

    // Een stap met "tik hier": doorgaan zodra de speler het element aantikt
    useEffect(() => {
        if (!step.click) return;
        const onClick = (event: MouseEvent) => {
            const element = findTarget(step);
            if (element && event.target instanceof Node) {
                if (element.contains(event.target)) {
                    setTimeout(next, 350);
                }
            }
        };
        document.addEventListener("click", onClick, true);
        return () => document.removeEventListener("click", onClick, true);
    }, [step, next]);

    // Toetsenbord (niet tijdens het typen)
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null;
            if (
                target &&
                (target.tagName === "INPUT" ||
                    target.tagName === "TEXTAREA" ||
                    target.tagName === "SELECT" ||
                    target.isContentEditable)
            )
                return;
            if (event.key === "ArrowRight") next();
            else if (event.key === "ArrowLeft") previous();
            else if (event.key === "Escape") closeTutorial();
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [next, previous]);

    const margin = 12;
    const width = Math.min(420, viewport.width - margin * 2);
    let left = (viewport.width - width) / 2;
    let top = (viewport.height - cardHeight) / 2;
    if (box && step.position !== "center") {
        const below = box.top + box.height + PADDING + margin;
        const above = box.top - PADDING - margin - cardHeight;
        const fitsBelow = below + cardHeight <= viewport.height - margin;
        const fitsAbove = above >= margin;
        const wantTop = step.position === "top";
        if ((wantTop && fitsAbove) || (!wantTop && !fitsBelow && fitsAbove)) {
            top = above;
        } else if (fitsBelow) {
            top = below;
        } else {
            // Het element is te groot: het kaartje onderaan het scherm
            top = viewport.height - cardHeight - margin;
        }
        left = Math.max(
            margin,
            Math.min(
                viewport.width - width - margin,
                box.left + box.width / 2 - width / 2,
            ),
        );
    }
    top = Math.max(margin, top);

    // Alle tikken op het kaartje blijven hier, zodat een open venster
    // (bijvoorbeeld het spelvenster) niet dichtgaat.
    const stop = (event: { stopPropagation: () => void }) =>
        event.stopPropagation();

    return (
        <>
            <div className="pointer-events-none fixed inset-0 z-[10000]">
                {box ? (
                    <div
                        className="tutorial-highlight-pulse absolute rounded-xl border-[3px] border-blue-500 transition-all duration-300"
                        style={{
                            left: box.left - PADDING,
                            top: box.top - PADDING,
                            width: box.width + PADDING * 2,
                            height: box.height + PADDING * 2,
                        }}
                    />
                ) : (
                    <div className="absolute inset-0 bg-black/50" />
                )}
            </div>
            <div
                ref={cardRef}
                role="dialog"
                aria-label={step.title}
                data-testid="tutorial-card"
                className="fixed z-[10001] flex flex-col gap-3 rounded-lg border bg-background p-4 text-foreground shadow-xl"
                style={{
                    left,
                    top,
                    width,
                    maxHeight: viewport.height - margin * 2,
                    overflowY: "auto",
                    pointerEvents: "auto",
                    transition: "left 0.25s, top 0.25s",
                }}
                onPointerDown={stop}
                onMouseDown={stop}
                onTouchStart={stop}
                onClick={stop}
            >
                <div className="flex items-start justify-between gap-2">
                    <div>
                        <div className="text-xs text-muted-foreground">
                            {topic.title}
                        </div>
                        <h2 className="text-lg font-bold leading-tight">
                            {step.title}
                        </h2>
                    </div>
                    <button
                        type="button"
                        aria-label={t("Stop tutorial")}
                        data-testid="tutorial-stop"
                        className="rounded p-1 opacity-70 hover:opacity-100"
                        onClick={closeTutorial}
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
                <div className="flex flex-col gap-2 text-sm leading-relaxed">
                    {step.body.map((paragraph) => (
                        <p key={paragraph}>{paragraph}</p>
                    ))}
                    {step.bullets && (
                        <ul className="list-disc space-y-1 pl-5">
                            {step.bullets.map((bullet) => (
                                <li key={bullet}>{bullet}</li>
                            ))}
                        </ul>
                    )}
                    {step.click && box && (
                        <p className="rounded bg-blue-500/10 p-2 font-medium">
                            {t("Your turn: tap the highlighted button.")}
                        </p>
                    )}
                </div>
                <div className="flex gap-1">
                    {topic.steps.map((_, index) => (
                        <div
                            key={index}
                            className={cn(
                                "h-1.5 flex-1 rounded-full",
                                index <= stepIndex
                                    ? "bg-blue-500"
                                    : "bg-gray-300",
                            )}
                        />
                    ))}
                </div>
                <div className="flex items-center justify-between gap-2">
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={openTutorialMenu}
                    >
                        {t("All topics")}
                    </Button>
                    <span className="text-xs text-muted-foreground">
                        {stepIndex + 1} / {topic.steps.length}
                    </span>
                    <div className="flex gap-1">
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={stepIndex === 0}
                            onClick={previous}
                            aria-label={t("Previous")}
                        >
                            <ChevronLeft className="h-4 w-4" />
                        </Button>
                        <Button
                            size="sm"
                            onClick={next}
                            data-testid="tutorial-next"
                        >
                            {last
                                ? t("Finish")
                                : step.click && box
                                  ? t("Skip")
                                  : t("Next")}
                        </Button>
                    </div>
                </div>
            </div>
        </>
    );
};

export const TutorialDialog = () => {
    const run = useStore(tutorialRun);
    const [pending, setPending] = useState<string | null>(null);

    // Eerste bezoek: het menu aanbieden (niet voor wie een uitnodiging opent)
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const wanted = params.get("tutorial");
        if (wanted) {
            params.delete("tutorial");
            const rest = params.toString();
            window.history.replaceState(
                null,
                "",
                window.location.pathname + (rest ? `?${rest}` : ""),
            );
            setPending(wanted);
            return;
        }
        if (
            currentPage() === "map" &&
            showTutorial.get() &&
            !params.has("game") &&
            !params.has("mode")
        ) {
            openTutorialMenu();
        }
    }, []);

    // Een onderwerp op een andere pagina starten zodra die pagina klaar is
    // (op /admin en /planner pas na het inloggen).
    useEffect(() => {
        if (!pending) return;
        const topic = topics().find((candidate) => candidate.id === pending);
        if (!topic || topic.page !== currentPage()) {
            setPending(null);
            return;
        }
        const started = Date.now();
        const timer = setInterval(() => {
            const ready =
                !topic.ready || document.querySelector(topic.ready) !== null;
            if (ready) {
                clearInterval(timer);
                setPending(null);
                startTutorial(topic.id);
            } else if (Date.now() - started > 120_000) {
                clearInterval(timer);
                setPending(null);
            }
        }, 400);
        return () => clearInterval(timer);
    }, [pending]);

    const topic = run ? topics().find((item) => item.id === run.topic) : null;
    return (
        <>
            <TutorialMenu />
            {run && topic && topic.steps[run.step] && (
                <TutorialCard topic={topic} stepIndex={run.step} />
            )}
        </>
    );
};
