/** An error with an HTTP status, shown to the player as-is. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
