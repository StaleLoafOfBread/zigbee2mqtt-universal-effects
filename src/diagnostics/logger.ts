import type {LogLevel, NormalizedColor} from "../types/effects.js";
import type {DiscoveryExplanation, ExecutionReport, ResolvedEffectPlan} from "../types/execution.js";
import type {Z2MLogger} from "../types/z2m.js";

const LOG_LEVEL_WEIGHT: Readonly<Record<LogLevel, number>> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
};

const STRATEGY_DISPLAY_LABELS: Readonly<Record<ResolvedEffectPlan["renderingStrategy"], string>> = {
    native: "native",
    native_substitution: "native substitution",
    basic_rgb: "basic RGB",
    tunable_white: "tunable white",
    brightness_only: "brightness only",
    on_off: "on/off only",
};

function formatColor(color: NormalizedColor | undefined): string | undefined {
    if (!color) {
        return undefined;
    }
    switch (color.format) {
        case "rgb":
            return `[${color.value.r}, ${color.value.g}, ${color.value.b}]`;
        case "xy":
            return `xy(${color.value.x}, ${color.value.y})`;
        case "hs":
            return `hs(${color.value.hue}, ${color.value.saturation})`;
        case "hex":
            return color.value.hex;
    }
}

export function formatExecutionReport(report: ExecutionReport, includeDebugDetails: boolean): string {
    const lines: string[] = [
        "Universal Effects:",
        `    Request: ${report.requestedEffect}`,
        `    Target: ${report.targetName} (${report.targetType})`,
        ...(report.groupMode !== undefined ? [`    Group mode: ${report.groupMode}`] : []),
        "",
        "    Devices:",
    ];

    for (const plan of report.resolvedPlans) {
        lines.push(`        ${plan.friendlyName}:`);
        lines.push(`            Strategy: ${STRATEGY_DISPLAY_LABELS[plan.renderingStrategy]}`);
        if (plan.physicalEffect) {
            lines.push(`            Physical effect: ${plan.physicalEffect}`);
        }
        const formattedColor = formatColor(plan.selectedColor);
        if (formattedColor) {
            const sourceTag = plan.userColorTookPrecedence ? " (user color)" : " (palette)";
            lines.push(`            Color: ${formattedColor}${sourceTag}`);
        }
        if (plan.unsupportedUserColor) {
            // Not "using fallback": the native tier can also drop a colour while keeping its own
            // command, so name the limitation instead of the remedy.
            lines.push("            Note: Explicit user color not applied: this strategy cannot use it");
        }
        if (plan.selectedColorTemperatureMireds !== undefined) {
            lines.push(`            Color temperature: ${plan.selectedColorTemperatureMireds} mireds`);
        }
        if (plan.selectedBrightness !== undefined) {
            lines.push(`            Brightness: ${plan.selectedBrightness}`);
        }
        if (includeDebugDetails) {
            lines.push(`            Capabilities: modes=[${plan.capabilities.supportedColorModes.join(", ")}], native=[${plan.capabilities.supportedNativeEffects.join(", ")}]`);
            if (plan.appliedOverrides.length > 0) {
                lines.push(`            Overrides: [${plan.appliedOverrides.join(", ")}]`);
            }
        }
    }

    if (report.unavailableDeviceIds.length > 0) {
        lines.push(`        Unavailable devices: [${report.unavailableDeviceIds.join(", ")}]`);
    }

    lines.push("");
    lines.push("    Execution:");
    lines.push(`        Zigbee group commands: ${report.zigbeeGroupCommandsSent}`);
    lines.push(`        Individual commands: ${report.individualCommandsSent}`);
    if (report.deduplicatedCount > 0) {
        lines.push(`        Deduplicated batches: ${report.deduplicatedCount}`);
    }
    if (report.failedCount > 0) {
        lines.push(`        Failed commands: ${report.failedCount}`);
    }
    lines.push("");
    lines.push("    Logical effect:");
    lines.push(`        ${report.requestedEffect}`);

    return lines.join("\n");
}

function formatEffectsList(effects: readonly string[]): string {
    return effects.length === 0 ? "none" : `[${effects.join(", ")}]`;
}

/**
 * Renders a discovery answer: everything capability discovery found, then (when an effect was
 * asked about) each rendering tier in the order it was attempted, with why a stronger tier lost.
 */
