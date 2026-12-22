"use client";

import RouteRecovery, { type RouteRecoveryProps } from "@/components/RouteRecovery";

export default function DirectoryError({ retry, reset }: RouteRecoveryProps) {
  return <RouteRecovery title="The developer directory is temporarily unavailable" retry={retry} reset={reset} />;
}
