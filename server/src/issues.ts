// Leesbare tekst voor zod-fouten, in beide talen (zod zelf is alleen Engels).
import type { z } from "zod";

import { type Localized, both } from "./i18n.ts";

const list = (values: unknown[]) => values.map((v) => `"${v}"`).join(", ");

/** Eén zod-fout als tekst in het Nederlands en het Engels. */
export const describeIssue = (issue: z.ZodIssue): Localized => {
    switch (issue.code) {
        case "custom":
            // Eigen meldingen zijn Nederlandse brontekst, params staan in `params`
            return both(issue.message, (issue as any).params);
        case "invalid_type":
            if (issue.expected === "integer") {
                return both("Moet een geheel getal zijn");
            }
            return issue.received === "undefined"
                ? both("Verplicht")
                : both(
                      "Ongeldig type: verwacht {expected}, gekregen {received}",
                      {
                          expected: issue.expected,
                          received: issue.received,
                      },
                  );
        case "unrecognized_keys":
            return both("Onbekende velden: {keys}", {
                keys: list(issue.keys),
            });
        case "invalid_enum_value":
            return both("Ongeldige waarde: verwacht {options}", {
                options: list(issue.options),
            });
        case "invalid_literal":
            return both("Ongeldige waarde: verwacht {options}", {
                options: list([issue.expected]),
            });
        case "too_small":
            return both("Te klein: minimaal {minimum}", {
                minimum: String(issue.minimum),
            });
        case "too_big":
            return both("Te groot: maximaal {maximum}", {
                maximum: String(issue.maximum),
            });
        default:
            return both("Ongeldige invoer");
    }
};
