import { useStore } from "@nanostores/react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { toast } from "react-toastify";

import { GameGuideButton } from "@/components/GameGuide";
import { GroupBlock } from "@/components/GroupStanding";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { RawInput } from "@/components/ui/input";
import { t } from "@/i18n";
import {
    type ContentSummary,
    createGame,
    disableNotifications,
    enableNotifications,
    fetchContentSummary,
    gameConnection,
    gameSession,
    gameState,
    isHost,
    joinGame,
    leaveGame,
    me,
    notificationsOn,
    resumeGame,
    sendAction,
    shareLink,
} from "@/lib/game";
import type { VehicleMode } from "@/lib/game-types";
import { isStandalone, openInstall } from "@/lib/install";
import { cn } from "@/lib/utils";

const NAME_KEY = "gamePlayerName";

/** Knop + venster voor samen spelen: spel maken/meedoen, teams en lobby. */
export const GameButton = () => {
    const [open, setOpen] = useState(false);
    const session = useStore(gameSession);
    const connection = useStore(gameConnection);
    const [inviteCode, setInviteCode] = useState("");
    // De sessie komt uit localStorage: pas na het mounten tonen, anders
    // verschilt de server-HTML van de client (hydration mismatch).
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
        resumeGame();
        // Uitnodigingslink: ?game=CODE
        const params = new URLSearchParams(window.location.search);
        const code = params.get("game");
        if (code) {
            setInviteCode(code);
            if (gameSession.get()?.code !== code.toUpperCase()) setOpen(true);
            params.delete("game");
            const rest = params.toString();
            window.history.replaceState(
                null,
                "",
                window.location.pathname + (rest ? `?${rest}` : ""),
            );
        }
    }, []);

    return (
        <>
            <Button
                className="shadow-md gap-2"
                data-tutorial-id="game-button"
                onClick={() => setOpen(true)}
                title={t("Play together on multiple phones")}
            >
                {t("Game")}
                {mounted && session && (
                    <span
                        className={cn(
                            "inline-block h-2 w-2 rounded-full",
                            connection === "connected"
                                ? "bg-green-500"
                                : connection === "connecting"
                                  ? "bg-yellow-500"
                                  : "bg-red-500",
                        )}
                    />
                )}
            </Button>
            {/* Alleen renderen als hij open is: geen dialoog bij server-rendering */}
            {open && (
                <Dialog open={open} onOpenChange={setOpen}>
                    <DialogContent className="max-h-[90vh] overflow-y-auto">
                        {session ? (
                            <Lobby />
                        ) : (
                            <Join initialCode={inviteCode} />
                        )}
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
};

const Join = ({ initialCode }: { initialCode: string }) => {
    const [name, setName] = useState(
        () => localStorage.getItem(NAME_KEY) ?? "",
    );
    const [code, setCode] = useState(initialCode);
    const [groupCode, setGroupCode] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => setCode(initialCode), [initialCode]);

    const run = async (fn: () => Promise<void>) => {
        if (!name.trim()) return toast.error(t("Enter your name first"));
        localStorage.setItem(NAME_KEY, name.trim());
        setBusy(true);
        try {
            await fn();
        } catch (error: any) {
            toast.error(
                error?.message ? error.message : t("Something went wrong"),
            );
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <DialogHeader>
                <DialogTitle>{t("Play together")}</DialogTitle>
                <DialogDescription>
                    {t(
                        "Everyone on their own phone. Several phones can be one team.",
                    )}
                </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-4">
                <label className="flex flex-col gap-1 text-sm">
                    {t("Your name")}
                    <RawInput
                        value={name}
                        maxLength={40}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={t("Name")}
                    />
                </label>
                <div
                    className="flex flex-col gap-2 rounded-md border p-3"
                    data-tutorial-id="game-join"
                >
                    <span className="text-sm">{t("Join a game")}</span>
                    <div className="flex gap-2">
                        <RawInput
                            value={code}
                            onChange={(e) =>
                                setCode(e.target.value.toUpperCase())
                            }
                            placeholder={t("CODE")}
                            className="font-mono uppercase tracking-widest"
                            maxLength={8}
                        />
                        <Button
                            disabled={busy || code.trim().length < 4}
                            onClick={() => run(() => joinGame(code, name))}
                        >
                            {t("Join")}
                        </Button>
                    </div>
                </div>
                <label className="flex flex-col gap-1 text-sm">
                    {t("Play group code (optional)")}
                    <RawInput
                        value={groupCode}
                        onChange={(e) =>
                            setGroupCode(e.target.value.toUpperCase())
                        }
                        placeholder={t("CODE")}
                        className="font-mono uppercase tracking-widest"
                        maxLength={8}
                    />
                </label>
                <Button
                    variant="secondary"
                    disabled={busy}
                    data-tutorial-id="game-create"
                    onClick={() => run(() => createGame(name, groupCode))}
                >
                    {t("Create new game")}
                </Button>
                <GameGuideButton
                    variant="outline"
                    size="default"
                    label={t("How does playing together work?")}
                />
            </div>
        </>
    );
};

const Lobby = () => {
    const game = useStore(gameState);
    const self = useStore(me);
    const host = useStore(isHost);
    const connection = useStore(gameConnection);
    const [teamName, setTeamName] = useState("");
    const [qr, setQr] = useState("");

    const code = game?.code;
    useEffect(() => {
        if (!code) return;
        QRCode.toDataURL(shareLink(code), { margin: 1, width: 192 })
            .then(setQr)
            .catch(() => setQr(""));
    }, [code]);

    if (!game || !self) {
        return (
            <DialogHeader>
                <DialogTitle>{t("Connecting…")}</DialogTitle>
                <Button variant="outline" onClick={leaveGame}>
                    {t("Leave game")}
                </Button>
            </DialogHeader>
        );
    }

    const inLobby = game.status === "lobby";
    const unassigned = game.players.filter((p) => p.teamId === null);

    return (
        <>
            <DialogHeader>
                <DialogTitle className="flex items-center justify-between gap-2">
                    <span>
                        {t("Game")}{" "}
                        <span className="font-mono tracking-widest">
                            {game.code}
                        </span>
                    </span>
                    <span className="text-xs font-normal text-muted-foreground">
                        {connection === "connected"
                            ? "live"
                            : connection === "connecting"
                              ? "connecting…"
                              : "offline"}
                    </span>
                </DialogTitle>
                <DialogDescription>
                    {inLobby
                        ? t(
                              "Lobby: pick teams. The game leader picks the play area on the map and starts the game.",
                          )
                        : t(
                              "The game is running. Questions are shared live with everyone.",
                          )}
                </DialogDescription>
            </DialogHeader>

            <GameGuideButton
                variant="outline"
                size="default"
                label={t("How does playing together work?")}
            />

            {inLobby && (
                <div
                    className="flex items-center gap-3"
                    data-tutorial-id="lobby-invite"
                >
                    {qr && (
                        <img
                            src={qr}
                            alt={t("QR code to join")}
                            className="h-28 w-28 rounded bg-white"
                        />
                    )}
                    <div className="flex flex-col gap-2 text-sm">
                        <span>{t("Scan, or share the link:")}</span>
                        <Button
                            variant="outline"
                            onClick={async () => {
                                const link = shareLink(game.code);
                                if (navigator.share) {
                                    await navigator
                                        .share({ url: link })
                                        .catch(() => {});
                                } else {
                                    await navigator.clipboard.writeText(link);
                                    toast.success(t("Link copied"));
                                }
                            }}
                        >
                            {t("Share invite link")}
                        </Button>
                    </div>
                </div>
            )}

            <div className="flex flex-col gap-3" data-tutorial-id="lobby-teams">
                {game.teams.map((team) => {
                    const members = game.players.filter(
                        (p) => p.teamId === team.id,
                    );
                    const hiders = game.hiderTeamId === team.id;
                    return (
                        <div
                            key={team.id}
                            className={cn(
                                "rounded-md border p-3",
                                hiders && "border-yellow-500",
                            )}
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold">
                                    {team.name}
                                    {hiders && (
                                        <span className="ml-2 text-xs text-yellow-500">
                                            hiders
                                        </span>
                                    )}
                                </span>
                                <div className="flex gap-1">
                                    {inLobby && self.teamId !== team.id && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() =>
                                                sendAction({
                                                    type: "join-team",
                                                    teamId: team.id,
                                                })
                                            }
                                        >
                                            {t("Join")}
                                        </Button>
                                    )}
                                    {inLobby && host && !hiders && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() =>
                                                sendAction({
                                                    type: "set-hider-team",
                                                    teamId: team.id,
                                                })
                                            }
                                        >
                                            {t("Hiders")}
                                        </Button>
                                    )}
                                    {inLobby && host && (
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            title={t("Delete team")}
                                            onClick={() =>
                                                sendAction({
                                                    type: "delete-team",
                                                    teamId: team.id,
                                                })
                                            }
                                        >
                                            ✕
                                        </Button>
                                    )}
                                </div>
                            </div>
                            <PlayerList players={members} />
                        </div>
                    );
                })}

                {unassigned.length > 0 && (
                    <div className="rounded-md border border-dashed p-3">
                        <span className="text-sm text-muted-foreground">
                            {t("Not in a team yet")}
                        </span>
                        <PlayerList players={unassigned} />
                    </div>
                )}

                {inLobby && (
                    <form
                        className="flex gap-2"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (!teamName.trim()) return;
                            sendAction({
                                type: "create-team",
                                name: teamName.trim(),
                            });
                            setTeamName("");
                        }}
                    >
                        <RawInput
                            value={teamName}
                            maxLength={40}
                            onChange={(e) => setTeamName(e.target.value)}
                            placeholder={t("New team name")}
                        />
                        <Button type="submit" variant="outline">
                            {t("Add team")}
                        </Button>
                    </form>
                )}
            </div>

            <GroupBlock />

            <div className="flex flex-wrap justify-between gap-2">
                <NotificationButton />
                <InstallButton />
                <Button
                    variant="ghost"
                    onClick={() => {
                        if (confirm(t("Leave this game on this phone?"))) {
                            leaveGame();
                        }
                    }}
                >
                    {t("Leave game")}
                </Button>
                {host && <GameOptionsBlock />}
                {host && inLobby && <ContentStatus />}
                {host &&
                    (inLobby ? (
                        <Button
                            data-tutorial-id="lobby-start"
                            onClick={() => sendAction({ type: "start" })}
                        >
                            {t("Start game")}
                        </Button>
                    ) : (
                        <Button
                            variant="outline"
                            onClick={() => {
                                if (
                                    confirm(
                                        t(
                                            "Stop the game and go back to the lobby? The current round is lost.",
                                        ),
                                    )
                                ) {
                                    sendAction({ type: "back-to-lobby" });
                                }
                            }}
                        >
                            {t("Back to lobby")}
                        </Button>
                    ))}
            </div>
        </>
    );
};

