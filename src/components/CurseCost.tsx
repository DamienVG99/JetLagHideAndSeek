// Casting costs van curses: kiezen bij het spelen, bewijs sturen, en tonen.
import { useEffect, useState } from "react";
import { toast } from "react-toastify";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cardCount, t } from "@/i18n";
import {
    type CastingCost,
    type CurseCost,
    curseShownAt,
    curseWithoutEffect,
    fetchPhoto,
    type GameCard,
    type GameCurse,
    type GameRound,
    type GameState,
    NO_EFFECT_SHOWN_MS,
    type ProofKind,
    sendAction,
    uploadCurseProof,
} from "@/lib/game";
import { MAX_VIDEO_BYTES, shrinkPhoto } from "@/lib/photo";
import { cn } from "@/lib/utils";

const TYPE_LABEL: Record<string, string> = {
    "time-bonus": t("time bonus"),
    powerup: t("powerup"),
    curse: t("curse"),
};

const proofText = (proof: ProofKind | undefined) =>
    proof === "photo"
        ? t("a photo as proof")
        : proof === "video"
          ? t("a video as proof")
          : proof === "photo-or-video"
            ? t("a photo or video as proof")
            : t("no proof, just confirm it");

/** Afstand leesbaar: onder 1 km in meters. */
export const formatDistance = (km: number) =>
    km < 1 ? `${Math.round(km * 1000)} m` : `${Math.round(km * 100) / 100} km`;

type Condition = {
    text?: string;
    minDistanceKm?: number;
    maxDistanceKm?: number;
};

/**
 * De voorwaarde voor de zoekers in woorden: de eigen tekst van de beheerder
 * (met `{distance}` ingevuld) en anders een standaardzin per afstand.
 */
export const conditionText = (cost: Condition, forHiders: boolean) => {
    const distanceKm = cost.maxDistanceKm ?? cost.minDistanceKm;
    const parts: string[] = [];
    if (cost.text) {
        parts.push(
            cost.text.replace(/\{distance\}/g, () =>
                distanceKm === undefined ? "?" : formatDistance(distanceKm),
            ),
        );
    }
    const inText = !!cost.text?.includes("{distance}");
    if (
        cost.minDistanceKm !== undefined &&
        (!inText || cost.maxDistanceKm !== undefined)
    ) {
        parts.push(
            forHiders
                ? t("The seekers must be at least {distance} away from you.", {
                      distance: formatDistance(cost.minDistanceKm),
                  })
                : t(
                      "The seekers must be at least {distance} away from the hiders.",
                      {
                          distance: formatDistance(cost.minDistanceKm),
                      },
                  ),
        );
    }
    if (cost.maxDistanceKm !== undefined && !inText) {
        parts.push(
            t("The seekers must be within {distance}, as the condition says.", {
                distance: formatDistance(cost.maxDistanceKm),
            }),
        );
    }
    if (!parts.length) {
        return forHiders
            ? t("Condition: the seekers must meet the condition on the card.")
            : t("The hiders say the seekers meet the condition.");
    }
    return t("Condition for the seekers: {condition}", {
        condition: parts.join(" "),
    });
};

/** Uitleg over de casting cost, voor de verstoppers bij het spelen. */
export const castingCostText = (cost: CastingCost) => {
    switch (cost.kind) {
        case "discard-cards":
            return cost.cardType
                ? t("Casting cost: discard {cards} (type: {type}).", {
                      cards: cardCount(cost.count),
                      type: TYPE_LABEL[cost.cardType] ?? cost.cardType,
                  })
                : t("Casting cost: discard {cards}.", {
                      cards: cardCount(cost.count),
                  });
        case "discard-hand":
            return cost.except
                ? t(
                      "Casting cost: discard everything in your hand except {type}.",
                      { type: TYPE_LABEL[cost.except] ?? cost.except },
                  )
                : t("Casting cost: discard your whole hand.");
        case "discard-bonus-minutes":
            return t(
                "Casting cost: discard time bonuses worth at least {minutes} minutes.",
                { minutes: cost.minutes },
            );
        case "discard-random":
            return t(
                "Casting cost: {cards} from your hand are discarded at random.",
                { cards: cardCount(cost.count) },
            );
        case "reduce-hand":
            return t(
                "Casting cost: your hand limit goes down by {n} for the rest of the round.",
                { n: cost.by },
            );
        case "questions-answered":
            return t(
                "Casting cost: at least {n} questions must have been answered this round.",
                { n: cost.min },
            );
        case "task":
            return t(
                "Casting cost: do the task on the card and send {proof}. The curse starts after that.",
                { proof: proofText(cost.proof) },
            );
        case "dice":
            return t(
                "Casting cost: roll a die with {sides} sides on video. On an {parity} number the curse has no effect. The curse starts after you sent the video.",
                {
                    sides: cost.sides,
                    parity: cost.noEffect === "even" ? t("even") : t("odd"),
                },
            );
        case "seekers-condition":
            return conditionText(cost, true);
    }
};

