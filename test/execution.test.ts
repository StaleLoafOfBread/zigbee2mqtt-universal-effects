import {describe, expect, it} from "vitest";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {DiagnosticLogger, formatExecutionReport} from "../src/diagnostics/logger.js";
import {deduplicatePayloadForDevice} from "../src/core/planning/deduplication.js";
import {EffectExecutor} from "../src/execution/executor.js";
import {parseEffectRequest} from "../src/core/resolution/color.js";
import {LogicalStateStore} from "../src/state/logical-state.js";
import {
    createIkeaRgbBulb,
    createMockRuntime,
    createNewHueBulb,
    RecordingTransport,
} from "./fixtures.js";

describe("Command Deduplication, Restart Semantics & Diagnostics", () => {
    it("strips already-matching properties and skips completely satisfied static commands", () => {
        const dedupPartial = deduplicatePayloadForDevice(
            {state: "ON", color: {r: 46, g: 0, b: 165}, brightness: 178},
            {state: "ON", color: {r: 10, g: 10, b: 10}, brightness: 178},
            false,
        );
        expect(dedupPartial.skipped).toBe(false);
        expect(dedupPartial.payload).toEqual({color: {r: 46, g: 0, b: 165}});
        expect(dedupPartial.removedKeys).toContain("brightness");

        const dedupAll = deduplicatePayloadForDevice(
            {state: "ON", color: {r: 46, g: 0, b: 165}, brightness: 178},
            {state: "ON", color: {r: 46, g: 0, b: 165}, brightness: 178},
            false,
        );
        expect(dedupAll.skipped).toBe(true);
    });

    it("never strips properties when turning a bulb on from OFF", () => {
        const result = deduplicatePayloadForDevice(
            {state: "ON", color: {r: 46, g: 0, b: 165}, brightness: 178},
            {state: "OFF", color: {r: 46, g: 0, b: 165}, brightness: 178},
            false,
        );
        expect(result.skipped).toBe(false);
        expect(result.payload).toEqual({state: "ON", color: {r: 46, g: 0, b: 165}, brightness: 178});
    });

    it("preserves explicit effect restart semantics even when effect is already active", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        runtime.physicalStates.set(hue.ID, {state: "ON", effect: "cosmos"});
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        // Without restart: deduplicated.
        const firstReport = await executor.execute(hue, parseEffectRequest({effect: "cosmos"})!);
        expect(firstReport.deduplicatedCount).toBe(1);
        expect(transport.commands).toHaveLength(0);

        // With explicit restart: command is sent.
        const restartReport = await executor.execute(
            hue,
            parseEffectRequest({effect: "cosmos", restart: true})!,
        );
        expect(restartReport.deduplicatedCount).toBe(0);
        expect(restartReport.individualCommandsSent).toBe(1);
        expect(transport.commands).toHaveLength(1);
        expect(transport.commands[0]?.payload).toEqual({effect: "cosmos"});
    });

    it("warns once when discovery finds a native effect that an animated palette overrides", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore: new LogicalStateStore(),
            transport: new RecordingTransport(),
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(hue, parseEffectRequest({effect: "prism"})!);
        await executor.execute(hue, parseEffectRequest({effect: "prism", restart: true})!);
        executor.invalidateCapabilityCache(hue.ieeeAddr);
        await executor.execute(hue, parseEffectRequest({effect: "prism"})!);

        const warnings = runtime.logs.filter(
            (entry) => entry.level === "warn" && entry.message.includes("Native effect 'prism'"),
        );
        expect(warnings).toHaveLength(1);
        executor.cancelEffectCycle();
    });

    it("marks logical state failed when command transport rejects", async () => {
        const ikea = createIkeaRgbBulb("0x01", "Broken Bulb", []);
        const runtime = createMockRuntime([ikea]);
        const transport = new RecordingTransport();
        transport.failForTargets.add("0x01");
        const stateStore = new LogicalStateStore();
        const config = validateConfig({palette_selection: {strategy: "first"}});

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "debug"),
        });

        const report = await executor.execute(ikea, parseEffectRequest({effect: "cosmos"})!);
        expect(report.failedCount).toBe(1);
        expect(stateStore.getDeviceState("0x01")?.command_status).toBe("failed");
        expect(stateStore.getDeviceState("0x01")?.requested_effect).toBeNull();

        const formatted = formatExecutionReport(report, true);
        expect(formatted).toContain("Universal Effects:");
        expect(formatted).toContain("Request: cosmos");
        expect(formatted).toContain("Broken Bulb");
        expect(formatted).toContain("Failed commands: 1");
    });
});
