import type {ColorMode, ColorTempRange, DeviceCapabilities} from "../../types/capabilities.js";

export interface GroupTargetIdentity {
    readonly groupId: number;
    readonly groupName: string;
}

function intersect<T>(lists: readonly (readonly T[])[]): readonly T[] {
    if (lists.length === 0) {
        return [];
    }
    const [first, ...rest] = lists;
    return (first ?? []).filter((value) => rest.every((list) => list.includes(value)));
}

function union(lists: readonly (readonly string[])[]): readonly string[] {
    const result = new Set<string>();
    for (const list of lists) {
        for (const value of list) {
            result.add(value);
        }
    }
    return [...result];
}

/**
 * The colour-temperature window every member can reach. Ranges that do not overlap leave no common
 * white point; the first member's range is kept so the command stays valid for a real bulb instead
 * of falling back to Zigbee2MQTT's widest defaults.
 */
function intersectColorTempRanges(
    ranges: readonly (ColorTempRange | undefined)[],
): ColorTempRange | undefined {
    const defined = ranges.filter((range): range is ColorTempRange => range !== undefined);
    if (defined.length === 0) {
        return undefined;
    }

    const minMireds = Math.max(...defined.map((range) => range.minMireds));
    const maxMireds = Math.min(...defined.map((range) => range.maxMireds));
    return minMireds <= maxMireds ? {minMireds, maxMireds} : defined[0];
}

/**
 * Builds the capability set every member of a group shares: the lowest common solution a single
 * Zigbee groupcast can serve. Used by `effect_group_mode: "group_common"`, where one payload has to
 * be correct for the whole group, so a member never receives a property it cannot render.
 */
export function intersectCapabilities(
    members: readonly DeviceCapabilities[],
    target: GroupTargetIdentity,
): DeviceCapabilities {
    const supportedColorModes = intersect<ColorMode>(members.map((member) => member.supportedColorModes));

    return {
        deviceId: String(target.groupId),
        friendlyName: target.groupName,
        isLight: members.every((member) => member.isLight),
        supportsOnOff: members.every((member) => member.supportsOnOff),
        supportsBrightness: members.every((member) => member.supportsBrightness),
        supportsColorXY: members.every((member) => member.supportsColorXY),
        supportsColorHS: members.every((member) => member.supportsColorHS),
        supportsColor: members.every((member) => member.supportsColor),
        supportsColorTemp: members.every((member) => member.supportsColorTemp),
        ...(members.every((member) => member.supportsColorTemp)
            ? {colorTempRange: intersectColorTempRanges(members.map((member) => member.colorTempRange))}
            : {}),
        supportedColorModes,
        advertisedEffects: intersect(members.map((member) => member.advertisedEffects)),
        supportedNativeEffects: intersect(members.map((member) => member.supportedNativeEffects)),
        unsupportedNativeEffects: union(members.map((member) => member.unsupportedNativeEffects)),
        colorModifiableEffects: intersect(members.map((member) => member.colorModifiableEffects)),
        appliedOverrides: [],
        endpoints: [],
        groupIds: [target.groupId],
    };
}
