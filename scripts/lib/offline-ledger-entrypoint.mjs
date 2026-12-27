// Local workerd qualification only. A separate ledger release and approval
// would be required before binding a hosted catalogue Worker to this class.
// The default export remains the authenticated HTTP service.
import ledger, {boundVisibilityStatus} from '../../ops/catalogue/edge/visibility-status.mjs';
import { offlinePublicationGate } from './offline-catalogue-gate.mjs';

export default ledger;

const ledgerEndpoint = 'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility';

// The independent ledger bundle supplies the approved inventory at build
// time. No approval data or credentials come from the calling Worker.
export function pilotApprovalClass(WorkerEntrypoint, publication) {
  const gate = offlinePublicationGate(publication);
  return class PilotApproval extends WorkerEntrypoint {
    fetch(request) {
      const { VISIBILITY, VERDICT_VISIBILITY_ACCESS } = this.env;
      return gate.fetch(request, {
        VERDICT_VISIBILITY_ENDPOINT: ledgerEndpoint,
        VERDICT_VISIBILITY_ACCESS,
        LEDGER: {
          fetch: (url, init) =>
            boundVisibilityStatus(url, init, {
              VISIBILITY,
              VERDICT_VISIBILITY_ACCESS,
            }),
        },
      });
    }
  };
}
