// Speelgroepen: een naam + code waar spellen aan gekoppeld worden, zodat je
// een eindstand over meerdere spellen (bijv. een spelavond) kunt zien.
import { randomInt } from "node:crypto";

import type { Game } from "./game.ts";

export type Group = { code: string; name: string; createdAt: number };

/** Eén afgeronde ronde, bewaard bij de groep (blijft na opruimen van het spel). */
export type GroupResult = {
    gameCode: string;
    round: number;
    startedAt: number;
    endedAt: number;
    teamName: string;
    /** Namen van de verstoppers van die ronde. */
    members: string[];
    seekingMs: number;
    bonusMinutes: number;
    scoreMs: number;
};

export type Standing = {
    group: { code: string; name: string };
    /** Per vaste groep spelers (ook als het team per spel anders heet). */
    teams: {
        names: string[];
        members: string[];
        rounds: number;
        bestMs: number;
        totalMs: number;
    }[];
    players: {
        name: string;
        rounds: number;
        bestMs: number;
        totalMs: number;
    }[];
    games: {
        code: string;
        startedAt: number;
        results: {
            round: number;
            teamName: string;
            members: string[];
            scoreMs: number;
        }[];
    }[];
};

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newGroupCode = () =>
    Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(
        "",
    );

export const normalizeGroupCode = (code: unknown) =>
    String(code ?? "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");

const same = (name: string) => name.trim().toLowerCase();

/** Resultaten van een spel zoals ze bij de groep bewaard worden. */
export const resultsOf = (game: Game): GroupResult[] =>
    game.results.map((result) => {
        const team = game.teams.find((t) => t.id === result.hiderTeamId);
        return {
            gameCode: game.code,
            round: result.number,
            startedAt: result.startedAt,
            endedAt: result.endedAt,
            teamName: team?.name ?? "?",
            members: game.players
                .filter((p) => p.teamId === result.hiderTeamId)
                .map((p) => p.name),
            seekingMs: result.seekingMs,
            bonusMinutes: result.bonusMinutes,
            scoreMs: result.scoreMs,
        };
    });

/**
 * Stand over alle spellen. Een team is dezelfde "ploeg" als de spelers
 * (op naam, hoofdletters negerend) dezelfde zijn, ook als het team per
 * spel een andere naam kreeg.
 */
export const computeStanding = (
    group: Pick<Group, "code" | "name">,
    results: GroupResult[],
): Standing => {
    const teams = new Map<
        string,
        {
            names: string[];
            members: string[];
            rounds: number;
            bestMs: number;
            totalMs: number;
        }
    >();
    const players = new Map<
        string,
        { name: string; rounds: number; bestMs: number; totalMs: number }
    >();
    const games = new Map<string, Standing["games"][number]>();

    const ordered = [...results].sort((a, b) => a.startedAt - b.startedAt);
    for (const result of ordered) {
        const key = result.members.map(same).sort().join("|");
        const team = teams.get(key) ?? {
            names: [],
            members: result.members,
            rounds: 0,
            bestMs: 0,
            totalMs: 0,
        };
        if (!team.names.includes(result.teamName)) {
            team.names.push(result.teamName);
        }
        team.rounds++;
        team.bestMs = Math.max(team.bestMs, result.scoreMs);
        team.totalMs += result.scoreMs;
        teams.set(key, team);

        for (const name of result.members) {
            const player = players.get(same(name)) ?? {
                name,
                rounds: 0,
                bestMs: 0,
                totalMs: 0,
            };
            player.rounds++;
            player.bestMs = Math.max(player.bestMs, result.scoreMs);
            player.totalMs += result.scoreMs;
            players.set(same(name), player);
        }

        const game = games.get(result.gameCode) ?? {
            code: result.gameCode,
            startedAt: result.startedAt,
            results: [],
        };
        game.results.push({
            round: result.round,
            teamName: result.teamName,
            members: result.members,
            scoreMs: result.scoreMs,
        });
        games.set(result.gameCode, game);
    }

    // Zoals in het spel zelf: de beste score telt, daarna het totaal.
    const byBest = <T extends { bestMs: number; totalMs: number }>(
        a: T,
        b: T,
    ) => b.bestMs - a.bestMs || b.totalMs - a.totalMs;
    return {
        group: { code: group.code, name: group.name },
        teams: [...teams.values()].sort(byBest),
        players: [...players.values()].sort(byBest),
        games: [...games.values()].sort((a, b) => b.startedAt - a.startedAt),
    };
};
