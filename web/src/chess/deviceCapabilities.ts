import type { LevelConfig } from './botLevels';

export type DeviceAiTier = 'high' | 'medium' | 'lite';

export interface DeviceAiProfile {
  tier: DeviceAiTier;
  cores: number;
  memoryGb: number | undefined;
  wasmSupported: boolean;
  workerSupported: boolean;
  movetimeScale: number;
  maxDepth: number;
  hashMb: number;
  label: string;
}

/**
 * Inspects browser hardware & runtime capabilities to select a safe
 * Stockfish WASM tier so low-RAM/low-core devices don't freeze or OOM.
 */
export function detectDeviceAiProfile(): DeviceAiProfile {
  const rawCores =
    typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined;
  const cores =
    typeof rawCores === 'number' && Number.isFinite(rawCores) && rawCores > 0
      ? Math.floor(rawCores)
      : 2;

  const rawMemory =
    typeof navigator !== 'undefined'
      ? (navigator as { deviceMemory?: number }).deviceMemory
      : undefined;
  const memoryGb =
    typeof rawMemory === 'number' && Number.isFinite(rawMemory) && rawMemory > 0
      ? rawMemory
      : undefined;

  const wasmSupported = typeof WebAssembly === 'object' && WebAssembly !== null;
  const workerSupported = typeof Worker !== 'undefined';

  if (
    wasmSupported &&
    workerSupported &&
    cores >= 4 &&
    (memoryGb === undefined || memoryGb >= 4)
  ) {
    return {
      tier: 'high',
      cores,
      memoryGb,
      wasmSupported,
      workerSupported,
      movetimeScale: 1.0,
      maxDepth: 26,
      hashMb: 32,
      label: 'Full Local AI',
    };
  }

  if (
    wasmSupported &&
    workerSupported &&
    cores >= 2 &&
    (memoryGb === undefined || memoryGb >= 2)
  ) {
    return {
      tier: 'medium',
      cores,
      memoryGb,
      wasmSupported,
      workerSupported,
      movetimeScale: 0.85,
      maxDepth: 20,
      hashMb: 16,
      label: 'Balanced Local AI',
    };
  }

  return {
    tier: 'lite',
    cores,
    memoryGb,
    wasmSupported,
    workerSupported,
    movetimeScale: 0.55,
    maxDepth: 14,
    hashMb: 8,
    label: 'Lite Local AI (Low-RAM)',
  };
}

/**
 * Scales a bot level's search depth and movetime according to the detected
 * device AI profile without altering the level's personality or error rates.
 */
export function applyDeviceScaling(
  cfg: LevelConfig,
  profile: DeviceAiProfile,
): LevelConfig {
  const minMovetime = Math.min(cfg.movetimeMs, 80);
  return {
    ...cfg,
    depth: Math.min(cfg.depth, profile.maxDepth),
    movetimeMs: Math.max(
      minMovetime,
      Math.round(cfg.movetimeMs * profile.movetimeScale),
    ),
  };
}

/**
 * Compact label for UI status pills (e.g. "Full Local AI (8 cores)" or "Lite Local AI").
 */
export function formatDeviceAiPill(profile: DeviceAiProfile): string {
  if (profile.tier === 'lite') {
    return 'Lite Local AI';
  }
  return `${profile.label} (${profile.cores} cores)`;
}
