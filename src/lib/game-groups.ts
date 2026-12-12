// Speelgroepen: eindstand over meerdere spellen.
import { request } from "./game-core";

export type GroupStanding = {
    group: { code: string; name: string };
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

export const cleanCode = (code: string) =>
    code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Maakt een nieuwe speelgroep; geeft zijn naam en code. */
export const createGroup = async (
    name: string,
): Promise<{ code: string; name: string }> =>
    (await request("/groups", { name })).group;

/** Eindstand van een speelgroep over alle gekoppelde spellen. */
export const fetchStanding = (code: string): Promise<GroupStanding> =>
    request(`/groups/${cleanCode(code)}`);
