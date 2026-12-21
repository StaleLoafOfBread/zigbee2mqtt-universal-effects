/**
 * The translation module: everything that turns a universal effect request into physical Zigbee
 * plans — effect definitions and palettes, capability discovery and overrides, palette choice, tier
 * resolution, and batch planning/deduplication.
 *
 * It is pure by design: no timers, no MQTT, no Zigbee2MQTT state or event bus, no logging. The
 * runtime half (`src/execution`, `src/state`, `src/extension`, `src/diagnostics`) depends on this
 * module; nothing here may depend on it. `test/modules.test.ts` enforces that.
 *
 * This file is the module's public surface — runtime code should import from `src/core/index.js`
 * rather than reaching into a subdirectory.
 */
export {
    BUILTIN_COMPATIBILITY_OVERRIDES,
    doesOverrideRuleMatch,
    findMatchingCompatibilityOverrides,
    getUserDeviceOverride,
} from "./capabilities/overrides.js";
export {discoverDeviceCapabilities} from "./capabilities/discovery.js";
export {intersectCapabilities} from "./capabilities/group-common.js";
export {
    compareFirmwareVersions,
    isFirmwareAtLeast,
    isFirmwareBelow,
    parseFirmwareVersion,
} from "./capabilities/version.js";

export {EFFECT_CATALOG} from "./effects/catalog.js";
export {
    applyPaletteAccent,
    buildEffectDefinition,
    EFFECT_DEFINITIONS,
    getEffectCyclePalette,
    getEffectDefinition,
    getUniversalEffectsList,
    hasPaletteCycle,
    isAccentSlot,
    isAnimatedEffect,
    isUniversalEffect,
    resolveEffectCyclePalette,
} from "./effects/definitions.js";
export {EFFECT_PALETTES} from "./effects/palettes.js";
export {PREFERRED_SUBSTITUTIONS} from "./effects/substitutions.js";

export {
    deduplicatePayloadForDevice,
    deduplicatePayloadForGroup,
} from "./planning/deduplication.js";
export {
    buildCompatibilityKey,
    type GroupBatchOptions,
    planExecutionBatches,
    planGroupBatch,
    shareEffectCommandCompatibility,
} from "./planning/grouping.js";

export {
    clampMireds,
    colorToPayloadValue,
    colorsApproximatelyMatch,
    extractUserBrightness,
    extractUserColor,
    extractUserColorTempMireds,
    findMatchingPaletteColor,
    kelvinToMireds,
    parseEffectRequest,
    percentToBrightness,
    rgbTupleToNormalizedColor,
    selectPaletteColor,
} from "./resolution/color.js";
export {resolveEffectForDevice, resolveStopEffectCommand} from "./resolution/resolver.js";
