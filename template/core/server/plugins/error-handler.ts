import { Elysia } from "elysia";

export function createErrorHandler(isProduction: boolean) {
  return new Elysia({ name: "error-handler" }).onError(
    { as: "global" },
    ({ code, error, set }) => {
      const message = error instanceof Error ? error.message : "Unknown error";

      switch (code) {
        case "NOT_FOUND":
          set.status = 404;
          return {
            error: {
              code: "NOT_FOUND",
              message: "The requested resource was not found.",
            },
          };

        case "VALIDATION":
          set.status = 422;
          return {
            error: {
              code: "VALIDATION_ERROR",
              message: isProduction ? "Request validation failed." : message,
            },
          };

        case "PARSE":
        case "INVALID_COOKIE_SIGNATURE":
        case "INVALID_FILE_TYPE":
          set.status = 400;
          return {
            error: {
              code: "BAD_REQUEST",
              message: isProduction ? "Invalid request payload." : message,
            },
          };

        default:
          set.status = 500;
          return {
            error: {
              code: "INTERNAL_SERVER_ERROR",
              message: isProduction ? "An unexpected error occurred." : message,
            },
          };
      }
    },
  );
}