/** Spelopties (spelleider): posities delen met teamgenoten en berichten. */
const GameOptionsBlock = () => {
    const game = useStore(gameState)!;
    const options = game.options ?? { shareLocations: false, chat: true };
    const toggle = (
        option:
            | "shareLocations"
            | "chat"
            | "thermometerKeepStart"
            | "hidingReach",
        label: string,
    ) => (
        <label className="flex items-center gap-2 text-sm">
            <input
                type="checkbox"
                className="h-4 w-4"
                checked={!!options[option]}
                onChange={(e) =>
                    sendAction({
                        type: "set-option",
                        option,
                        value: e.target.checked,
                    })
                }
            />
            {label}
        </label>
    );
    return (
        <div
            className="flex w-full flex-col gap-1"
            data-tutorial-id="lobby-options"
        >
            {toggle(
                "shareLocations",
                t("Teammates see each other's live location"),
            )}
            {toggle("chat", t("Messages between players"))}
            {game.status === "lobby" &&
                toggle(
                    "thermometerKeepStart",
                    t(
                        "Randomized thermometer: seekers keep their start point (only the distance changes)",
                    ),
                )}
            {game.status === "lobby" &&
                toggle(
                    "hidingReach",
                    t(
                        "Hide by the timetable: you can only lock at a stop you can reach in time",
                    ),
                )}
            {game.status === "lobby" && <StopFilters />}
            {game.status === "lobby" && <VehicleSetting />}
            {game.status === "lobby" && <HidingZoneSetting />}
        </div>
    );
};

