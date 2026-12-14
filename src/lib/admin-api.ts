// Gedeeld door de beheerpagina (/admin) en de zoneplanner (/planner):
// zelfde wachtwoord, zelfde API.
import { locale } from "@/i18n";

export const ADMIN_API = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;
export const PASSWORD_KEY = "adminPassword";

export type ApiResult = { status: number; body: any };

export const adminRequest = async (
    path: string,
    password: string,
    init: { method?: string; body?: unknown } = {},
): Promise<ApiResult> => {
    const res = await fetch(ADMIN_API + path, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: {
            "Content-Type": "application/json",
            "Accept-Language": locale,
            "X-Admin-Password": password,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
};