/** Kiezen en bevestigen van de casting cost bij het spelen van een curse. */
export const useCastingCost = (
    card: GameCard,
    others: GameCard[],
    alreadyDiscarding: string[],
) => {
    const cost = card.type === "curse" ? (card.castingCost ?? null) : null;
    const [picked, setPicked] = useState<string[]>([]);
    const [confirmed, setConfirmed] = useState(false);
    const eligible =
        cost?.kind === "discard-cards"
            ? others.filter(
                  (c) =>
                      !alreadyDiscarding.includes(c.instance) &&
                      (!cost.cardType || c.type === cost.cardType),
              )
            : [];
    // Tijdbonussen met samen genoeg minuten weggooien.
    const bonusEligible =
        cost?.kind === "discard-bonus-minutes"
            ? others.filter(
                  (c) =>
                      !alreadyDiscarding.includes(c.instance) &&
                      c.bonusMinutes !== undefined,
              )
            : [];
    const bonusPicked =
        cost?.kind === "discard-bonus-minutes"
            ? picked.filter((p) => bonusEligible.some((c) => c.instance === p))
            : [];
    const bonusTotal = bonusPicked.reduce(
        (sum, p) =>
            sum +
            (bonusEligible.find((c) => c.instance === p)?.bonusMinutes ?? 0),
        0,
    );
    const castingDiscard =
        cost?.kind === "discard-cards"
            ? picked.filter((p) => eligible.some((c) => c.instance === p))
            : cost?.kind === "discard-bonus-minutes"
              ? bonusPicked
              : [];
    const blocked =
        cost?.kind === "discard-cards" && eligible.length < cost.count
            ? t("You do not have the cards for the casting cost.")
            : cost?.kind === "discard-bonus-minutes" &&
                bonusEligible.reduce((n, c) => n + (c.bonusMinutes ?? 0), 0) <
                    cost.minutes
              ? t("You do not have the cards for the casting cost.")
              : cost?.kind === "discard-random" &&
                  others.length - alreadyDiscarding.length < cost.count
                ? t("You do not have the cards for the casting cost.")
                : null;
    const ready =
        !cost ||
        (cost.kind === "discard-cards"
            ? castingDiscard.length === cost.count
            : cost.kind === "discard-bonus-minutes"
              ? bonusTotal >= cost.minutes
              : cost.kind === "seekers-condition"
                ? confirmed
                : true);

    const view = cost && (
        <div className="flex flex-col gap-1 rounded-md border border-purple-500/50 p-2 text-sm">
            <p>{castingCostText(cost)}</p>
            {cost.kind === "discard-cards" &&
                !blocked &&
                eligible.map((c) => (
                    <button
                        key={c.instance}
                        type="button"
                        className={cn(
                            "rounded-md border p-2 text-left",
                            picked.includes(c.instance) &&
                                "border-green-500 bg-green-500/10",
                        )}
                        onClick={() =>
                            setPicked((current) =>
                                current.includes(c.instance)
                                    ? current.filter((x) => x !== c.instance)
                                    : [...current, c.instance].slice(
                                          -cost.count,
                                      ),
                            )
                        }
                    >
                        {c.title}
                    </button>
                ))}
            {cost.kind === "discard-bonus-minutes" &&
                !blocked &&
                bonusEligible.map((c) => (
                    <button
                        key={c.instance}
                        type="button"
                        className={cn(
                            "rounded-md border p-2 text-left",
                            picked.includes(c.instance) &&
                                "border-green-500 bg-green-500/10",
                        )}
                        onClick={() =>
                            setPicked((current) =>
                                current.includes(c.instance)
                                    ? current.filter((x) => x !== c.instance)
                                    : [...current, c.instance],
                            )
                        }
                    >
                        {c.title} (+{c.bonusMinutes} min)
                    </button>
                ))}
            {cost.kind === "discard-bonus-minutes" && !blocked && (
                <p className="text-xs">
                    {bonusTotal}/{cost.minutes} min
                </p>
            )}
            {cost.kind === "seekers-condition" && (
                <label className="flex items-center gap-2">
                    <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    {t("The condition is met right now")}
                </label>
            )}
        </div>
    );
    return { blocked, ready, castingDiscard, confirmed, view };
};

