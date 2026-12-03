export class ResponseLimitError extends Error {
  constructor(readonly httpStatus: number | undefined) {
    super('Response exceeded the configured size limit.');
  }
}
