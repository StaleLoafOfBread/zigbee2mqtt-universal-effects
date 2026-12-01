import UniversalLightEffectsExtension from "./extension/extension.js";

export default UniversalLightEffectsExtension;
export {UniversalLightEffectsExtension};

export * from "./constants/index.js";
export * from "./types/capabilities.js";
export * from "./types/config.js";
export * from "./types/effects.js";
export * from "./types/execution.js";
export * from "./types/state.js";
export * from "./types/z2m.js";

export {DEFAULT_CONFIG} from "./config/defaults.js";
export {
    DEVICE_OVERRIDE_SETTINGS,
    GROUP_OVERRIDE_SETTINGS,
    type ConfigSettingDoc,
} from "./config/override-settings.js";
export {loadConfig, validateConfig} from "./config/validation.js";

export {EFFECT_PALETTES} from "./effects/palettes.js";
export {PREFERRED_SUBSTITUTIONS} from "./effects/substitutions.js";
export {
    EFFECT_DEFINITIONS,
    getEffectDefinition,
    getUniversalEffectsList,
    isAnimatedEffect,
    isUniversalEffect,
} from "./effects/definitions.js";

export {
    compareFirmwareVersions,
    isFirmwareAtLeast,
    isFirmwareBelow,
    parseFirmwareVersion,
} from "./capabilities/version.js";
export {
    BUILTIN_COMPATIBILITY_OVERRIDES,
    doesOverrideRuleMatch,
    findMatchingCompatibilityOverrides,
    getUserDeviceOverride,
} from "./capabilities/overrides.js";
export {discoverDeviceCapabilities} from "./capabilities/discovery.js";

export {
    clampMireds,
    colorToPayloadValue,
    colorsApproximatelyMatch,
    extractUserBrightness,
    extractUserColor,
    extractUserColorTempMireds,
    kelvinToMireds,
    parseEffectRequest,
    percentToBrightness,
    rgbTupleToNormalizedColor,
    selectPaletteColor,
} from "./resolution/color.js";
export {resolveEffectForDevice} from "./resolution/resolver.js";

export {deduplicatePayloadForDevice, deduplicatePayloadForGroup} from "./execution/deduplication.js";
export {buildCompatibilityKey, planExecutionBatches} from "./execution/grouping.js";
export {EffectExecutor, Z2MCommandTransport} from "./execution/executor.js";

export {LogicalStateStore} from "./state/logical-state.js";
export {
    normalizeMessageBeforePublish,
    reconcileManualCommand,
    reconcileStateReport,
} from "./state/normalization.js";

export {DiagnosticLogger, formatDiscoveryExplanation, formatExecutionReport} from "./diagnostics/logger.js";
export {extractLightDiscoveryRelativeTopic, patchLightDiscoveryMessage} from "./extension/discovery.js";
export {
    parseAvailabilityTopic,
    parseCommandTopic,
    rewriteSetTopicToUniversal,
    toStandardSetTopic,
} from "./extension/topic.js";