export function formatDiscoveryExplanation(explanation: DiscoveryExplanation): string {
    const caps = explanation.capabilities;
    const lines: string[] = [
        `Capability discovery for '${caps.friendlyName}':`,
        `    Device: ${caps.deviceId}`,
        `    Model: ${caps.manufacturer ?? "unknown"} ${caps.definitionModel ?? caps.modelId ?? "unknown"}`,
        `    Firmware: ${caps.firmwareVersion ?? "unknown"}`,
        `    Light: ${caps.isLight ? "yes" : "no"}`,
        `    Availability: ${explanation.available ? "online" : "offline (requests are skipped)"}`,
        `    Color modes: [${caps.supportedColorModes.join(", ")}]`,
        `    On/off: ${caps.supportsOnOff ? "yes" : "no"}, brightness: ${caps.supportsBrightness ? "yes" : "no"}, ` +
            `color: ${caps.supportsColor ? "yes" : "no"}, color temperature: ${caps.supportsColorTemp ? "yes" : "no"}`,
    ];

    if (caps.colorTempRange) {
        lines.push(`    Color temperature range: ${caps.colorTempRange.minMireds}-${caps.colorTempRange.maxMireds} mireds`);
    }

    lines.push(
        `    Advertised effects: ${formatEffectsList(caps.advertisedEffects)}`,
        `    Supported native effects: ${formatEffectsList(caps.supportedNativeEffects)}`,
        `    Unsupported native effects: ${formatEffectsList(caps.unsupportedNativeEffects)}`,
        `    Color-modifiable effects: ${formatEffectsList(caps.colorModifiableEffects)}`,
        `    Applied overrides: ${formatEffectsList(caps.appliedOverrides)}`,
        `    Endpoints: ${formatEffectsList(caps.endpoints)}`,
        `    Group IDs: ${formatEffectsList(caps.groupIds.map(String))}`,
    );

    const resolution = explanation.resolution;
    if (!resolution) {
        return lines.join("\n");
    }

    lines.push("", "    Rendering strategy:");
    for (const step of resolution.steps) {
        const label = STRATEGY_DISPLAY_LABELS[step.strategy];
        lines.push(
            step.outcome === "selected"
                ? `        selected   ${label}`
                : `        rejected   ${label}: ${step.reason ?? "not viable for this device"}`,
        );
    }
    if (resolution.selectedStrategy === undefined) {
        // Resolution stopped before any tier could apply, e.g. an unknown effect name.
        lines.push(`        no strategy applied: ${resolution.reason ?? "none"}`);
    }

    return lines.join("\n");
}

export class DiagnosticLogger {
    constructor(
        private readonly logger: Z2MLogger | undefined,
        private readonly minLevel: LogLevel,
    ) {}

    private shouldLog(level: LogLevel): boolean {
        return LOG_LEVEL_WEIGHT[level] >= LOG_LEVEL_WEIGHT[this.minLevel];
    }

    public debug(message: string): void {
        if (this.shouldLog("debug")) {
            this.logger?.debug(`[universal-effects] ${message}`);
        }
    }

    public info(message: string): void {
        if (this.shouldLog("info")) {
            this.logger?.info(`[universal-effects] ${message}`);
        }
    }

    public warn(message: string): void {
        if (this.shouldLog("warn")) {
            const warnFn = this.logger?.warning ?? this.logger?.warn;
            warnFn?.call(this.logger, `[universal-effects] ${message}`);
        }
    }

    public error(message: string): void {
        if (this.shouldLog("error")) {
            this.logger?.error(`[universal-effects] ${message}`);
        }
    }

    /**
     * Mirrors `logExecutionReport`: a compact line at info, the full tier-by-tier report only at
     * debug, so one group query cannot flood the default log level with a block per member.
     */
    public logDiscoveryExplanation(explanation: DiscoveryExplanation): void {
        if (this.shouldLog("debug")) {
            this.debug(formatDiscoveryExplanation(explanation));
            return;
        }

        const caps = explanation.capabilities;
        const resolution = explanation.resolution;
        // A typo'd effect name is the common failure, so the reason belongs in the info line too.
        const strategy = !resolution
            ? "not requested"
            : resolution.selectedStrategy
              ? STRATEGY_DISPLAY_LABELS[resolution.selectedStrategy]
              : `none (${resolution.reason ?? "unknown"})`;

        this.info(
            `Discovered '${caps.friendlyName}': modes=[${caps.supportedColorModes.join(", ")}], ` +
                `native=[${caps.supportedNativeEffects.join(", ")}], strategy=${strategy}` +
                (explanation.available ? "" : ", offline"),
        );
    }

    public logExecutionReport(report: ExecutionReport): void {
        const isDebug = this.shouldLog("debug");
        if (report.failedCount > 0) {
            this.error(formatExecutionReport(report, isDebug));
            return;
        }
        if (isDebug) {
            this.debug(formatExecutionReport(report, true));
            return;
        }
        this.info(
            `Resolved '${report.requestedEffect}' for '${report.targetName}': ` +
                `devices=${report.resolvedPlans.length}, groupCmds=${report.zigbeeGroupCommandsSent}, ` +
                `individualCmds=${report.individualCommandsSent}, deduplicated=${report.deduplicatedCount}` +
                (report.groupMode !== undefined ? `, mode=${report.groupMode}` : ""),
        );
    }
}
