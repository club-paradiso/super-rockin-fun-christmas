/**
 * MediaPipe (@mediapipe/tasks-vision) loads its runtime through a page-wide global: a task's
 * loader script sets `self.ModuleFactory`, and the task clears it (`self.ModuleFactory =
 * self.Module = undefined`) once its own runtime is up. Two tasks created at the same moment
 * (the skin-retouch face finder and the backdrop person finder, both started while the booth
 * waits for a guest) can therefore find the global gone and fail with "ModuleFactory not set".
 *
 * Every MediaPipe task the booth creates goes through here, so they are created one after
 * another. `limit` (the caller's time limit) starts only when it is this load's turn, so waiting
 * for another feature never uses up a feature's own time. The next load waits for this one to
 * settle, not for its time limit: a load given up as late is still running and would still touch
 * the global. A failed load never blocks the next one.
 */
let tail: Promise<void> = Promise.resolve();

export function oneAtATime<T>(
  load: () => Promise<T>,
  limit: (work: Promise<T>) => Promise<T> = (work) => work,
): Promise<T> {
  const turn = tail;
  let release!: () => void;
  tail = new Promise<void>((resolve) => (release = resolve));
  return turn.then(() => {
    let work: Promise<T>;
    try {
      work = load();
    } catch (error) {
      release();
      return Promise.reject(error);
    }
    work.then(release, release);
    return limit(work);
  });
}
