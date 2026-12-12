import { useEffect, useState } from "react";
import { toast } from "react-toastify";

import { t } from "@/i18n";
import {
    downloadOfflineMap,
    formatMegabytes,
    offlineMapSize,
    removeOfflineMap,
    serverMapSize,
} from "@/lib/offlineMap";

import { Button } from "./ui/button";

/** Knop om de eigen kaart van de server offline beschikbaar te maken. */
export const OfflineMapSettings = () => {
    const [server, setServer] = useState<number | null | undefined>(undefined);
    const [local, setLocal] = useState<number | null>(null);
    const [progress, setProgress] = useState<number | null | undefined>(
        undefined,
    );

    const refresh = async () => {
        setServer(await serverMapSize());
        setLocal(await offlineMapSize());
    };
    useEffect(() => {
        void refresh();
    }, []);

    const download = async () => {
        setProgress(null);
        try {
            await downloadOfflineMap(setProgress);
            toast.success(t("The map is now available offline."));
        } catch (error) {
            toast.error(
                t("Downloading the map failed: {message}", {
                    message: (error as Error).message,
                }),
            );
        }
        setProgress(undefined);
        await refresh();
    };

    return (
        <div className="flex flex-col items-center gap-2 max-w-[280px]">
            <p className="text-xs text-gray-500 text-center">
                {t(
                    "The “Own map” style comes from your own server and can be saved on this device, so the play area keeps working without signal.",
                )}
            </p>
            {server === undefined ? null : server === null ? (
                <p className="text-xs text-gray-500 text-center">
                    {t("The server has no own map file yet.")}
                </p>
            ) : local !== null ? (
                <>
                    <p className="text-xs text-center">
                        {t("Available offline ({size}).", {
                            size: formatMegabytes(local),
                        })}
                    </p>
                    <div className="flex gap-2">
                        <Button
                            variant="outline"
                            disabled={progress !== undefined}
                            onClick={download}
                        >
                            {t("Update map")}
                        </Button>
                        <Button
                            variant="outline"
                            onClick={async () => {
                                await removeOfflineMap();
                                await refresh();
                            }}
                        >
                            {t("Remove offline map")}
                        </Button>
                    </div>
                </>
            ) : (
                <Button disabled={progress !== undefined} onClick={download}>
                    {progress === undefined
                        ? t("Make map available offline ({size})", {
                              size: formatMegabytes(server),
                          })
                        : progress === null
                          ? t("Downloading…")
                          : t("Downloading… {percent}%", {
                                percent: Math.round(progress * 100),
                            })}
                </Button>
            )}
        </div>
    );
};
