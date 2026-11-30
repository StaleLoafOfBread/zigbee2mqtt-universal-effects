import type {DeviceCapabilities} from "./capabilities.js";
import type {NormalizedColor, RenderingStrategy, UniversalEffectName} from "./effects.js";

export interface PhysicalCommandPayload {
    state?: "ON" | "OFF";
    effect?: string;
    color?: {r: number; g: number; b: number} | {x: number; y: number} | {hue: number; saturation: number} | {hex: string};
    color_temp?: number;
    brightness?: number;
    transition?: number;
    [key: string]: unknown;
}

export interface ResolvedEffectPlan {
    readonly deviceId: string;
    readonly friendlyName: string;
    readonly endpointName?: string;
    readonly requestedEffect: UniversalEffectName;
    readonly renderingStrategy: RenderingStrategy;
    readonly physicalEffect: string | null;
    readonly payload: PhysicalCommandPayload;
    readonly selectedColor?: NormalizedColor;
    readonly selectedBrightness?: number;
    readonly selectedColorTemperatureMireds?: number;
    readonly userColorTookPrecedence: boolean;
    readonly unsupportedUserColor: boolean;
    readonly appliedOverrides: readonly string[];
    readonly capabilities: DeviceCapabilities;
    readonly skippedReason?: string;
}

export interface ExecutionBatch {
    readonly kind: "zigbee_group" | "individual";
    readonly targetId: string | number;
    readonly targetName: string;
    readonly endpointName?: string;
    readonly payload: PhysicalCommandPayload;
    readonly memberPlans: readonly ResolvedEffectPlan[];
    readonly skippedByDeduplication: boolean;
}

export interface ExecutionCommandResult {
    readonly batch: ExecutionBatch;
    readonly success: boolean;
    readonly error?: string;
}

export interface ExecutionReport {
    readonly requestedEffect: string;
    readonly targetName: string;
    readonly targetType: "device" | "group";
    readonly resolvedPlans: readonly ResolvedEffectPlan[];
    readonly unavailableDeviceIds: readonly string[];
    readonly batches: readonly ExecutionBatch[];
    readonly results: readonly ExecutionCommandResult[];
    readonly zigbeeGroupCommandsSent: number;
    readonly individualCommandsSent: number;
    readonly deduplicatedCount: number;
    readonly failedCount: number;
}

export interface CommandTransport {
    sendDeviceCommand(
        deviceId: string,
        friendlyName: string,
        payload: PhysicalCommandPayload,
        endpointName?: string,
    ): Promise<void>;
    sendGroupCommand(
        groupId: number,
        groupName: string,
        payload: PhysicalCommandPayload,
    ): Promise<void>;
}
