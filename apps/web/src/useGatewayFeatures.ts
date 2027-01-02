import { useEffect, useState } from "react";

export type GatewayFeatures = { pending?: boolean; review?: number; checks?: number; docs?: number; shellPanes?: number; backup?: number; backupProgress?: number; uploadCleanup?: number; learn?: number; sideChat?: number; nativeSkills?: number; nativeSkillDeletion?: number; capture?: number; voiceApproval?: number; approvalChoices?: number; voiceWindowMs?: number };

// Static assets can be updated while a gateway with live PTYs keeps running.
// Share the existing Skills capability check with the other terminal controls.
export function useGatewayFeatures(enabled = true): GatewayFeatures {
  const [features, setFeatures] = useState<GatewayFeatures | undefined>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fetch("/api/health", { signal: controller.signal, cache: "no-store" })
      .then(response => response.json())
      .then(health => { if (!controller.signal.aborted) setFeatures(health.features ?? {}); })
      .catch(() => { if (!controller.signal.aborted) setFeatures({}); });
    return () => controller.abort();
  }, [enabled]);
  return features ?? { pending: enabled };
}
