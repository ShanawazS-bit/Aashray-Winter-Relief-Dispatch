import { ReportFlow } from '../components/ReportFlow';
import { MobileShell } from '../components/ui';
import { EMERGENCY } from '../lib/config';
import { useT } from '../lib/i18n';

/** Kept exported for Status.tsx backwards compatibility. */
export function EmergencyBanner() {
  const t = useT();
  return (
    <a className="emergency" href={`tel:${EMERGENCY}`}>
      <span className="big">
        {t('Call')} {EMERGENCY}
      </span>
      <span>{t('If someone is unresponsive, injured or in danger, call now. This app is not an emergency service.')}</span>
    </a>
  );
}

export default function Report() {
  return (
    <MobileShell>
      <ReportFlow />
    </MobileShell>
  );
}
