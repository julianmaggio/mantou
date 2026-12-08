import { AppLink } from "@core/client/link";

export default function NotFoundPage() {
  return (
    <main className="page-shell">
      <h1>404 — Page not found</h1>
      <p className="lead">
        The page you are looking for does not exist or has moved.
      </p>
      <p>
        <AppLink to="/">Return home</AppLink>
      </p>
    </main>
  );
}
