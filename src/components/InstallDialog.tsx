import { useStore } from "@nanostores/react";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { t } from "@/i18n";
import {
    closeInstall,
    dismissedThisVisit,
    installEvent,
    installNow,
    installOpen,
    isIos,
    shouldSuggestInstall,
} from "@/lib/install";
import { tutorialMenu, tutorialRun } from "@/lib/tutorial";

/**
 * Stelt voor om de site als app op het beginscherm te zetten, met uitleg per
 * telefoon. Komt vanzelf één keer per bezoek, zolang de site in een gewone
 * browser openstaat (niet in de geïnstalleerde app).
 */
export const InstallDialog = () => {
    const open = useStore(installOpen);
    const nativePrompt = useStore(installEvent);
    const run = useStore(tutorialRun);
    const menu = useStore(tutorialMenu);

    useEffect(() => {
        if (!shouldSuggestInstall() || dismissedThisVisit()) return;
        // Niet over een lopende introductie heen
        if (run || menu) return;
        const timer = setTimeout(() => installOpen.set(true), 2500);
        return () => clearTimeout(timer);
    }, [run, menu]);

    const ios = isIos();

    return (
        <Dialog open={open} onOpenChange={(next) => !next && closeInstall()}>
            <DialogContent className="z-[1100] max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{t("Install as an app")}</DialogTitle>
                    <DialogDescription>
                        {t(
                            "The game works best as an app on your home screen.",
                        )}
                    </DialogDescription>
                </DialogHeader>
                <ul className="list-disc pl-5 space-y-1 text-sm">
                    <li>
                        {t(
                            "Notifications for new questions, answers and curses only work on an iPhone when the game is installed.",
                        )}
                    </li>
                    <li>
                        {t(
                            "The app opens full screen and your phone is less likely to close it in the background.",
                        )}
                    </li>
                    <li>
                        {t(
                            "Your location is only shared while the app is open and the screen is on. Installing does not change that, so keep the app open while you play. The game keeps the screen on for you (see Options), which uses more battery.",
                        )}
                    </li>
                </ul>
                <div className="text-sm space-y-2">
                    <p className="font-semibold">
                        {ios ? t("On iPhone or iPad") : t("On Android")}
                    </p>
                    {ios ? (
                        <ol className="list-decimal pl-5 space-y-1">
                            <li>
                                {t(
                                    "Open this page in Safari (in another browser, use its share menu).",
                                )}
                            </li>
                            <li>
                                {t(
                                    "Tap the Share button (square with an arrow).",
                                )}
                            </li>
                            <li>
                                {t("Choose “Add to Home Screen”, then “Add”.")}
                            </li>
                            <li>
                                {t(
                                    "Open the game from the new icon on your home screen, not from Safari.",
                                )}
                            </li>
                        </ol>
                    ) : (
                        <ol className="list-decimal pl-5 space-y-1">
                            <li>{t("Tap the menu (⋮) of your browser.")}</li>
                            <li>
                                {t(
                                    "Choose “Install app” or “Add to Home screen”.",
                                )}
                            </li>
                            <li>
                                {t(
                                    "Open the game from the new icon on your home screen.",
                                )}
                            </li>
                        </ol>
                    )}
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                    {nativePrompt && (
                        <Button onClick={() => void installNow()}>
                            {t("Install now")}
                        </Button>
                    )}
                    <Button variant="outline" onClick={closeInstall}>
                        {t("Not now")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
};
