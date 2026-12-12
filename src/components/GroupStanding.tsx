import { useStore } from "@nanostores/react";
import { useEffect, useState } from "react";
import { toast } from "react-toastify";

import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { RawInput } from "@/components/ui/input";
import { t, tServer } from "@/i18n";
import {
    createGroup,
    fetchStanding,
    formatDuration,
    gameState,
    type GroupStanding,
    isHost,
    setGameGroup,
} from "@/lib/game";

const fail = (error: any) =>
    toast.error(
        error?.message ? tServer(error.message) : t("Something went wrong"),
    );

/** Eindstand over alle spellen van een speelgroep. */
const StandingDialog = ({
    code,
    close,
}: {
    code: string;
    close: () => void;
}) => {
    const [standing, setStanding] = useState<GroupStanding | null>(null);
    const [view, setView] = useState<"teams" | "players" | "games">("teams");
    // Ververst als er een ronde bijkomt in het lopende spel.
    const rounds = useStore(gameState)?.results.length ?? 0;
    useEffect(() => {
        fetchStanding(code).then(setStanding).catch(fail);
    }, [code, rounds]);

    const table = (
        rows: { key: string; label: string; sub?: string; row: any }[],
    ) => (
        <table className="w-full text-sm">
            <thead>
                <tr className="text-left text-muted-foreground">
                    <th>{t("Team")}</th>
                    <th className="text-right">{t("Rounds")}</th>
                    <th className="text-right">{t("Best")}</th>
                    <th className="text-right">{t("Total")}</th>
                </tr>
            </thead>
            <tbody>
                {rows.map(({ key, label, sub, row }, i) => (
                    <tr key={key}>
                        <td>
                            {i === 0 ? "🏆 " : ""}
                            {label}
                            {sub && (
                                <div className="text-xs text-muted-foreground">
                                    {sub}
                                </div>
                            )}
                        </td>
                        <td className="text-right">{row.rounds}</td>
                        <td className="text-right font-mono">
                            {formatDuration(row.bestMs)}
                        </td>
                        <td className="text-right font-mono">
                            {formatDuration(row.totalMs)}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );

    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    {t("Final standing")}
                    {standing ? `: ${standing.group.name}` : ""}
                </DialogTitle>
                <DialogDescription>
                    {t(
                        "All games in this play group. Teams with the same players count together, even when the team name differs per game.",
                    )}
                </DialogDescription>
            </DialogHeader>
            {standing && (
                <>
                    <div className="flex gap-2">
                        {(["teams", "players", "games"] as const).map((v) => (
                            <Button
                                key={v}
                                size="sm"
                                variant={view === v ? "default" : "outline"}
                                onClick={() => setView(v)}
                            >
                                {v === "teams"
                                    ? t("Teams")
                                    : v === "players"
                                      ? t("Players")
                                      : t("Per game")}
                            </Button>
                        ))}
                    </div>
                    {!standing.games.length && (
                        <p className="text-sm text-muted-foreground">
                            {t("No finished rounds yet.")}
                        </p>
                    )}
                    {view === "teams" &&
                        table(
                            standing.teams.map((team) => ({
                                key: team.members.join("|"),
                                label: team.names.join(" / "),
                                sub: team.members.join(", "),
                                row: team,
                            })),
                        )}
                    {view === "players" &&
                        table(
                            standing.players.map((player) => ({
                                key: player.name,
                                label: player.name,
                                row: player,
                            })),
                        )}
                    {view === "games" &&
                        standing.games.map((game) => (
                            <div key={game.code} className="text-sm">
                                <div className="font-semibold">
                                    {t("Game")}{" "}
                                    <span className="font-mono">
                                        {game.code}
                                    </span>{" "}
                                    ·{" "}
                                    {new Date(
                                        game.startedAt,
                                    ).toLocaleDateString()}
                                </div>
                                {game.results.map((r) => (
                                    <div
                                        key={r.round}
                                        className="flex justify-between"
                                    >
                                        <span>
                                            {t("Round")} {r.round}: {r.teamName}
                                        </span>
                                        <span className="font-mono">
                                            {formatDuration(r.scoreMs)}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        ))}
                    <p className="text-xs text-muted-foreground">
                        {t("Play group code")}:{" "}
                        <span className="font-mono tracking-widest">
                            {standing.group.code}
                        </span>
                    </p>
                </>
            )}
            <Button variant="outline" onClick={close}>
                {t("Close")}
            </Button>
        </>
    );
};

/** Lobby: spel aan een speelgroep koppelen (spelleider) en de eindstand zien. */
export const GroupBlock = () => {
    const game = useStore(gameState)!;
    const host = useStore(isHost);
    const [open, setOpen] = useState(false);
    const [name, setName] = useState("");
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [groupName, setGroupName] = useState<string | null>(null);
    const groupCode = game.groupCode ?? null;

    useEffect(() => {
        setGroupName(null);
        if (!groupCode) return;
        fetchStanding(groupCode)
            .then((s) => setGroupName(s.group.name))
            .catch(() => {});
    }, [groupCode]);

    const run = async (fn: () => Promise<unknown>) => {
        setBusy(true);
        try {
            await fn();
            setName("");
            setCode("");
        } catch (error) {
            fail(error);
        } finally {
            setBusy(false);
        }
    };

    if (!groupCode && !host) return null;
    return (
        <div className="flex w-full flex-col gap-2 rounded-md border p-3 text-sm">
            <span className="font-semibold">{t("Play group")}</span>
            {groupCode ? (
                <div className="flex flex-wrap items-center gap-2">
                    <span>
                        {groupName ?? "…"}{" "}
                        <span className="font-mono tracking-widest text-muted-foreground">
                            {groupCode}
                        </span>
                    </span>
                    <Button size="sm" onClick={() => setOpen(true)}>
                        {t("Final standing")}
                    </Button>
                    {host && (
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => run(() => setGameGroup(null))}
                        >
                            {t("Unlink")}
                        </Button>
                    )}
                </div>
            ) : (
                <>
                    <p className="text-muted-foreground">
                        {t(
                            "Link this game to a play group to keep a final standing over several games.",
                        )}
                    </p>
                    <form
                        className="flex gap-2"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (code.trim().length >= 4) {
                                run(() => setGameGroup(code));
                            }
                        }}
                    >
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
                            type="submit"
                            variant="outline"
                            disabled={busy || code.trim().length < 4}
                        >
                            {t("Link")}
                        </Button>
                    </form>
                    <form
                        className="flex gap-2"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (!name.trim()) return;
                            run(async () => {
                                const group = await createGroup(name);
                                await setGameGroup(group.code);
                            });
                        }}
                    >
                        <RawInput
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder={t("New play group (name)")}
                            maxLength={40}
                        />
                        <Button
                            type="submit"
                            variant="outline"
                            disabled={busy || !name.trim()}
                        >
                            {t("Create")}
                        </Button>
                    </form>
                </>
            )}
            {groupCode && (
                <Dialog open={open} onOpenChange={setOpen}>
                    <DialogContent className="max-h-[90vh] overflow-y-auto">
                        {open && (
                            <StandingDialog
                                code={groupCode}
                                close={() => setOpen(false)}
                            />
                        )}
                    </DialogContent>
                </Dialog>
            )}
        </div>
    );
};
