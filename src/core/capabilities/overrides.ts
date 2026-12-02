import {LEGACY_HUE_OVERRIDE} from "../../constants/index.js";
import type {CompatibilityOverrideRule} from "../../types/capabilities.js";
import type {DeviceOverrideConfig, UniversalEffectsConfig} from "../../types/config.js";
import {isFirmwareAtLeast, isFirmwareBelow} from "./version.js";

/**
 * Built-in narrow compatibility overrides for known firmware discrepancies between
 * advertised converter exposes and actual device execution behavior.
 */
export const BUILTIN_COMPATIBILITY_OVERRIDES: readonly CompatibilityOverrideRule[] = [
    {
        id: "philips-hue-9290012573a-legacy-fw",
        description: `Philips Hue ${LEGACY_HUE_OVERRIDE.MODEL_ID} firmware earlier than ${LEGACY_HUE_OVERRIDE.MIN_WORKING_FIRMWARE} advertises extended dynamic effects that are silently ignored`,
        manufacturers: LEGACY_HUE_OVERRIDE.MANUFACTURERS,
        modelIds: [LEGACY_HUE_OVERRIDE.MODEL_ID],
        firmwareBelow: LEGACY_HUE_OVERRIDE.MIN_WORKING_FIRMWARE,
        unsupportedEffects: LEGACY_HUE_OVERRIDE.UNSUPPORTED_EFFECTS,
        colorModifiableEffects: LEGACY_HUE_OVERRIDE.SUPPORTED_COLOR_MODIFIABLE_EFFECTS,
    },
];

export interface DeviceIdentityForOverride {
    readonly deviceId: string;
    readonly friendlyName: string;
    readonly manufacturer?: string;
    readonly modelId?: string;
    readonly definitionModel?: string;
    readonly firmwareVersion?: string;
}

function matchesNormalizedString(candidate: string | undefined, allowed: readonly string[]): boolean {
    if (!candidate) {
        return false;
    }
    const normalized = candidate.trim().toLowerCase();
    return allowed.some((entry) => entry.trim().toLowerCase() === normalized);
}

export function doesOverrideRuleMatch(
    rule: CompatibilityOverrideRule,
    identity: DeviceIdentityForOverride,
): boolean {
    if (rule.manufacturers && rule.manufacturers.length > 0) {
        if (!matchesNormalizedString(identity.manufacturer, rule.manufacturers)) {
            return false;
        }
    }

    if (rule.modelIds && rule.modelIds.length > 0) {
        const matchesModelId = matchesNormalizedString(identity.modelId, rule.modelIds);
        const matchesDefModel = matchesNormalizedString(identity.definitionModel, rule.modelIds);
        if (!matchesModelId && !matchesDefModel) {
            return false;
        }
    }

    if (rule.firmwareBelow !== undefined) {
        if (!isFirmwareBelow(identity.firmwareVersion, rule.firmwareBelow)) {
            return false;
        }
    }

    if (rule.firmwareAtLeast !== undefined) {
        if (!isFirmwareAtLeast(identity.firmwareVersion, rule.firmwareAtLeast)) {
            return false;
        }
    }

    return true;
}

export function getUserDeviceOverride(
    identity: DeviceIdentityForOverride,
    config: UniversalEffectsConfig,
): DeviceOverrideConfig | undefined {
    return config.device_overrides[identity.deviceId] ?? config.device_overrides[identity.friendlyName];
}

export function findMatchingCompatibilityOverrides(
    identity: DeviceIdentityForOverride,
    config: UniversalEffectsConfig,
    customRules: readonly CompatibilityOverrideRule[] = [],
): readonly CompatibilityOverrideRule[] {
    if (!config.compatibility_overrides.enabled) {
        return [];
    }

    const allRules = [...BUILTIN_COMPATIBILITY_OVERRIDES, ...customRules];
    return allRules.filter((rule) => doesOverrideRuleMatch(rule, identity));
}
