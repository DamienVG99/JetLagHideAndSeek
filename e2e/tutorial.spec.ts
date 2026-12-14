// De interactieve tutorial: menu bij het eerste bezoek, een stap waarbij de
// speler zelf op een gemarkeerde knop tikt, en een stap boven een open venster.
import { expect, test } from "@playwright/test";

test("menu bij eerste bezoek, daarna de lobby-uitleg met een open spelvenster", async ({
    page,
}) => {
    await page.goto("/");
    await expect(page.getByText("Interactive tutorial")).toBeVisible();
    await page.getByTestId("tutorial-topic-lobby").click();

    // Stap 1: de speler tikt zelf op "Game"
    const card = page.getByTestId("tutorial-card");
    await expect(card).toContainText("Open the game");
    await expect(card).toContainText("Your turn");
    await page.getByRole("button", { name: "Game", exact: true }).click();

    // Het spelvenster staat open en de tutorial is doorgegaan
    await expect(card).toContainText("Create or join");
    await expect(page.getByText("Play together")).toBeVisible();

    // Doorklikken op het kaartje sluit het spelvenster niet
    await page.getByTestId("tutorial-next").click();
    await expect(card).toContainText("Joining");
    await expect(page.getByText("Play together")).toBeVisible();

    // Stoppen laat het menu niet terugkomen bij het volgende bezoek
    await card.getByTestId("tutorial-stop").click();
    await expect(card).toBeHidden();
    await page.reload();
    await expect(page.getByText("Interactive tutorial")).toBeHidden();
});

test("het menu is opnieuw te openen met de knop Tutorial", async ({ page }) => {
    await page.addInitScript(() =>
        localStorage.setItem("showTutorials", "false"),
    );
    await page.goto("/");
    await expect(page.getByText("Interactive tutorial")).toBeHidden();
    await page.getByRole("button", { name: "Tutorial" }).click();
    await page.getByTestId("tutorial-topic-area").click();
    await expect(page.getByTestId("tutorial-card")).toContainText(
        "Choose the play area",
    );
    // Het zoekveld klikt open en de uitleg gaat door
    await page.getByRole("combobox").first().click();
    await expect(page.getByTestId("tutorial-card")).toContainText(
        "Add, subtract, remove",
    );
});
