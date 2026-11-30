import type {UniversalEffectName} from "./effects.js";

export type ColorMode = "xy" | "hs" | "color_temp" | "brightness" | "onoff";

export interface ColorTempRange {
    readonly minMireds: number;
    readonly maxMireds: number;
}

export interface DeviceCapabilities {
    readonly deviceId: string;
    readonly friendlyName: string;
    readonly manufacturer?: string;
    readonly modelId?: string;
    readonly definitionModel?: string;
    readonly firmwareVersion?: string;
    readonly isLight: boolean;
    readonly supportsOnOff: boolean;
    readonly supportsBrightness: boolean;
    readonly supportsColorXY: boolean;
    readonly supportsColorHS: boolean;
    readonly supportsColor: boolean;
    readonly supportsColorTemp: boolean;
    readonly colorTempRange?: ColorTempRange;
    readonly supportedColorModes: readonly ColorMode[];
    readonly advertisedEffects: readonly string[];
    readonly supportedNativeEffects: readonly string[];
    readonly unsupportedNativeEffects: readonly string[];
    readonly colorModifiableEffects: readonly string[];
    readonly appliedOverrides: readonly string[];
    readonly endpoints: readonly string[];
    readonly groupIds: readonly number[];
}

export interface CompatibilityOverrideRule {
    readonly id: string;
    readonly description: string;
    readonly manufacturers?: readonly string[];
    readonly modelIds?: readonly string[];
    readonly firmwareBelow?: string;
    readonly firmwareAtLeast?: string;
    readonly unsupportedEffects?: readonly string[];
    readonly colorModifiableEffects?: readonly string[];
    readonly preferredSubstitutions?: Readonly<Partial<Record<UniversalEffectName, UniversalEffectName>>>;
    readonly overrideCapabilities?: {
        readonly supportsColor?: boolean;
        readonly supportsColorTemp?: boolean;
        readonly supportsBrightness?: boolean;
    };
}
