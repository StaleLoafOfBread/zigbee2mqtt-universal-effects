import {
    EFFECT_CYCLE_ATTRIBUTES,
    MIN_LIGHT_DISCOVERY_TOPIC_SEGMENTS,
    TOPIC_CONSTANTS,
    UNIVERSAL_EFFECTS,
} from "../constants/index.js";
import type {KeyValue} from "../types/z2m.js";
import {isRecord} from "../utils/guards.js";
import {rewriteSetTopicToUniversal} from "./topic.js";

export interface PatchedDiscoveryResult {
    readonly patched: boolean;
    readonly relativeTopic: string;
    readonly payload: string;
}

function hasAllUniversalEffects(value: unknown): boolean {
    if (!Array.isArray(value)) {
        return false;
    }
    const present = new Set(value.filter((effect): effect is string => typeof effect === "string"));
    return UNIVERSAL_EFFECTS.every((effect) => present.has(effect));
}

/**
 * Appends the universal effects to the list a light already exposes. Replacing it would strip
 * vendor effects (Hue's `stop_hue_effect`, for example) that existing automations and templates
 * test for membership, so the patch is additive.
 */
function mergeEffectLists(existing: unknown): string[] {
    const merged = Array.isArray(existing)
        ? [...new Set(existing.filter((effect): effect is string => typeof effect === "string"))]
        : [];
    for (const effect of UNIVERSAL_EFFECTS) {
        if (!merged.includes(effect)) {
            merged.push(effect);
        }
    }
    return merged;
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
 * Patches an outgoing Zigbee2MQTT Home Assistant light discovery payload to add the
 * universal effects to the light's own list and route light commands through the universal command topic.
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
    const alreadyHasEffects = parsed.effect === true && hasAllUniversalEffects(parsed.effect_list);
    const needsAttributesConfig =
        typeof parsed.state_topic === "string" && typeof parsed.json_attributes_topic !== "string";

    if (alreadyUniversalTopic && alreadyHasEffects && !needsAttributesConfig) {
        return {patched: false, relativeTopic, payload: rawPayload};
    }

    const nextCommandTopic = alreadyUniversalTopic ? commandTopic : rewriteSetTopicToUniversal(commandTopic);
    if (!nextCommandTopic) {
        return {patched: false, relativeTopic, payload: rawPayload};
    }

    const attributesPatch: KeyValue = needsAttributesConfig
        ? {
              json_attributes_topic: parsed.state_topic,
              json_attributes_template:
                  `{{ {'${EFFECT_CYCLE_ATTRIBUTES.DWELL_SECONDS}': value_json.${EFFECT_CYCLE_ATTRIBUTES.DWELL_SECONDS} | default(none), ` +
                  `'${EFFECT_CYCLE_ATTRIBUTES.TRANSITION_SECONDS}': value_json.${EFFECT_CYCLE_ATTRIBUTES.TRANSITION_SECONDS} | default(none), ` +
                  `'${EFFECT_CYCLE_ATTRIBUTES.NEXT_CHANGE}': value_json.${EFFECT_CYCLE_ATTRIBUTES.NEXT_CHANGE} | default(none), ` +
                  `'${EFFECT_CYCLE_ATTRIBUTES.PALETTE_MODE}': value_json.${EFFECT_CYCLE_ATTRIBUTES.PALETTE_MODE} | default(none)} | tojson }}`,
          }
        : {};

    const patchedPayload: KeyValue = {
        ...parsed,
        ...attributesPatch,
        command_topic: nextCommandTopic,
        effect: true,
        effect_list: mergeEffectLists(parsed.effect_list),
    };

    return {
        patched: true,
        relativeTopic,
        payload: JSON.stringify(patchedPayload),
    };
}
