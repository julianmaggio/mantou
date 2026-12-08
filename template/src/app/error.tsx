import { isRouteErrorResponse, useRouteError } from "react-router";
import { AppLink } from "@core/client/link";

export default function RouteErrorPage() {
  const error = useRouteError();

  let title = "Something went wrong";
  let detail = "An unexpected error occurred while loading this page.";

  if (isRouteErrorResponse(error)) {
    title = `${error.status} ${error.statusText}`.trim();
    if (typeof error.data === "string" && error.data.length > 0) {
      detail = error.data;
    }
  } else if (import.meta.env.DEV && error instanceof Error) {
    detail = error.message;
  }

  return (
    <main className="page-shell">
      <h1>{title}</h1>
      <p className="lead">{detail}</p>
      <p>
        <AppLink to="/">Back to home</AppLink>
      </p>
    </main>
  );
}
