// Screenshot-only preload (NODE_OPTIONS=--import): starts this process's wall
// clock at SCHALTPULT_SHOTS_CLOCK, so server timestamps line up with the
// generators' frozen browser clock instead of today's date. Time still
// advances; only the epoch is shifted.
const start = Date.parse(process.env.SCHALTPULT_SHOTS_CLOCK ?? "");
if (Number.isFinite(start)) {
  const RealDate = Date;
  const offset = start - RealDate.now();
  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() { return RealDate.now() + offset; }
  }
  globalThis.Date = ShiftedDate;
}
