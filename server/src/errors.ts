import { type Lang, type Params, translate } from "./i18n.ts";

/**
 * Een fout met een melding voor de speler. `message` is Nederlandse brontekst
 * (eventueel met `{naam}`-parameters, zie i18n.ts); de server vertaalt hem
 * naar de taal van de aanvrager met `text()`.
 */
export class GameError extends Error {
    readonly status: number;
    readonly params?: Params;
    constructor(message: string, status = 400, params?: Params) {
        super(message);
        this.status = status;
        this.params = params;
    }
    text(lang: Lang) {
        return translate(this.message, lang, this.params);
    }
}