/** Foto of video van de casting cost, voor iedereen in het spel. */
export const ProofMedia = ({
    file,
}: {
    file: NonNullable<CurseCost["file"]>;
}) => {
    const [url, setUrl] = useState<string | null | "gone">(null);
    useEffect(() => {
        let cancelled = false;
        fetchPhoto(file.id)
            .then((u) => !cancelled && setUrl(u))
            .catch(() => !cancelled && setUrl("gone"));
        return () => {
            cancelled = true;
        };
    }, [file.id]);
    if (url === "gone") {
        return (
            <p className="text-xs text-muted-foreground">
                {t("This proof has been removed.")}
            </p>
        );
    }
    if (!url) return <p className="text-xs">{t("Loading…")}</p>;
    return file.type.startsWith("video/") ? (
        <video src={url} controls playsInline className="w-full rounded-md" />
    ) : (
        <img src={url} alt="" className="w-full rounded-md" />
    );
};

/** Wat de casting cost van een lopende curse was (voor iedereen zichtbaar). */
export const CurseCostInfo = ({ curse }: { curse: GameCurse }) => {
    const cost = curse.cost;
    if (!cost) return null;
    return (
        <>
            {cost.kind === "seekers-condition" && (
                <p className="text-xs">{conditionText(cost, false)}</p>
            )}
            {cost.kind === "dice" && cost.roll !== undefined && (
                <p className="text-xs">{t("Rolled: {n}", { n: cost.roll })}</p>
            )}
            {cost.file && <ProofMedia file={cost.file} />}
        </>
    );
};

