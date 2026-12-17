export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** Thrown by workflow steps; Step Functions catches by name and escalates. */
export class StepError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = reason;
  }
}
