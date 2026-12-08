import { Link, type LinkProps } from "react-router";
import type { AppRoute } from "./routes.gen";

export type AppHref =
  | AppRoute
  | `${AppRoute}?${string}`
  | `${AppRoute}#${string}`;

export type AppLinkProps = Omit<LinkProps, "to"> & {
  to: AppHref;
};

export function AppLink({ to, ...props }: AppLinkProps) {
  return <Link to={to} {...props} />;
}
