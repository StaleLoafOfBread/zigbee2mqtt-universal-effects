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
export {loadConfig, validateConfig} from "./config/validation.js";

// Translation module: effect data, capability discovery, palette choice, tier resolution and
// request planning. Pure, and usable without a Zigbee2MQTT runtime.
export * from "./core/index.js";

// Runtime module: Zigbee2MQTT/Home Assistant plumbing, logical state, and the palette cycle.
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
