// De lobby in de browser: twee telefoons (twee browsercontexten) maken een
// spel en doen mee via de uitnodigingslink.
import { type Browser, expect, test } from "@playwright/test";

const phone = async (browser: Browser, name: string) => {
    const context = await browser.newContext({
        locale: "en-US",
        // Nep-GPS: de app vraagt om locatie zodra het spel loopt.
        permissions: ["geolocation"],
        geolocation: { latitude: 52.37, longitude: 4.89 },
    });
    // Geen introductie-dialogen die de knoppen afdekken.
    await context.addInitScript(() => {
        localStorage.setItem("showTutorials", "false");
        localStorage.setItem("name", name);
    });
    return { context, page: await context.newPage() };
};

test("spel maken en meedoen via de link", async ({ browser }) => {
    const host = await phone(browser, "Host");
    const guest = await phone(browser, "Gast");

    await host.page.goto("/");
    await host.page.getByRole("button", { name: "Game", exact: true }).click();
    await host.page.getByPlaceholder("Name").fill("Hanna");
    await host.page.getByRole("button", { name: "Create new game" }).click();
    await expect(host.page.getByText("Share invite link")).toBeVisible();

    const session = await host.page.evaluate(() =>
        JSON.parse(localStorage.getItem("gameSession")!),
    );
    expect(session.code).toHaveLength(6);

    // De tweede telefoon opent de uitnodigingslink en vult alleen de naam in.
    await guest.page.goto(`/?game=${session.code}`);
    await guest.page.getByPlaceholder("Name").fill("Gerrit");
    await guest.page.getByRole("button", { name: "Join", exact: true }).click();
    await expect(guest.page.getByText("Share invite link")).toBeVisible();

    // De spelleider ziet de nieuwe speler zonder te verversen.
    await expect(host.page.getByText("Gerrit")).toBeVisible();

    await host.context.close();
    await guest.context.close();
});
