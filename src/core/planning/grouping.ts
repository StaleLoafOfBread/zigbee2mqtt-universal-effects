import {LIGHT_PROPERTY, MIN_ZIGBEE_GROUP_MEMBERS} from "../../constants/index.js";
import type {DeviceCapabilities} from "../../types/capabilities.js";
import type {UniversalEffectsConfig} from "../../types/config.js";
import type {ExecutionBatch, PhysicalCommandPayload, ResolvedEffectPlan} from "../../types/execution.js";
import type {KeyValue, Z2MGroup} from "../../types/z2m.js";
import {deduplicatePayloadForDevice, deduplicatePayloadForGroup} from "./deduplication.js";

export interface BatchPlanningOptions {
    readonly config: UniversalEffectsConfig;
    readonly targetGroup?: Z2MGroup;
    readonly availableGroups: readonly Z2MGroup[];
    readonly getPhysicalState: (deviceId: string) => KeyValue | undefined;
    readonly unavailableDeviceIds?: ReadonlySet<string>;
    readonly allowEffectRestart: boolean;
    /** Keeps every plan on its own command, even when the group could serve them at once. */
    readonly forceIndividual?: boolean;
}

export interface GroupBatchOptions {
    readonly config: UniversalEffectsConfig;
    readonly getPhysicalState: (deviceId: string) => KeyValue | undefined;
    readonly allowEffectRestart: boolean;
}

function stableSerialize(value: unknown): string {
    if (value === null || typeof value !== "object") {
        // JSON.stringify yields undefined for values it cannot represent (undefined, functions,
        // symbols); a marker keeps the partition key a string for every input.
        return JSON.stringify(value) ?? "undefined";
    }

    if (Array.isArray(value)) {
        return `[${value.map(stableSerialize).join(",")}]`;
    }

    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entryVal]) => entryVal !== undefined)
        .sort(([a], [b]) => a.localeCompare(b));

    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`).join(",")}}`;
}

export function buildCompatibilityKey(plan: ResolvedEffectPlan): string {
    return `${plan.endpointName ?? ""}|${stableSerialize(plan.payload)}`;
}

function effectCommandIdentity(capabilities: DeviceCapabilities): string {
    return [
        capabilities.manufacturer ?? "",
        capabilities.modelId ?? "",
        capabilities.definitionModel ?? "",
        capabilities.firmwareVersion ?? "",
    ].join("|");
}

/**
 * Zigbee2MQTT's Hue native-control path sends group effect commands through a
 * manufacturer-specific cluster. Some members of a mixed-model group ignore that command, so an
 * effect command can use a shared groupcast only when every member has the same identity.
 */
export function shareEffectCommandCompatibility(capabilities: readonly DeviceCapabilities[]): boolean {
    const first = capabilities[0];
    if (first === undefined) {
        return true;
    }
    const identity = effectCommandIdentity(first);
    return capabilities.every((capabilitiesItem) => effectCommandIdentity(capabilitiesItem) === identity);
}

function collectGroupMemberIds(group: Z2MGroup): Set<string> {
    const ids = new Set<string>();
    for (const device of group.membersDevices()) {
        ids.add(device.ieeeAddr);
    }
    return ids;
}

/**
 * Checks whether a Zigbee group can safely execute a partition's command without sending
 * an unsupported or unintended command to any other available member of that group.
 */
function canGroupServePartition(
    group: Z2MGroup,
    partitionDeviceIds: ReadonlySet<string>,
    unavailableDeviceIds: ReadonlySet<string>,
): boolean {
    const groupMembers = collectGroupMemberIds(group);
    if (groupMembers.size < MIN_ZIGBEE_GROUP_MEMBERS) {
        return false;
    }

    for (const targetId of partitionDeviceIds) {
        if (!groupMembers.has(targetId)) {
            return false;
        }
    }

    for (const memberId of groupMembers) {
        if (!partitionDeviceIds.has(memberId) && !unavailableDeviceIds.has(memberId)) {
            return false;
        }
    }

    return true;
}

