// Meldingen (Web Push): aanmelden van deze telefoon bij de spelserver.
import { persistentAtom } from "@nanostores/persistent";
import { toast } from "react-toastify";

import { locale, t } from "@/i18n";

import { gameSession, request } from "./game-core";

/** Deze telefoon wil meldingen van het spel. */
export const notificationsOn = persistentAtom<boolean>(
    "gameNotifications",
    false,
    { encode: JSON.stringify, decode: JSON.parse },
);

export const pushSupported = () =>
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;

const isIos = () =>
    typeof navigator !== "undefined" &&
    /iPad|iPhone|iPod/.test(navigator.userAgent);

const base64ToBytes = (value: string) => {
    const padded = (value + "=".repeat((4 - (value.length % 4)) % 4))
        .replace(/-/g, "+")
        .replace(/_/g, "/");
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

/**
 * De service worker van de app (sw.js, met de meldingen uit push-sw.js).
 * Zonder die worker (bijv. tijdens ontwikkelen) alleen push-sw.js.
 */
const serviceWorker = async () => {
    const ready = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    if (ready) return ready;
    const registration = await navigator.serviceWorker.register(
        `${import.meta.env.BASE_URL.replace(/\/?$/, "/")}push-sw.js`,
    );
    if (registration.active) return registration;
    const worker = registration.installing ?? registration.waiting;
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error("service worker not ready")),
            10_000,
        );
        worker?.addEventListener("statechange", () => {
            if (worker.state === "activated") {
                clearTimeout(timer);
                resolve();
            }
        });
    });
    return registration;
};

/** Meldt deze telefoon aan voor meldingen van het huidige spel. */
const subscribePush = async () => {
    const session = gameSession.get();
    if (!session) return;
    const registration = await serviceWorker();
    const { key } = await request("/push/key");
    const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: base64ToBytes(key),
        }));
    await request(
        `/games/${session.code}/push`,
        { subscription: subscription.toJSON(), lang: locale },
        session.token,
    );
};

export const enableNotifications = async () => {
    if (!pushSupported()) {
        toast.info(
            isIos()
                ? "On iPhone, add the app to your home screen first (Share, Add to Home Screen) and open it from there."
                : "This browser cannot show notifications.",
        );
        return false;
    }
    if ((await Notification.requestPermission()) !== "granted") {
        toast.info(
            t(
                "Notifications are blocked. Allow them for this site in your browser settings.",
            ),
        );
        return false;
    }
    try {
        await subscribePush();
        notificationsOn.set(true);
        toast.success(t("Notifications are on for this phone."));
        return true;
    } catch (error) {
        console.warn(error);
        toast.error(t("Could not turn on notifications."));
        return false;
    }
};

export const disableNotifications = async () => {
    notificationsOn.set(false);
    try {
        const registration = await serviceWorker();
        const subscription = await registration.pushManager.getSubscription();
        const session = gameSession.get();
        if (subscription && session) {
            await request(
                `/games/${session.code}/push`,
                { endpoint: subscription.endpoint },
                session.token,
                "DELETE",
            );
        }
        await subscription?.unsubscribe();
    } catch (error) {
        console.warn(error);
    }
};

/** Bij een (ander) spel: aanmelding meenemen als meldingen aanstaan. */
export const resumeNotifications = () => {
    if (
        notificationsOn.get() &&
        pushSupported() &&
        Notification.permission === "granted"
    ) {
        subscribePush().catch((error) => console.warn(error));
    }
};
