// Onverwachte fouten in de app naar de spelserver sturen, zodat ze in de
// serverlogs en op de beheerpagina te zien zijn. Geen persoonsgegevens:
// alleen de foutmelding, de plek in de code en het type browser.
const API = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;
const MAX_PER_PAGE = 10;

let sent = 0;
const seen = new Set<string>();

const report = (message: string, stack?: string) => {
    const key = `${message}\n${stack ?? ""}`.slice(0, 500);
    if (sent >= MAX_PER_PAGE || seen.has(key)) return;
    seen.add(key);
    sent++;
    const body = JSON.stringify({
        message: message.slice(0, 500),
        stack: stack?.slice(0, 2000),
        page: location.pathname,
        userAgent: navigator.userAgent.slice(0, 200),
    });
    // sendBeacon gaat ook mee als de pagina net sluit.
    const blob = new Blob([body], { type: "application/json" });
    if (!navigator.sendBeacon?.(`${API}/client-errors`, blob)) {
        fetch(`${API}/client-errors`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
        }).catch(() => {});
    }
};

if (typeof window !== "undefined") {
    window.addEventListener("error", (event) => {
        // Laadfouten van afbeeldingen e.d. hebben geen error-object.
        if (!event.error && !event.message) return;
        report(String(event.message || event.error), event.error?.stack);
    });
    window.addEventListener("unhandledrejection", (event) => {
        const reason = event.reason;
        report(
            String(reason?.message ?? reason ?? "Unhandled rejection"),
            reason?.stack,
        );
    });
}
