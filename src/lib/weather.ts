// Weerwaarden op een plek, voor de weer-vragen (Expert mode). Open-Meteo is
// gratis en heeft geen sleutel nodig; de waarden komen rechtstreeks uit de
// browser, zodat niemand ze hoeft in te vullen.

export const WEATHER_METRIC_IDS = [
    "temperature",
    "wind",
    "air-quality",
    "rain-chance",
    "humidity",
] as const;
export type WeatherMetricId = (typeof WEATHER_METRIC_IDS)[number];
export type WeatherValues = Partial<Record<WeatherMetricId, number>>;

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const AIR_QUALITY = "https://air-quality-api.open-meteo.com/v1/air-quality";

/** Eenheid achter een waarde. */
export const WEATHER_UNITS: Record<WeatherMetricId, string> = {
    temperature: "°C",
    wind: "km/h",
    "air-quality": "",
    "rain-chance": "%",
    humidity: "%",
};

export const formatWeatherValue = (
    metric: string,
    value: number | undefined,
) =>
    value === undefined
        ? "—"
        : `${value}${WEATHER_UNITS[metric as WeatherMetricId] ? ` ${WEATHER_UNITS[metric as WeatherMetricId]}` : ""}`;

const get = async (url: string, fetcher: typeof fetch) => {
    const response = await fetcher(url);
    if (!response.ok) throw new Error(`weather ${response.status}`);
    return response.json();
};

const round = (value: unknown, decimals: number) =>
    typeof value === "number" && Number.isFinite(value)
        ? Math.round(value * 10 ** decimals) / 10 ** decimals
        : undefined;

/**
 * Het weer nu op een plek. Een soort die niet op te halen is, ontbreekt in
 * het resultaat (dan kiezen de verstoppers zelf); null als niets lukt.
 */
export const fetchWeather = async (
    lat: number,
    lng: number,
    fetcher: typeof fetch = fetch,
): Promise<WeatherValues | null> => {
    const place = `latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}`;
    const [forecast, air] = await Promise.allSettled([
        get(
            `${FORECAST}?${place}&current=temperature_2m,relative_humidity_2m,wind_speed_10m&hourly=precipitation_probability&forecast_days=2&timezone=auto`,
            fetcher,
        ),
        get(`${AIR_QUALITY}?${place}&current=us_aqi`, fetcher),
    ]);
    const values: WeatherValues = {};
    if (forecast.status === "fulfilled") {
        const current = forecast.value?.current ?? {};
        const temperature = round(current.temperature_2m, 1);
        const humidity = round(current.relative_humidity_2m, 0);
        const wind = round(current.wind_speed_10m, 1);
        if (temperature !== undefined) values.temperature = temperature;
        if (humidity !== undefined) values.humidity = humidity;
        if (wind !== undefined) values.wind = wind;
        // Kans op regen: het uur waarin we nu zitten.
        const hour = String(current.time ?? "").slice(0, 13);
        const index = (forecast.value?.hourly?.time ?? []).findIndex(
            (time: string) => time.slice(0, 13) === hour,
        );
        const rain = round(
            forecast.value?.hourly?.precipitation_probability?.[index],
            0,
        );
        if (index >= 0 && rain !== undefined) values["rain-chance"] = rain;
    }
    if (air.status === "fulfilled") {
        const aqi = round(air.value?.current?.us_aqi, 0);
        if (aqi !== undefined) values["air-quality"] = aqi;
    }
    return Object.keys(values).length ? values : null;
};

/** Aantal rasterpunten per zijde van de momentopname over het speelgebied. */
const GRID_SIDE = 10;

/**
 * Momentopname van één soort weer over het speelgebied (`bbox` = west, zuid,
 * oost, noord): [lat, lng, waarde] op een grof raster. Null als het niet lukt.
 */
export const fetchWeatherGrid = async (
    metric: WeatherMetricId,
    bbox: number[],
    fetcher: typeof fetch = fetch,
): Promise<[number, number, number][] | null> => {
    const [w, s, e, n] = bbox;
    const points: [number, number][] = [];
    for (let i = 0; i < GRID_SIDE; i++) {
        for (let j = 0; j < GRID_SIDE; j++) {
            points.push([
                s + ((n - s) * (i + 0.5)) / GRID_SIDE,
                w + ((e - w) * (j + 0.5)) / GRID_SIDE,
            ]);
        }
    }
    const place = `latitude=${points.map((p) => p[0].toFixed(3)).join(",")}&longitude=${points.map((p) => p[1].toFixed(3)).join(",")}`;
    try {
        let values: (number | undefined)[];
        if (metric === "air-quality") {
            const data = await get(
                `${AIR_QUALITY}?${place}&current=us_aqi`,
                fetcher,
            );
            values = []
                .concat(data)
                .map((d: any) => round(d?.current?.us_aqi, 0));
        } else if (metric === "rain-chance") {
            const data = await get(
                `${FORECAST}?${place}&current=temperature_2m&hourly=precipitation_probability&forecast_days=2&timezone=auto`,
                fetcher,
            );
            values = [].concat(data).map((d: any) => {
                const hour = String(d?.current?.time ?? "").slice(0, 13);
                const i = (d?.hourly?.time ?? []).findIndex(
                    (x: string) => x.slice(0, 13) === hour,
                );
                return i >= 0
                    ? round(d.hourly.precipitation_probability?.[i], 0)
                    : undefined;
            });
        } else {
            const field = {
                temperature: "temperature_2m",
                humidity: "relative_humidity_2m",
                wind: "wind_speed_10m",
            }[metric];
            const data = await get(
                `${FORECAST}?${place}&current=${field}&timezone=auto`,
                fetcher,
            );
            values = []
                .concat(data)
                .map((d: any) => round(d?.current?.[field], 1));
        }
        const grid = points
            .map(([lat, lng], i) => [lat, lng, values[i]] as const)
            .filter((p): p is [number, number, number] => p[2] !== undefined);
        return grid.length >= 4 ? grid : null;
    } catch {
        return null;
    }
};
