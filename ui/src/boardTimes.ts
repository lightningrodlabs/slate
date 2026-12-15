import type { BoardState } from './board';

/** The latest of `times`, leaving out the ones that are not usable times. */
export function latest(...times: Array<number | undefined>): number | undefined {
  let newest: number | undefined;
  for (const time of times) {
    if (Number.isFinite(time) && time! > 0 && (newest === undefined || time! > newest)) newest = time;
  }
  return newest;
}

/**
 * When a board last changed, in milliseconds since the Unix epoch.
 * `tipTime` is the time of the workspace's tip commit, the last saved change.
 * Excalidraw stamps each element with `updated` (milliseconds) when it changes,
 * deleted elements included, so the newest of those also counts.
 */
export function boardLastModified(state: BoardState, tipTime?: number): number | undefined {
  return latest(tipTime, ...(state.excalidrawElements ?? []).map((e) => e?.updated));
}
