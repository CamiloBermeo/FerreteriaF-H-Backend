export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface HttpErrorEnvelope {
  readonly statusCode: number;
  readonly message: string;
  readonly code: string;
}
