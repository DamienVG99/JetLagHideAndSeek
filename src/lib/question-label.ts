import { t } from "@/i18n";
import { matchingQuestionSchema, measuringQuestionSchema } from "@/maps/schema";

/** Beschrijving per vraagsoort, uit de schema's ("Cinema Question"). */
const DESCRIPTIONS: Record<string, Record<string, string>> = {};
const collect = (name: string, options: readonly any[]) => {
    const found: Record<string, string> = {};
    for (const option of options) {
        let type = option.shape?.type;
        while (type?._def?.innerType) type = type._def.innerType;
        const members: any[] = type?.options ?? (type ? [type] : []);
        for (const member of members) {
            if (member.description && member.value !== undefined) {
                found[String(member.value)] = member.description;
            }
        }
    }
    DESCRIPTIONS[name] = found;
};
collect("matching", matchingQuestionSchema.options);
collect("measuring", measuringQuestionSchema.options);

/** "Commercial Airport In Zone Question" wordt "Commercial Airport". */
export const shortQuestionName = (description: string) => {
    const text = t(description)
        .replace(/\s*\([^)]*\)\s*$/, "")
        .replace(/^Vraag\s+/i, "")
        .replace(/\s*(question|vraag)$/i, "")
        .replace(/\s+(in zone|in gebied)$/i, "")
        .trim();
    return text.charAt(0).toUpperCase() + text.slice(1);
};

/**
 * Korte naam van wat er gevraagd wordt, voor de spelbalk: "Commercial
 * Airport". Leeg als de soort niet te herkennen is.
 */
export const questionLabel = (
    category: string,
    data: { type?: string } | undefined,
): string => {
    const description = data?.type
        ? DESCRIPTIONS[category]?.[data.type]
        : undefined;
    return description ? shortQuestionName(description) : "";
};