/** Voertuigen op de kaart: uit, live uit de realtime-feed of volgens de dienstregeling. */
const VehicleSetting = () => {
    const game = useStore(gameState)!;
    const mode = game.options?.vehicles ?? "off";
    const choices: [VehicleMode, string][] = [
        ["off", t("Off")],
        ["live", t("Live")],
        ["simulated", t("Simulated times")],
    ];
    return (
        <div className="flex flex-col gap-1 pt-1">
            <span className="text-sm">{t("Vehicles on the map")}</span>
            <div className="flex gap-1">
                {choices.map(([value, label]) => (
                    <Button
                        key={value}
                        size="sm"
                        className="flex-1"
                        variant={mode === value ? "default" : "outline"}
                        onClick={() =>
                            sendAction({ type: "set-vehicles", mode: value })
                        }
                    >
                        {label}
                    </Button>
                ))}
            </div>
            <span className="text-xs text-muted-foreground">
                {mode === "live"
                    ? t(
                          "Real positions of trains, buses and trams (Dutch open data).",
                      )
                    : mode === "simulated"
                      ? t(
                            "Vehicles ride straight between stops according to the timetable. Use this when live data is missing.",
                        )
                      : t("No vehicles are shown on the map.")}
            </span>
        </div>
    );
};

/** Welke soorten haltes verstopgebieden zijn (en waar de verstopper vaststaat). */
const STOP_FILTERS: [string, string][] = [
    ["[railway=station]", t("Railway Stations")],
    ["[railway=halt]", t("Railway Halts")],
    ["[railway=stop]", t("Railway Stops")],
    ["[railway=tram_stop]", t("Tram Stops")],
    ["[highway=bus_stop]", t("Bus Stops")],
    ["[railway=station][subway=yes]", t("Subway Stations")],
    ["[amenity=ferry_terminal]", t("Ferry Terminals")],
];
const StopFilters = () => {
    const game = useStore(gameState)!;
    const chosen = game.options?.stopFilters ?? [];
    return (
        <div className="flex flex-col gap-1 pt-1">
            <span className="text-sm">{t("Hiding zones around")}</span>
            <div className="flex flex-wrap gap-1">
                {STOP_FILTERS.map(([filter, label]) => {
                    const on = chosen.includes(filter);
                    return (
                        <Button
                            key={filter}
                            size="sm"
                            variant={on ? "default" : "outline"}
                            onClick={() => {
                                const next = on
                                    ? chosen.filter((f) => f !== filter)
                                    : [...chosen, filter];
                                if (next.length) {
                                    sendAction({
                                        type: "set-stop-filters",
                                        filters: next,
                                    });
                                }
                            }}
                        >
                            {on ? "✓ " : ""}
                            {label}
                        </Button>
                    );
                })}
            </div>
        </div>
    );
};