/** Zoekers: bewijs sturen dat de opdracht van een curse klaar is. */
export const ClaimProofButton = ({
    curse,
    proof,
}: {
    curse: GameCurse;
    proof: ProofKind;
}) => {
    const [busy, setBusy] = useState(false);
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
            await uploadCurseProof(curse.id, blob, undefined, true);
        } catch {
            toast.error(t("This file could not be prepared. Try another."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <label
            className={cn(
                "flex cursor-pointer items-center justify-center rounded-md bg-primary px-3 py-1 text-sm text-primary-foreground",
                busy && "pointer-events-none opacity-50",
            )}
        >
            {busy
                ? t("Sending…")
                : proof === "video"
                  ? t("We did it: send a video")
                  : proof === "photo"
                    ? t("We did it: send a photo")
                    : t("We did it: send a photo or video")}
            <input
                type="file"
                accept={
                    proof === "video"
                        ? "video/*"
                        : proof === "photo"
                          ? "image/*"
                          : "image/*,video/*"
                }
                capture={proof === "photo-or-video" ? undefined : "environment"}
                className="hidden"
                disabled={busy}
                onChange={(e) => {
                    pick(e.target.files?.[0]);
                    e.target.value = "";
                }}
            />
        </label>
    );
};

/** Verstoppers: bewijs (en de worp) sturen voor een curse die nog niet ingaat. */
const ProofForm = ({ curse, cost }: { curse: GameCurse; cost: CurseCost }) => {
    const [busy, setBusy] = useState(false);
    const [roll, setRoll] = useState("");
    const dice = cost.kind === "dice";
    const rollNumber = Number(roll);
    const rollOk =
        !dice ||
        (Number.isInteger(rollNumber) &&
            rollNumber >= 1 &&
            rollNumber <= (cost.sides ?? 6));
    const proof = cost.proof ?? "none";

    const pick = async (file: File | undefined) => {
        if (!file || !rollOk) return;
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
            await uploadCurseProof(
                curse.id,
                blob,
                dice ? rollNumber : undefined,
            );
        } catch {
            toast.error(t("This file could not be prepared. Try another."));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="flex flex-col gap-1 pt-1 text-xs">
            <p>
                {dice
                    ? t(
                          "Roll the die on video and send the video with the number you rolled.",
                      )
                    : proof === "none"
                      ? t("Do the task, then confirm it.")
                      : t("Do the task and send {proof}.", {
                            proof: proofText(proof),
                        })}
            </p>
            {dice && (
                <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={cost.sides}
                    placeholder={t("What did you roll?")}
                    value={roll}
                    onChange={(e) => setRoll(e.target.value)}
                />
            )}
            {proof === "none" ? (
                <Button
                    size="sm"
                    onClick={() =>
                        sendAction({ type: "curse-pay", curseId: curse.id })
                    }
                >
                    {t("The task is done")}
                </Button>
            ) : (
                <label
                    className={cn(
                        "flex cursor-pointer items-center justify-center rounded-md bg-primary px-3 py-2 text-primary-foreground",
                        (busy || !rollOk) && "pointer-events-none opacity-50",
                    )}
                >
                    {busy
                        ? t("Sending…")
                        : proof === "video"
                          ? t("Record or choose a video")
                          : proof === "photo"
                            ? t("Take or choose a photo")
                            : t("Take a photo or video")}
                    <input
                        type="file"
                        accept={
                            proof === "video"
                                ? "video/*"
                                : proof === "photo"
                                  ? "image/*"
                                  : "image/*,video/*"
                        }
                        capture={
                            proof === "photo-or-video"
                                ? undefined
                                : "environment"
                        }
                        className="hidden"
                        disabled={busy || !rollOk}
                        onChange={(e) => {
                            pick(e.target.files?.[0]);
                            e.target.value = "";
                        }}
                    />
                </label>
            )}
        </div>
    );
};

/** Curses die nog op de casting cost wachten (opdracht of dobbelsteen). */
export const PendingCurses = ({
    game,
    round,
    now,
}: {
    game: GameState;
    round: GameRound;
    now: number;
}) => {
    const pending = round.curses.filter((c) => c.cost?.pending);
    // Curses zonder effect (ook als de dobbelsteen hem redde): 5 minuten
    // zichtbaar, de zoekers kunnen dan ook de video controleren.
    const noEffect = round.curses.filter(
        (c) =>
            curseWithoutEffect(c) && now - curseShownAt(c) < NO_EFFECT_SHOWN_MS,
    );
    if (round.endedAt !== null || (!pending.length && !noEffect.length)) {
        return null;
    }
    const hider = game.role === "hider";
    return (
        <div className="flex flex-col gap-1">
            {noEffect.map((curse) => (
                <details
                    open
                    key={curse.id}
                    className="rounded border border-purple-500/50 px-2 py-1"
                >
                    <summary className="text-xs">
                        {curse.cost?.roll !== undefined
                            ? t("Curse: {title} has no effect (rolled {n})", {
                                  title: curse.card.title,
                                  n: curse.cost.roll,
                              })
                            : t("Curse: {title} has no lasting effect", {
                                  title: curse.card.title,
                              })}
                    </summary>
                    {curse.card.text && (
                        <p className="whitespace-pre-line text-xs">
                            {curse.card.text}
                        </p>
                    )}
                    {curse.cost?.file && <ProofMedia file={curse.cost.file} />}
                </details>
            ))}
            {pending.map((curse) => (
                <div
                    key={curse.id}
                    className="rounded border border-purple-500/50 px-2 py-1"
                >
                    <span className="font-semibold">
                        {t("Curse:")} {curse.card.title}
                    </span>
                    <p className="text-xs">
                        {hider
                            ? t(
                                  "It starts when you have paid the casting cost.",
                              )
                            : t(
                                  "The hiders are paying the casting cost. The curse starts after that.",
                              )}
                    </p>
                    {hider && curse.cost && (
                        <ProofForm curse={curse} cost={curse.cost} />
                    )}
                </div>
            ))}
        </div>
    );
};
