import {EFFECT_CYCLE_TIMING, EFFECT_SPEED_LIMITS, NEUTRAL_WHITE_RGB} from "../constants/index.js";
import type {DiagnosticLogger} from "../diagnostics/logger.js";
import {colorsApproximatelyMatch, rgbTupleToNormalizedColor} from "../core/resolution/color.js";
import type {
    EffectMode,
    EffectPaletteMode,
    NormalizedColor,
    PaletteCycleTiming,
    RgbTuple,
    UniversalEffectName,
} from "../types/effects.js";

/**
 * Applies one palette-cycle step: the colour the bulb should now show and how long it should take to
 * fade there.
 */
export type PaletteCycleTickHandler = (color: NormalizedColor, transitionSeconds: number) => Promise<void>;

/**
 * Chooses the palette index a step moves to. Injected so a group request can coordinate its members
 * and keep every bulb from landing on the same colour; defaults to `pickNextCycleIndex`.
 */
export type PaletteCycleIndexPicker = (
    palette: readonly NormalizedColor[],
    currentIndex: number,
    colorsInUse: readonly NormalizedColor[],
    mode: EffectMode,
    randomFn: () => number,
    globalColorsInUse?: readonly NormalizedColor[],
) => number;

export interface PaletteCycleStartOptions {
    readonly deviceId: string;
    readonly effectName: UniversalEffectName;
    readonly palette: readonly RgbTuple[];
    readonly initialColor?: NormalizedColor;
    readonly mode?: EffectMode;
    readonly paletteMode?: EffectPaletteMode;
    readonly speed?: number;
    readonly timing?: PaletteCycleTiming;
    /**
     * Every colour the group is currently showing, including this bulb, read fresh on each step.
     * `random` counts how many entries show each palette colour and picks the least-used one. Omit
     * it for a cycle that runs alone; the scheduler then counts only the colour it is showing.
     */
    readonly colorsInUse?: () => readonly NormalizedColor[];
    /**
     * Every colour currently showing globally across all active cycles, read fresh on each step
     * to break area-level ties.
     */
    readonly globalColorsInUse?: () => readonly NormalizedColor[];
    readonly onTick: PaletteCycleTickHandler;
    readonly randomFn?: () => number;
    readonly nextIndexPicker?: PaletteCycleIndexPicker;
    readonly useShortInitialDwell?: boolean;
}

export interface PaletteCycleTimingInfo {
    readonly effectName: UniversalEffectName;
    readonly dwellSeconds: number;
    readonly transitionSeconds: number;
    readonly nextChangeAt: string;
    readonly paletteMode: EffectPaletteMode;
}