type ZoneUnit = "meters" | "kilometers" | "miles";
const ZONE_UNITS: [ZoneUnit, string][] = [
    ["meters", t("Meters")],
    ["kilometers", t("Kilometers")],
    ["miles", t("Miles")],
];

/**
 * Straal van het verstopgebied voor dit spel. Leeg = de standaard van de
 * beheerpagina voor de gekozen spelgrootte.
 */
const HidingZoneSetting = () => {
    const game = useStore(gameState)!;
    const chosen = game.options?.hidingZone ?? null;
    const [summary, setSummary] = useState<ContentSummary | null>();
    useEffect(() => {
        fetchContentSummary()
            .then(setSummary)
            .catch(() => setSummary(null));
    }, []);
    const fallback =
        summary === undefined
            ? undefined
            : ((game.size
                  ? summary?.sizes?.find((s) => s.size === game.size)
                        ?.hidingZone
                  : undefined) ??
              summary?.hidingZone ??
              null);
    const [radius, setRadius] = useState(chosen ? String(chosen.radius) : "");
    const [unit, setUnit] = useState<ZoneUnit>(
        chosen?.unit ?? fallback?.unit ?? "meters",
    );
    // Bijwerken als de keuze via de server binnenkomt (of terug naar standaard).
    useEffect(() => {
        setRadius(chosen ? String(chosen.radius) : "");
        if (chosen) setUnit(chosen.unit);
        else if (fallback) setUnit(fallback.unit);
    }, [chosen?.radius, chosen?.unit, fallback?.unit]);

    const save = (nextRadius: string, nextUnit: ZoneUnit) => {
        const value = Number(nextRadius.replace(",", "."));
        if (nextRadius.trim() === "") {
            if (chosen) sendAction({ type: "set-hiding-zone", zone: null });
            return;
        }
        if (!Number.isFinite(value) || value <= 0) {
            toast.warn(t("Enter a radius greater than 0."));
            return;
        }
        if (chosen?.radius === value && chosen.unit === nextUnit) return;
        sendAction({
            type: "set-hiding-zone",
            zone: { radius: value, unit: nextUnit },
        });
    };
    const unitLabel = (u: ZoneUnit) =>
        ZONE_UNITS.find(([id]) => id === u)?.[1] ?? u;

    return (
        <div className="flex flex-col gap-1 pt-1">
            <span className="text-sm">{t("Hiding zone radius")}</span>
            <div className="flex gap-1">
                <RawInput
                    inputMode="decimal"
                    className="flex-1"
                    value={radius}
                    placeholder={
                        fallback
                            ? t("Default: {radius} {unit}", {
                                  radius: fallback.radius,
                                  unit: unitLabel(fallback.unit),
                              })
                            : t("Players set it themselves")
                    }
                    onChange={(e) => setRadius(e.target.value)}
                    onBlur={() => save(radius, unit)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") save(radius, unit);
                    }}
                />
                <select
                    className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                    value={unit}
                    onChange={(e) => {
                        const next = e.target.value as ZoneUnit;
                        setUnit(next);
                        save(radius, next);
                    }}
                >
                    {ZONE_UNITS.map(([id, label]) => (
                        <option key={id} value={id}>
                            {label}
                        </option>
                    ))}
                </select>
            </div>
            <span className="text-xs text-muted-foreground">
                {t(
                    "Leave empty for the default of the chosen game size from the admin page.",
                )}
            </span>
        </div>
    );
};

