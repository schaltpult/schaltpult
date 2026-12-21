/**
 * Retirement could not be confirmed: the backend stopped waiting but has no
 * evidence the process tree is gone. Callers must retain ownership so shutdown
 * cannot treat the process as retired.
 */
export class RetirementUnconfirmedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetirementUnconfirmedError";
  }
}