interface ActivePaletteCycle {
    readonly deviceId: string;
    readonly effectName: UniversalEffectName;
    readonly palette: readonly NormalizedColor[];
    readonly mode: EffectMode;
    readonly paletteMode: EffectPaletteMode;
    readonly speedFactor: number;
    readonly minuteDwellMs?: number;
    readonly timing: PaletteCycleTiming;
    readonly onTick: PaletteCycleTickHandler;
    readonly randomFn: () => number;
    readonly nextIndexPicker: PaletteCycleIndexPicker;
    readonly colorsInUse?: () => readonly NormalizedColor[];
    readonly globalColorsInUse?: () => readonly NormalizedColor[];
    currentIndex: number;
    dwellSeconds: number;
    transitionSeconds: number;
    nextChangeAt: string;
    timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_CYCLE_TIMING: PaletteCycleTiming = {
    minDwellMs: EFFECT_CYCLE_TIMING.MIN_DWELL_MS,
    maxDwellMs: EFFECT_CYCLE_TIMING.MAX_DWELL_MS,
    minTransitionSeconds: EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS,
    maxTransitionSeconds: EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS,
};

function clampUnitInterval(value: number): number {
    return Math.min(1, Math.max(0, value));
}

function randomBetween(min: number, max: number, randomFn: () => number): number {
    return Math.round(min + clampUnitInterval(randomFn()) * (max - min));
}

function pickIndex(count: number, randomFn: () => number): number {
    return Math.min(count - 1, Math.floor(clampUnitInterval(randomFn()) * count));
}

function resolveInitialDwellMs(cycle: ActivePaletteCycle): number | undefined {
    if (cycle.minuteDwellMs !== undefined) {
        return undefined;
    }
    const minInitialDwellMs = Math.min(cycle.timing.minDwellMs, EFFECT_CYCLE_TIMING.INITIAL_MIN_DWELL_MS);
    const maxInitialDwellMs = Math.max(
        minInitialDwellMs,
        Math.min(cycle.timing.maxDwellMs, EFFECT_CYCLE_TIMING.INITIAL_MAX_DWELL_MS),
    );
    return Math.round(
        randomBetween(minInitialDwellMs, maxInitialDwellMs, cycle.randomFn) /
            cycle.speedFactor,
    );
}

/**
 * How many of `colorsInUse` currently show each palette entry, indexed like the palette. Matching
 * is approximate, so a reported colour a few steps off still counts for the palette colour it is
 * rendering.
 */
export function countPaletteUsage(
    paletteColors: readonly NormalizedColor[],
    colorsInUse: readonly NormalizedColor[],
): number[] {
    return paletteColors.map(
        (paletteColor) =>
            colorsInUse.filter((shownColor) => colorsApproximatelyMatch(shownColor, paletteColor)).length,
    );
}

/**
 * Converts the Hue-style 0-1 `effect_speed` into a timing multiplier: 0 runs at a quarter speed
 * (longest dwell), 0.5 keeps the default timing, 1 runs four times faster. Anything above 1 leaves
 * the Hue scale for a literal minute dwell, so the factor stops at the fastest one and never shrinks
 * the fade to nothing.
 */
export function resolveCycleSpeedFactor(speed: number | undefined): number {
    const clamped = Math.min(
        EFFECT_SPEED_LIMITS.MAX,
        Math.max(EFFECT_SPEED_LIMITS.MIN, speed ?? EFFECT_SPEED_LIMITS.DEFAULT),
    );
    return Math.pow(16, clamped - 0.5);
}

/**
 * Above 1, `effect_speed` stops scaling the default schedule and becomes the dwell itself, in
 * minutes, so an automation can ask for one palette step every 2 minutes instead of a random draw.
 * At or below 1 the default random dwell applies and this returns `undefined`.
 */
export function resolveMinuteDwellMs(speed: number | undefined): number | undefined {
    if (speed === undefined || speed <= EFFECT_SPEED_LIMITS.MAX) {
        return undefined;
    }
    const minutes = Math.min(EFFECT_SPEED_LIMITS.MINUTES_MODE_MAX, speed);
    return Math.round(minutes * EFFECT_CYCLE_TIMING.MILLISECONDS_PER_MINUTE);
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
 * Picks the candidate index with the lowest usage in `areaColorsInUse`. Breaks ties by lowest
 * usage in `globalColorsInUse`, then randomly among any remaining tied candidates. `candidates`
 * must not be empty.
 */
export function pickLeastUsedIndex(
    paletteColors: readonly NormalizedColor[],
    candidates: readonly number[],
    areaColorsInUse: readonly NormalizedColor[],
    globalColorsInUse: readonly NormalizedColor[],
    randomFn: () => number,
): number {
    const areaUsage = countPaletteUsage(paletteColors, areaColorsInUse);
    const leastAreaUsed = Math.min(...candidates.map((index) => areaUsage[index] ?? 0));
    let tied = candidates.filter((index) => (areaUsage[index] ?? 0) === leastAreaUsed);

    if (tied.length > 1 && globalColorsInUse.length > 0) {
        const globalUsage = countPaletteUsage(paletteColors, globalColorsInUse);
        const leastGlobalUsed = Math.min(...tied.map((index) => globalUsage[index] ?? 0));
        tied = tied.filter((index) => (globalUsage[index] ?? 0) === leastGlobalUsed);
    }

    return tied[pickIndex(tied.length, randomFn)]!;
}

/**
 * Picks the next palette index. `sequence` walks the palette in order and wraps around. `random`
 * shows the palette colour the fewest entries in `colorsInUse` are currently showing, breaking ties
 * by lowest usage in `globalColorsInUse` and then randomly. `colorsInUse` is a snapshot of the
 * room that includes this bulb. The colour already showing is never a candidate, because repeating
 * it would be no visible change.
 */
export function pickNextCycleIndex(
    paletteColors: readonly NormalizedColor[],
    currentIndex: number,
    colorsInUse: readonly NormalizedColor[],
    mode: EffectMode,
    randomFn: () => number = Math.random,
    globalColorsInUse: readonly NormalizedColor[] = [],
): number {
    if (paletteColors.length <= 1) {
        return 0;
    }

    if (mode === "sequence") {
        return (currentIndex + 1) % paletteColors.length;
    }

    const currentColor = paletteColors[currentIndex]!;
    // A palette may name the same colour twice; both entries light the bulb identically, so neither
    // is a candidate while that colour is showing.
    const candidates = paletteColors
        .map((_, index) => index)
        .filter((index) => !colorsApproximatelyMatch(paletteColors[index]!, currentColor));
    if (candidates.length === 0) {
        return currentIndex;
    }

    return pickLeastUsedIndex(paletteColors, candidates, colorsInUse, globalColorsInUse, randomFn);
}

/**
 * Runs the animated palette effects' per-bulb colour cycling. This is the one module allowed to
 * schedule work: every other effect is a single static command.
 *
 * Each device holds at most one cycle. A cycle moves to its next colour after a random dwell, hands
 * the colour to the executor, then arms the next dwell. `effect_speed` (0-1, like the Hue input)
 * scales both the dwell and the fade; above 1 it is the dwell itself, in minutes, and the fade stays
 * at its fastest. `effect_mode` chooses between random and sequential colour order. Timers are unref'd so a pending 30-minute step can never hold Zigbee2MQTT open
 * during shutdown, and a failing step is logged and retried on the next dwell instead of escaping
 * the timer callback. A failed step does not advance the cycle: the bulb is still showing its old
 * colour, so the next step picks from there and the failed colour never counts as room occupancy.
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

    public getTiming(deviceId: string): PaletteCycleTimingInfo | undefined {
        const cycle = this.cycles.get(deviceId);
        if (!cycle) {
            return undefined;
        }
        return {
            effectName: cycle.effectName,
            dwellSeconds: cycle.dwellSeconds,
            transitionSeconds: cycle.transitionSeconds,
            nextChangeAt: cycle.nextChangeAt,
            paletteMode: cycle.paletteMode,
        };
    }

    /**
     * Starts (or restarts) a device's cycle. The first colour is the one already commanded by the
     * request, so the bulb is not sent a redundant command before its first step.
     */
    public start(options: PaletteCycleStartOptions): void {
        this.cancel(options.deviceId);

        const randomFn = options.randomFn ?? Math.random;
        const paletteColors = normalizeCyclePalette(options.palette);
        const initialIndex = pickInitialCycleIndex(paletteColors, options.initialColor, randomFn);

        const timing = options.timing ?? DEFAULT_CYCLE_TIMING;
        const speedFactor = resolveCycleSpeedFactor(options.speed);
        const defaultTransitionSeconds = Math.round(
            (timing.minTransitionSeconds + timing.maxTransitionSeconds) / 2 / speedFactor,
        );

        const cycle: ActivePaletteCycle = {
            deviceId: options.deviceId,
            effectName: options.effectName,
            palette: paletteColors,
            mode: options.mode ?? "random",
            paletteMode: options.paletteMode ?? "pure",
            speedFactor,
            minuteDwellMs: resolveMinuteDwellMs(options.speed),
            timing,
            onTick: options.onTick,
            randomFn,
            nextIndexPicker: options.nextIndexPicker ?? pickNextCycleIndex,
            colorsInUse: options.colorsInUse,
            globalColorsInUse: options.globalColorsInUse,
            currentIndex: initialIndex,
            dwellSeconds: 0,
            transitionSeconds: defaultTransitionSeconds,
            nextChangeAt: "",
        };
        this.cycles.set(options.deviceId, cycle);
        this.arm(cycle, options.useShortInitialDwell === false ? undefined : resolveInitialDwellMs(cycle));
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

    private arm(cycle: ActivePaletteCycle, overrideDwellMs?: number): void {
        const dwellMs =
            overrideDwellMs ??
            cycle.minuteDwellMs ??
            Math.round(
                randomBetween(cycle.timing.minDwellMs, cycle.timing.maxDwellMs, cycle.randomFn) /
                    cycle.speedFactor,
            );
        cycle.dwellSeconds = Number((dwellMs / 1000).toFixed(2));
        cycle.nextChangeAt = new Date(Date.now() + dwellMs).toISOString();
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
        // a three-colour palette in a two-colour loop and never show the third colour. `random`
        // counts the room as it is right now, so the group's live colours are read here; a colour
        // another member just moved to is already reflected, and a cycle running alone counts only
        // the colour it is showing.
        const colorsInUse = [...(cycle.colorsInUse?.() ?? []), cycle.palette[cycle.currentIndex]!];
        const globalColorsInUse = cycle.globalColorsInUse?.() ?? [];
        const nextIndex = cycle.nextIndexPicker(
            cycle.palette,
            cycle.currentIndex,
            colorsInUse,
            cycle.mode,
            cycle.randomFn,
            globalColorsInUse,
        );
        const currentColor = cycle.palette[cycle.currentIndex]!;
        const color = cycle.palette[nextIndex]!;
        if (colorsApproximatelyMatch(color, currentColor)) {
            if (cycle.mode === "sequence" && nextIndex !== cycle.currentIndex) {
                // Consecutive duplicate slots (such as accent mode's repeated gold) each get a dwell.
                // Advance through the duplicate slot without sending a no-op colour command.
                cycle.currentIndex = nextIndex;
                this.arm(cycle);
                return;
            }
            // The picker skipped this change to keep the current colour present in the room.
            // Send nothing and retry soon instead of waiting a full dwell.
            this.arm(
                cycle,
                Math.round(EFFECT_CYCLE_TIMING.SKIP_RETRY_DWELL_MS / cycle.speedFactor),
            );
            return;
        }
        const transitionSeconds = Math.round(
            randomBetween(
                cycle.timing.minTransitionSeconds,
                cycle.timing.maxTransitionSeconds,
                cycle.randomFn,
            ) / cycle.speedFactor,
        );
        cycle.transitionSeconds = transitionSeconds;

        let applied = true;
        try {
            await cycle.onTick(color, transitionSeconds);
        } catch (error) {
            // The bulb never took the new colour, so the cycle must stay on the one it is still
            // showing. Advancing here would make the next pick think the failed colour is current.
            applied = false;
            const reason = error instanceof Error ? error.message : String(error);
            this.diagnostics.error(
                `Palette cycle (${cycle.effectName}) step failed for '${cycle.deviceId}': ${reason}`,
            );
        }

        if (this.cycles.get(cycle.deviceId) !== cycle) {
            return;
        }
        if (applied) {
            cycle.currentIndex = nextIndex;
        }
        this.arm(cycle);
    }
}