/** Meldingen op deze telefoon aan/uit (ook als de app op de achtergrond staat). */
const NotificationButton = () => {
    const on = useStore(notificationsOn);
    const [busy, setBusy] = useState(false);
    return (
        <Button
            variant="outline"
            disabled={busy}
            title={t(
                "Get a notification for new questions, answers, curses and timers",
            )}
            onClick={async () => {
                setBusy(true);
                try {
                    if (on) await disableNotifications();
                    else await enableNotifications();
                } finally {
                    setBusy(false);
                }
            }}
        >
            {on ? t("🔔 Notifications on") : t("🔕 Notifications off")}
        </Button>
    );
};

/** Uitleg om de site als app te installeren (verborgen als dat al gebeurd is). */
const InstallButton = () => {
    if (typeof window === "undefined" || isStandalone()) return null;
    return (
        <Button variant="outline" onClick={openInstall}>
            {t("Install as an app")}
        </Button>
    );
};

/** Waarschuwing als de kaarten of regels op de server niet in orde zijn. */
const ContentStatus = () => {
    const [summary, setSummary] = useState<ContentSummary | null>(null);
    useEffect(() => {
        fetchContentSummary()
            .then(setSummary)
            .catch(() => setSummary(null));
    }, []);
    const game = useStore(gameState)!;
    if (!summary) return null;
    if (summary.ok) {
        const sizes = summary.sizes ?? [];
        const expansions = summary.expansions ?? [];
        const disabled = game.disabledExpansions ?? [];
        const deckSize = expansions.length
            ? (summary.baseDeckSize ?? 0) +
              expansions
                  .filter((e) => !disabled.includes(e.id))
                  .reduce((n, e) => n + e.cards, 0)
            : summary.deckSize;
        return (
            <div className="flex w-full flex-col gap-2">
                {sizes.length > 0 && (
                    <div className="flex flex-col gap-1">
                        <span className="text-sm">{t("Game size")}</span>
                        <div className="flex gap-1">
                            {sizes.map(({ size, hidingMinutes }) => (
                                <Button
                                    key={size}
                                    size="sm"
                                    className="flex-1"
                                    variant={
                                        game.size === size
                                            ? "default"
                                            : "outline"
                                    }
                                    onClick={() =>
                                        sendAction({ type: "set-size", size })
                                    }
                                >
                                    {size[0].toUpperCase() + size.slice(1)} ·{" "}
                                    {hidingMinutes} min
                                </Button>
                            ))}
                        </div>
                    </div>
                )}
                {expansions.length > 0 && (
                    <div className="flex flex-col gap-1">
                        <span className="text-sm">{t("Expansions")}</span>
                        <div className="flex flex-wrap gap-1">
                            {expansions.map((expansion) => {
                                const on = !disabled.includes(expansion.id);
                                return (
                                    <Button
                                        key={expansion.id}
                                        size="sm"
                                        variant={on ? "default" : "outline"}
                                        title={`${expansion.cards} cards`}
                                        onClick={() =>
                                            sendAction({
                                                type: "set-expansion",
                                                expansion: expansion.id,
                                                enabled: !on,
                                            })
                                        }
                                    >
                                        {on ? "✓ " : ""}
                                        {expansion.name}
                                    </Button>
                                );
                            })}
                        </div>
                    </div>
                )}
                <p className="text-xs text-muted-foreground">
                    {t("Deck:")} {deckSize} cards
                    {expansions.length > 0 &&
                        " " +
                            t("(base game {n})", {
                                n: summary.baseDeckSize ?? 0,
                            })}
                    .
                </p>
            </div>
        );
    }
    return (
        <div className="w-full rounded-md bg-red-500/10 p-2 text-xs">
            <p className="font-semibold">
                {t("The cards or rules on the server are missing or invalid:")}
            </p>
            <ul className="list-disc pl-4">
                {summary.errors.slice(0, 5).map((error) => (
                    <li key={error}>{error}</li>
                ))}
            </ul>
            <a
                className="underline"
                href={`${import.meta.env.BASE_URL.replace(/\/$/, "")}/admin`}
            >
                {t("Fix this on the admin page")}
            </a>
        </div>
    );
};

