import { useNavigation } from "react-router";

export function RouteProgress() {
  const navigation = useNavigation();
  const isLoading = navigation.state === "loading";

  return (
    <div
      className="route-progress"
      data-loading={isLoading ? "true" : undefined}
      aria-hidden="true"
    />
  );
}
