// Local workerd qualification only. A separate ledger release and approval
// would be required before binding a hosted catalogue Worker to this class.
// The default export is the existing authenticated HTTP service, unchanged.
import ledger from '../../ops/catalogue/edge/visibility-status.mjs';
import { offlinePublicationGate } from './offline-catalogue-gate.mjs';

export default ledger;

const endpoint =
  'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility';

// The independent ledger bundle supplies the approved inventory at build
// time. No approval data or credentials come from the calling Worker.
export function pilotApprovalClass(WorkerEntrypoint, publication) {
  const gate = offlinePublicationGate(publication);
  return class PilotApproval extends WorkerEntrypoint {
    fetch(request) {
      const { VISIBILITY, VERDICT_VISIBILITY_ACCESS } = this.env;
      return gate.fetch(request, {
        VERDICT_VISIBILITY_ENDPOINT: endpoint,
        VERDICT_VISIBILITY_ACCESS,
        LEDGER: {
          fetch: (url, init) =>
            ledger.fetch(new Request(url, init), {
              VISIBILITY,
              VERDICT_VISIBILITY_ACCESS,
            }),
        },
      });
    }
  };
}
