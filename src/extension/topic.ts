import {TOPIC_CONSTANTS} from "../constants/index.js";
import type {Z2MEntity, Z2MZigbee} from "../types/z2m.js";

export interface ResolvedTopicTarget {
    readonly entity: Z2MEntity;
    readonly endpointName?: string;
    readonly kind: "universal_effect" | "set";
}

function stripBaseTopic(topic: string, baseTopic: string): string | undefined {
    const prefix = `${baseTopic}/`;
    if (!topic.startsWith(prefix)) {
        return undefined;
    }
    return topic.slice(prefix.length);
}

/**
 * Resolves a path like `<entity_name>` or `<entity_name>/<endpoint>` against Zigbee2MQTT,
 * supporting friendly names that contain forward slashes.
 */
function resolveEntityAndEndpoint(
    zigbee: Z2MZigbee,
    entityPath: string,
): {readonly entity: Z2MEntity; readonly endpointName?: string} | undefined {
    const direct = zigbee.resolveEntity(entityPath);
    if (direct) {
        return {entity: direct};
    }

    const lastSlash = entityPath.lastIndexOf("/");
    if (lastSlash <= 0) {
        return undefined;
    }

    const parentPath = entityPath.slice(0, lastSlash);
    const endpointName = entityPath.slice(lastSlash + 1);
    const parentEntity = zigbee.resolveEntity(parentPath);

    if (!parentEntity || endpointName.length === 0) {
        return undefined;
    }

    return {entity: parentEntity, endpointName};
}

export function parseCommandTopic(
    topic: string,
    baseTopic: string,
    zigbee: Z2MZigbee,
): ResolvedTopicTarget | undefined {
    const relative = stripBaseTopic(topic, baseTopic);
    if (!relative) {
        return undefined;
    }

    const universalSuffix = `/${TOPIC_CONSTANTS.UNIVERSAL_COMMAND_SEGMENT}`;
    if (relative.endsWith(universalSuffix)) {
        const entityPath = relative.slice(0, -universalSuffix.length);
        const resolved = resolveEntityAndEndpoint(zigbee, entityPath);
        return resolved ? {...resolved, kind: "universal_effect"} : undefined;
    }

    const setSuffix = `/${TOPIC_CONSTANTS.SET_SEGMENT}`;
    if (relative.endsWith(setSuffix)) {
        const entityPath = relative.slice(0, -setSuffix.length);
        const resolved = resolveEntityAndEndpoint(zigbee, entityPath);
        return resolved ? {...resolved, kind: "set"} : undefined;
    }

    return undefined;
}

export function parseAvailabilityTopic(
    topic: string,
    baseTopic: string,
    zigbee: Z2MZigbee,
): Z2MEntity | undefined {
    const relative = stripBaseTopic(topic, baseTopic);
    if (!relative) {
        return undefined;
    }

    const availabilitySuffix = `/${TOPIC_CONSTANTS.AVAILABILITY_SEGMENT}`;
    if (!relative.endsWith(availabilitySuffix)) {
        return undefined;
    }

    const entityName = relative.slice(0, -availabilitySuffix.length);
    return zigbee.resolveEntity(entityName);
}

export function toStandardSetTopic(baseTopic: string, entityName: string, endpointName?: string): string {
    return endpointName
        ? `${baseTopic}/${entityName}/${endpointName}/${TOPIC_CONSTANTS.SET_SEGMENT}`
        : `${baseTopic}/${entityName}/${TOPIC_CONSTANTS.SET_SEGMENT}`;
}

export function rewriteSetTopicToUniversal(commandTopic: string): string | undefined {
    const setSuffix = `/${TOPIC_CONSTANTS.SET_SEGMENT}`;
    if (!commandTopic.endsWith(setSuffix)) {
        return undefined;
    }
    return `${commandTopic.slice(0, -setSuffix.length)}/${TOPIC_CONSTANTS.UNIVERSAL_COMMAND_SEGMENT}`;
}