const PlayerList = ({
    players,
}: {
    players: { id: string; name: string; teamId: string | null }[];
}) => {
    const game = useStore(gameState)!;
    const session = useStore(gameSession);
    const host = useStore(isHost);
    const inLobby = game.status === "lobby";

    return (
        <ul className="mt-2 flex flex-col gap-1">
            {players.map((player) => (
                <li
                    key={player.id}
                    className="flex items-center justify-between gap-2 text-sm"
                >
                    <span>
                        {player.name}
                        {player.id === session?.playerId && t(" (you)")}
                        {player.id === game.hostId && (
                            <span className="ml-1 text-xs text-muted-foreground">
                                leader
                            </span>
                        )}
                    </span>
                    {host && player.id !== session?.playerId && (
                        <span className="flex gap-1">
                            {inLobby && (
                                <select
                                    className="rounded border bg-background px-1 text-xs"
                                    value={player.teamId ?? ""}
                                    onChange={(e) =>
                                        sendAction({
                                            type: "move-player",
                                            playerId: player.id,
                                            teamId: e.target.value || null,
                                        })
                                    }
                                >
                                    <option value="">{t("No team")}</option>
                                    {game.teams.map((team) => (
                                        <option key={team.id} value={team.id}>
                                            {team.name}
                                        </option>
                                    ))}
                                </select>
                            )}
                            <button
                                className="text-xs underline"
                                onClick={() =>
                                    sendAction({
                                        type: "make-host",
                                        playerId: player.id,
                                    })
                                }
                            >
                                {t("make leader")}
                            </button>
                            <button
                                className="text-xs text-red-500 underline"
                                onClick={() => {
                                    if (
                                        confirm(
                                            t("Remove {0}?", {
                                                0: player.name,
                                            }),
                                        )
                                    ) {
                                        sendAction({
                                            type: "remove-player",
                                            playerId: player.id,
                                        });
                                    }
                                }}
                            >
                                remove
                            </button>
                        </span>
                    )}
                </li>
            ))}
        </ul>
    );
};
