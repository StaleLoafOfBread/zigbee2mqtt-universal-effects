import {MIN_LIGHT_DISCOVERY_TOPIC_SEGMENTS, TOPIC_CONSTANTS, UNIVERSAL_EFFECTS} from "../constants/index.js";
import type {KeyValue} from "../types/z2m.js";
import {isRecord} from "../utils/guards.js";
import {rewriteSetTopicToUniversal} from "./topic.js";

export interface PatchedDiscoveryResult {
    readonly patched: boolean;
    readonly relativeTopic: string;
    readonly payload: string;
}

function hasExactUniversalEffectList(value: unknown): boolean {
    if (!Array.isArray(value) || value.length !== UNIVERSAL_EFFECTS.length) {
        return false;
    }
    return UNIVERSAL_EFFECTS.every((effect, index) => value[index] === effect);
}

/**
 * Extracts the relative Home Assistant discovery topic (`light/<id>/<object_id>/config`)
 * from either a full topic (`homeassistant/light/.../config`) or a relative topic.
 */
export function extractLightDiscoveryRelativeTopic(
    topic: string,
    discoveryPrefix: string,
): string | undefined {
    const prefix = `${discoveryPrefix}/`;
    const relative = topic.startsWith(prefix) ? topic.slice(prefix.length) : topic;

    const segments = relative.split("/");
    if (
        segments.length < MIN_LIGHT_DISCOVERY_TOPIC_SEGMENTS ||
        segments[0] !== TOPIC_CONSTANTS.HA_LIGHT_COMPONENT ||
        segments[segments.length - 1] !== TOPIC_CONSTANTS.HA_CONFIG_SEGMENT
    ) {
        return undefined;
    }

    return relative;
}

/**
 * Patches an outgoing Zigbee2MQTT Home Assistant light discovery payload to expose the
 * universal effects list and route light commands through the extension's universal command topic.
 * Returns `patched: false` if the message is empty (removal), invalid, or already patched to
 * prevent MQTT feedback loops.
 */
export function patchLightDiscoveryMessage(
    topic: string,
    rawPayload: string,
    discoveryPrefix: string,
    baseTopic: string,
): PatchedDiscoveryResult | undefined {
    const relativeTopic = extractLightDiscoveryRelativeTopic(topic, discoveryPrefix);
    if (!relativeTopic) {
        return undefined;
    }

    // Empty payloads represent Home Assistant entity removal; never re-publish them.
    if (!rawPayload || rawPayload.trim().length === 0) {
        return {patched: false, relativeTopic, payload: rawPayload};
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawPayload);
    } catch {
        return undefined;
    }

    if (!isRecord(parsed)) {
        return undefined;
    }

    const commandTopic = typeof parsed.command_topic === "string" ? parsed.command_topic : undefined;
    if (!commandTopic || !commandTopic.startsWith(`${baseTopic}/`)) {
        return {patched: false, relativeTopic, payload: rawPayload};
    }

    const universalSuffix = `/${TOPIC_CONSTANTS.UNIVERSAL_COMMAND_SEGMENT}`;
    const alreadyUniversalTopic = commandTopic.endsWith(universalSuffix);
    const alreadyHasEffects = parsed.effect === true && hasExactUniversalEffectList(parsed.effect_list);

    if (alreadyUniversalTopic && alreadyHasEffects) {
        return {patched: false, relativeTopic, payload: rawPayload};
    }

    const nextCommandTopic = alreadyUniversalTopic ? commandTopic : rewriteSetTopicToUniversal(commandTopic);
    if (!nextCommandTopic) {
        return {patched: false, relativeTopic, payload: rawPayload};
    }

    const patchedPayload: KeyValue = {
        ...parsed,
        command_topic: nextCommandTopic,
        effect: true,
        effect_list: [...UNIVERSAL_EFFECTS],
    };

    return {
        patched: true,
        relativeTopic,
        payload: JSON.stringify(patchedPayload),
    };
}
