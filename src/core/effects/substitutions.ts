import {UNIVERSAL_EFFECTS} from "../../constants/index.js";
import type {EffectCatalogEntry, NativeSubstitutionPreference, UniversalEffectName} from "../../types/effects.js";
import {EFFECT_CATALOG} from "./catalog.js";

/**
 * Preferred native substitutions when a requested effect is unavailable or unsupported, derived
 * from `EFFECT_CATALOG`. Substitutions are verified against device capabilities and
 * color-modifiability before use.
 */
export const PREFERRED_SUBSTITUTIONS: Readonly<
    Partial<Record<UniversalEffectName, readonly NativeSubstitutionPreference[]>>
> = Object.fromEntries(
    UNIVERSAL_EFFECTS.flatMap((name) => {
        const entry: EffectCatalogEntry = EFFECT_CATALOG[name];
        if (!entry.preferredSubstitutions || entry.preferredSubstitutions.length === 0) {
            return [];
        }
        return [
            [
                name,
                entry.preferredSubstitutions.map((sub) => ({
                    substitute: sub.substitute as UniversalEffectName,
                    description: sub.description,
                    requiresColorModification: sub.requiresColorModification,
                })),
            ],
        ];
    }),
) as Readonly<Partial<Record<UniversalEffectName, readonly NativeSubstitutionPreference[]>>>;
