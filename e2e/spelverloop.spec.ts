// Een heel spel via de API van de spelserver: spel maken, meedoen, teams,
// starten, vraag stellen en beantwoorden, kaart kiezen, curse, gevonden en
// de stand. De kaarten komen uit server/examples (verzonnen voorbeelden).
import { type APIRequestContext, expect, test } from "@playwright/test";

const SERVER = "http://localhost:3000";

type Who = { token: string; playerId: string };

const call = async (
    request: APIRequestContext,
    path: string,
    body?: unknown,
    token?: string,
) => {
    const res = await request.fetch(SERVER + path, {
        method: body === undefined ? "GET" : "POST",
        data: body,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return { status: res.status(), json: await res.json().catch(() => ({})) };
};

test("een spel van lobby tot eindstand", async ({ request }) => {
    const code = (await call(request, "/api/games", { name: "Host" })).json;
    const gameCode: string = code.game.code;
    const host: Who = { token: code.token, playerId: code.playerId };
    const join = async (name: string): Promise<Who> => {
        const { json } = await call(request, `/api/games/${gameCode}/join`, {
            name,
        });
        return { token: json.token, playerId: json.playerId };
    };
    const act = async (who: Who, action: Record<string, unknown>) => {
        const { status, json } = await call(
            request,
            `/api/games/${gameCode}/actions`,
            { action },
            who.token,
        );
        return { status, game: json.game, error: json.error as string };
    };
    const view = async (who: Who) =>
        (await call(request, `/api/games/${gameCode}`, undefined, who.token))
            .json.game;

    const anna = await join("Anna");
    const bram = await join("Bram");

    // Teams: Rood zoekt (Host + Anna), Blauw verstopt zich (Bram).
    await act(host, { type: "create-team", name: "Rood" });
    await act(bram, { type: "create-team", name: "Blauw" });
    let game = await view(host);
    const [rood, blauw] = game.teams;
    await act(anna, { type: "join-team", teamId: rood.id });
    await act(host, { type: "join-team", teamId: rood.id });

    // Regels worden door de server bewaakt.
    expect((await act(anna, { type: "start" })).status).toBe(403);
    expect((await act(host, { type: "start" })).error).toMatch(/team/i);
    await act(host, { type: "set-hider-team", teamId: blauw.id });
    await act(host, { type: "set-map", map: { location: 1 } });
    await act(host, { type: "set-size", size: "large" });
    const started = await act(host, { type: "start" });
    expect(started.status).toBe(200);
    expect(started.game.status).toBe("playing");
    expect(started.game.role).toBe("seeker");

    // Alleen het verstopteam ziet de hand; de zoekers niet.
    expect((await view(anna)).round.hand).toBeNull();
    expect((await view(bram)).round.hand).toEqual([]);

    // Vragen kan pas na de verstoptijd.
    const question = {
        id: "radius",
        key: 1,
        data: { lat: 51, lng: 5, radius: 1, unit: "kilometers", within: true },
    };
    await act(anna, { type: "set-questions", questions: [question] });
    expect((await act(anna, { type: "ask-question", key: 1 })).error).toMatch(
        /verstoptijd|hiding/i,
    );
    expect((await act(anna, { type: "end-hiding" })).status).toBe(403);
    expect((await act(bram, { type: "end-hiding" })).status).toBe(200);
    // De zoektijd begint pas als het verstopteam zich heeft vastgezet.
    const stop = { lat: 52.37, lng: 4.9 };
    expect(
        (
            await act(bram, {
                type: "set-hider-stop",
                from: stop,
                ...stop,
                name: "Teststation",
            })
        ).status,
    ).toBe(200);

    // Vraag stellen (zoeker), beantwoorden (verstopper), kaart kiezen.
    expect((await act(bram, { type: "ask-question", key: 1 })).status).toBe(
        403,
    );
    const asked = await act(anna, { type: "ask-question", key: 1 });
    expect(asked.status).toBe(200);
    expect(asked.game.round.pendingKey).toBe(1);
    expect(
        (await act(anna, { type: "answer-question", key: 1, answer: true }))
            .status,
    ).toBe(403);
    const answered = await act(bram, {
        type: "answer-question",
        key: 1,
        answer: true,
    });
    expect(answered.status).toBe(200);
    const offer = answered.game.round.offer;
    expect(offer.count).toBe(2);
    expect(offer.keep).toBe(1);
    const chosen = offer.cards[0].instance;
    const kept = await act(bram, { type: "keep-cards", cards: [chosen] });
    expect(kept.status).toBe(200);
    expect(kept.game.round.offer).toBeNull();
    expect(kept.game.round.hand).toHaveLength(1);

    // Chat: team-berichten zijn niet voor de tegenstander.
    await act(anna, { type: "send-message", text: "Hallo", to: "all" });
    await act(anna, { type: "send-message", text: "Geheim", to: "team" });
    const texts = (g: any) => g.messages.map((m: any) => m.text);
    expect(texts(await view(bram))).toEqual(["Hallo"]);
    expect(texts(await view(host))).toEqual(["Hallo", "Geheim"]);

    // Gevonden: de zoekers melden, de verstoppers bevestigen.
    expect((await act(bram, { type: "claim-found" })).status).toBe(403);
    expect((await act(anna, { type: "claim-found" })).status).toBe(200);
    const done = await act(bram, { type: "confirm-found" });
    expect(done.status).toBe(200);
    expect(done.game.round.endedAt).not.toBeNull();
    expect(done.game.results).toHaveLength(1);
    expect(done.game.results[0].hiderTeamId).toBe(blauw.id);

    // Volgende ronde: nu verstopt Rood zich.
    expect((await act(anna, { type: "next-round" })).status).toBe(403);
    const next = await act(host, { type: "next-round" });
    expect(next.status).toBe(200);
    expect(next.game.round.number).toBe(2);
    expect(next.game.round.hiderTeamId).toBe(rood.id);
});
