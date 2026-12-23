// A clock a test moves by hand, for run deadlines that are read from Date and
// waited for with setTimeout. Real time keeps flowing, so owned child processes
// and the short cleanup phases behave as they do in a run. Only waits of ten
// seconds or more follow the moved clock. It replaces the globals of the whole test
// process: records written after a move carry the moved time, and a long wait is
// a plain object without unref().
const LONG_WAIT_MS = 10_000;

export function movableClock(t) {
  const RealDate = globalThis.Date,
    realSetTimeout = globalThis.setTimeout,
    realClearTimeout = globalThis.clearTimeout;
  const waits = new Set();
  let movedMs = 0;
  class MovedDate extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [MovedDate.now()]));
    }
    static now() {
      return RealDate.now() + movedMs;
    }
  }
  const arm = (wait) => {
    wait.timer = realSetTimeout(
      () => {
        waits.delete(wait);
        wait.run();
      },
      Math.max(1, wait.dueAt - MovedDate.now()),
    );
  };
  globalThis.Date = MovedDate;
  globalThis.setTimeout = (run, delay, ...args) => {
    if (!(delay >= LONG_WAIT_MS)) return realSetTimeout(run, delay, ...args);
    const wait = { dueAt: MovedDate.now() + delay, run: () => run(...args) };
    waits.add(wait);
    arm(wait);
    return wait;
  };
  globalThis.clearTimeout = (timer) => {
    if (!waits.delete(timer)) return realClearTimeout(timer);
    realClearTimeout(timer.timer);
  };
  t.after(() => {
    Object.assign(globalThis, { Date: RealDate, setTimeout: realSetTimeout, clearTimeout: realClearTimeout });
    for (const wait of waits) realClearTimeout(wait.timer);
  });
  return {
    moveTo(time) {
      movedMs = time - RealDate.now();
      for (const wait of waits) {
        realClearTimeout(wait.timer);
        arm(wait);
      }
    },
  };
}
