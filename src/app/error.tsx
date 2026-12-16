"use client";

import RouteRecovery, { type RouteRecoveryProps } from "@/components/RouteRecovery";

export default function RouteError({ retry, reset }: RouteRecoveryProps) {
  return <RouteRecovery title="This page is temporarily unavailable" retry={retry} reset={reset} />;
}