function findMatchingZigbeeGroup(
    partitionPlans: readonly ResolvedEffectPlan[],
    options: BatchPlanningOptions,
): Z2MGroup | undefined {
    // Endpoint-qualified commands cannot be reliably represented by a generic Zigbee groupcast
    // unless the group endpoints match; keep endpoint-qualified plans individual.
    if (partitionPlans.some((plan) => plan.endpointName !== undefined)) {
        return undefined;
    }

    const partitionDeviceIds = new Set(partitionPlans.map((plan) => plan.deviceId));
    if (partitionDeviceIds.size < MIN_ZIGBEE_GROUP_MEMBERS) {
        return undefined;
    }

    const hasEffectCommand = partitionPlans.some(
        (plan) => typeof plan.payload[LIGHT_PROPERTY.EFFECT] === "string",
    );
    if (
        hasEffectCommand &&
        !shareEffectCommandCompatibility(partitionPlans.map((plan) => plan.capabilities))
    ) {
        return undefined;
    }

    const unavailable = options.unavailableDeviceIds ?? new Set<string>();

    if (options.targetGroup && canGroupServePartition(options.targetGroup, partitionDeviceIds, unavailable)) {
        return options.targetGroup;
    }

    for (const group of options.availableGroups) {
        if (options.targetGroup && group.ID === options.targetGroup.ID) {
            continue;
        }
        if (canGroupServePartition(group, partitionDeviceIds, unavailable)) {
            return group;
        }
    }

    return undefined;
}

function buildIndividualBatches(
    plans: readonly ResolvedEffectPlan[],
    options: BatchPlanningOptions,
): ExecutionBatch[] {
    const batches: ExecutionBatch[] = [];

    for (const plan of plans) {
        let finalPayload: PhysicalCommandPayload = {...plan.payload};
        let skipped = false;

        if (options.config.group_optimization.deduplicate_commands) {
            const currentState = options.getPhysicalState(plan.deviceId);
            const dedup = deduplicatePayloadForDevice(finalPayload, currentState, options.allowEffectRestart);
            finalPayload = dedup.payload;
            skipped = dedup.skipped;
        }

        batches.push({
            kind: "individual",
            targetId: plan.deviceId,
            targetName: plan.friendlyName,
            endpointName: plan.endpointName,
            payload: finalPayload,
            memberPlans: [plan],
            skippedByDeduplication: skipped,
        });
    }

    return batches;
}

/**
 * Partitions resolved device effect plans by actual resolved physical command compatibility
 * and builds minimal Zigbee groupcast and individual exception execution batches.
 */
export function planExecutionBatches(
    plans: readonly ResolvedEffectPlan[],
    options: BatchPlanningOptions,
): readonly ExecutionBatch[] {
    if (plans.length === 0) {
        return [];
    }

    const partitions = new Map<string, ResolvedEffectPlan[]>();
    for (const plan of plans) {
        const key = buildCompatibilityKey(plan);
        const existing = partitions.get(key);
        if (existing) {
            existing.push(plan);
        } else {
            partitions.set(key, [plan]);
        }
    }

    const batches: ExecutionBatch[] = [];
    const useZigbeeGroups =
        options.forceIndividual !== true &&
        options.config.group_optimization.enabled &&
        options.config.group_optimization.prefer_zigbee_group_commands;

    for (const partitionPlans of partitions.values()) {
        const matchingGroup = useZigbeeGroups ? findMatchingZigbeeGroup(partitionPlans, options) : undefined;

        if (!matchingGroup) {
            batches.push(...buildIndividualBatches(partitionPlans, options));
            continue;
        }

        let groupPayload: PhysicalCommandPayload = {...partitionPlans[0]!.payload};
        let skipped = false;

        if (options.config.group_optimization.deduplicate_commands) {
            const memberStates = partitionPlans.map((plan) => options.getPhysicalState(plan.deviceId));
            const dedup = deduplicatePayloadForGroup(groupPayload, memberStates, options.allowEffectRestart);
            groupPayload = dedup.payload;
            skipped = dedup.skipped;
        }

        batches.push({
            kind: "zigbee_group",
            targetId: matchingGroup.ID,
            targetName: matchingGroup.name,
            payload: groupPayload,
            memberPlans: partitionPlans,
            skippedByDeduplication: skipped,
        });
    }

    return batches;
}

/**
 * Builds the one group command a `group_common` request executes: a single payload resolved from the
 * capabilities every member shares, addressed to the Zigbee group. Every member plan carries that
 * same payload so each bulb's logical state is still recorded separately.
 */
export function planGroupBatch(
    plans: readonly ResolvedEffectPlan[],
    group: Z2MGroup,
    options: GroupBatchOptions,
): ExecutionBatch {
    const first = plans[0];
    if (first === undefined) {
        throw new Error(`Cannot build a group batch for '${group.name}' without a resolved plan.`);
    }

    let payload: PhysicalCommandPayload = {...first.payload};
    let skipped = false;

    if (options.config.group_optimization.deduplicate_commands) {
        const memberStates = plans.map((plan) => options.getPhysicalState(plan.deviceId));
        const dedup = deduplicatePayloadForGroup(payload, memberStates, options.allowEffectRestart);
        payload = dedup.payload;
        skipped = dedup.skipped;
    }

    return {
        kind: "zigbee_group",
        targetId: group.ID,
        targetName: group.name,
        payload,
        memberPlans: plans,
        skippedByDeduplication: skipped,
    };
}
