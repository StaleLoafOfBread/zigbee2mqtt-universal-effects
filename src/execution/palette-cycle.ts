import {EFFECT_CYCLE_TIMING, EFFECT_SPEED_LIMITS, NEUTRAL_WHITE_RGB} from "../constants/index.js";
import type {DiagnosticLogger} from "../diagnostics/logger.js";
import {colorsApproximatelyMatch, rgbTupleToNormalizedColor} from "../resolution/color.js";
import type {AnimatedEffectName, EffectMode, NormalizedColor, RgbTuple} from "../types/effects.js";

/**
 * Applies one palette-cycle step: the colour the bulb should now show and how long it should take to
 * fade there.
 */
export type PaletteCycleTickHandler = (color: NormalizedColor, transitionSeconds: number) => Promise<void>;

export interface PaletteCycleStartOptions {
    readonly deviceId: string;
    readonly effectName: AnimatedEffectName;
    readonly palette: readonly RgbTuple[];
    readonly initialColor?: NormalizedColor;
    readonly mode?: EffectMode;
    readonly speed?: number;
    readonly onTick: PaletteCycleTickHandler;
    readonly randomFn?: () => number;
}

interface ActivePaletteCycle {
    readonly deviceId: string;
    readonly effectName: AnimatedEffectName;
    readonly palette: readonly NormalizedColor[];
    readonly mode: EffectMode;
    readonly speedFactor: number;
    readonly onTick: PaletteCycleTickHandler;
    readonly randomFn: () => number;
    currentIndex: number;
    timer?: ReturnType<typeof setTimeout>;
}

function clampUnitInterval(value: number): number {
    return Math.min(1, Math.max(0, value));
}

function randomBetween(min: number, max: number, randomFn: () => number): number {
    return Math.round(min + clampUnitInterval(randomFn()) * (max - min));
}

function pickIndex(count: number, randomFn: () => number): number {
    return Math.min(count - 1, Math.floor(clampUnitInterval(randomFn()) * count));
}

/**
 * Converts the Hue-style 0-1 `effect_speed` into a timing multiplier: 0 runs at a quarter speed
 * (longest dwell), 0.5 keeps the default timing, 1 runs four times faster.
 */
export function resolveCycleSpeedFactor(speed: number | undefined): number {
    const clamped = Math.min(
        EFFECT_SPEED_LIMITS.MAX,
        Math.max(EFFECT_SPEED_LIMITS.MIN, speed ?? EFFECT_SPEED_LIMITS.DEFAULT),
    );
    return Math.pow(16, clamped - 0.5);
}

/** Normalizes a palette once for scheduling; an empty palette falls back to neutral white. */
export function normalizeCyclePalette(palette: readonly RgbTuple[]): readonly NormalizedColor[] {
    if (palette.length === 0) {
        return [rgbTupleToNormalizedColor(NEUTRAL_WHITE_RGB)];
    }
    return palette.map(rgbTupleToNormalizedColor);
}

/**
 * Picks the palette index a bulb starts on. A plan colour that matches a palette entry starts there,
 * so the request and its first command agree; anything else (an explicit user colour) starts at a
 * random palette index, keeping every bulb in a group on its own start colour.
 */
export function pickInitialCycleIndex(
    paletteColors: readonly NormalizedColor[],
    initialColor: NormalizedColor | undefined,
    randomFn: () => number = Math.random,
): number {
    if (initialColor !== undefined) {
        const matchingIndex = paletteColors.findIndex((candidate) =>
            colorsApproximatelyMatch(candidate, initialColor),
        );
        if (matchingIndex >= 0) {
            return matchingIndex;
        }
    }

    return pickIndex(paletteColors.length, randomFn);
}

/**
 * Picks the next palette index. `random` chooses any palette colour other than the one the bulb is
 * showing, so a two-colour palette alternates and a longer one can reach every colour; `sequence`
 * walks the palette in order and wraps around.
 */
export function pickNextCycleIndex(
    paletteColors: readonly NormalizedColor[],
    currentIndex: number,
    mode: EffectMode,
    randomFn: () => number = Math.random,
): number {
    if (paletteColors.length <= 1) {
        return 0;
    }

    if (mode === "sequence") {
        return (currentIndex + 1) % paletteColors.length;
    }

    const currentColor = paletteColors[currentIndex]!;
    const alternatives: number[] = [];
    paletteColors.forEach((candidate, index) => {
        if (!colorsApproximatelyMatch(candidate, currentColor)) {
            alternatives.push(index);
        }
    });

    return alternatives.length > 0 ? alternatives[pickIndex(alternatives.length, randomFn)]! : currentIndex;
}

