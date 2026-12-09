export const RUN_MARKER_ENV: string;
export function scratchServicePids(marker: string, parent?: string): number[];
export function sweepScratchServices(marker: string, options?: { parent?: string; graceMs?: number }): Promise<number[]>;