/**
 * Runs the animated palette effects' per-bulb colour cycling. This is the one module allowed to
 * schedule work: every other effect is a single static command.
 *
 * Each device holds at most one cycle. A cycle moves to its next colour after a random dwell, hands
 * the colour to the executor, then arms the next dwell. `effect_speed` (0-1, like the Hue input)
 * scales both the dwell and the fade, and `effect_mode` chooses between random and sequential
 * colour order. Timers are unref'd so a pending 30-minute step can never hold Zigbee2MQTT open
 * during shutdown, and a failing step is logged and retried on the next dwell instead of escaping
 * the timer callback.
 */
export class PaletteCycleScheduler {
    private readonly cycles = new Map<string, ActivePaletteCycle>();

    constructor(private readonly diagnostics: DiagnosticLogger) {}

    public isActive(deviceId: string): boolean {
        return this.cycles.has(deviceId);
    }

    public get activeDeviceIds(): readonly string[] {
        return [...this.cycles.keys()];
    }

    /**
     * Starts (or restarts) a device's cycle. The first colour is the one already commanded by the
     * request, so the bulb is not sent a redundant command before its first step.
     */
    public start(options: PaletteCycleStartOptions): void {
        this.cancel(options.deviceId);

        const randomFn = options.randomFn ?? Math.random;
        const paletteColors = normalizeCyclePalette(options.palette);
        const cycle: ActivePaletteCycle = {
            deviceId: options.deviceId,
            effectName: options.effectName,
            palette: paletteColors,
            mode: options.mode ?? "random",
            speedFactor: resolveCycleSpeedFactor(options.speed),
            onTick: options.onTick,
            randomFn,
            currentIndex: pickInitialCycleIndex(paletteColors, options.initialColor, randomFn),
        };
        this.cycles.set(options.deviceId, cycle);
        this.arm(cycle);
        this.diagnostics.debug(`Palette cycle (${options.effectName}) started for '${options.deviceId}'.`);
    }

    public cancel(deviceId: string): boolean {
        const cycle = this.cycles.get(deviceId);
        if (!cycle) {
            return false;
        }

        if (cycle.timer !== undefined) {
            clearTimeout(cycle.timer);
        }
        this.cycles.delete(deviceId);
        return true;
    }

    public cancelAll(): void {
        for (const deviceId of [...this.cycles.keys()]) {
            this.cancel(deviceId);
        }
    }

    private arm(cycle: ActivePaletteCycle): void {
        const dwellMs = Math.round(
            randomBetween(
                EFFECT_CYCLE_TIMING.MIN_DWELL_MS,
                EFFECT_CYCLE_TIMING.MAX_DWELL_MS,
                cycle.randomFn,
            ) / cycle.speedFactor,
        );
        const timer = setTimeout(() => {
            void this.advance(cycle);
        }, dwellMs);
        timer.unref?.();
        cycle.timer = timer;
    }

    private async advance(cycle: ActivePaletteCycle): Promise<void> {
        // A restart or cancellation between arming and firing replaces the entry; the stale cycle
        // must not command the bulb or arm itself again.
        if (this.cycles.get(cycle.deviceId) !== cycle) {
            return;
        }

        // Re-pick from the whole palette every step: swapping between two stored colours would trap
        // a three-colour palette in a two-colour loop and never show the third colour.
        cycle.currentIndex = pickNextCycleIndex(
            cycle.palette,
            cycle.currentIndex,
            cycle.mode,
            cycle.randomFn,
        );
        const color = cycle.palette[cycle.currentIndex]!;
        const transitionSeconds = Math.round(
            randomBetween(
                EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS,
                EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS,
                cycle.randomFn,
            ) / cycle.speedFactor,
        );

        try {
            await cycle.onTick(color, transitionSeconds);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            this.diagnostics.error(
                `Palette cycle (${cycle.effectName}) step failed for '${cycle.deviceId}': ${reason}`,
            );
        }

        if (this.cycles.get(cycle.deviceId) !== cycle) {
            return;
        }
        this.arm(cycle);
    }
}
