import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  BottomNav,
  BrutalButton,
  BrutalCard,
  BrutalSkeleton,
  BrutalToast,
  DemoBanner,
  MobileShell,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import { acceptVolunteerTicket, errorText, getVolunteerTicket, type VolunteerTicketDetail } from '../lib/api';
import { TicketCard } from './Volunteer';

/** Accept links open this page; only the button sends the POST. A GET never changes state. */
export default function AcceptConfirm() {
  const { ticketId = '' } = useParams();
  const nav = useNavigate();
  const [t, setT] = useState<VolunteerTicketDetail | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getVolunteerTicket(ticketId).then(setT, (e) => setToast(errorText(e)));
  }, [ticketId]);

  async function accept() {
    setBusy(true);
    setToast(null);
    try {
      const r = await acceptVolunteerTicket(ticketId);
      nav(r.status === 'assigned' ? `/volunteer/run/${ticketId}` : '/volunteer');
    } catch (e) {
      setToast(errorText(e));
      setBusy(false);
    }
  }

  return (
    <MobileShell hasBottomNav>
      <TopBar mode="staff" roleLabel="ACCEPT" />
      <DemoBanner showRoleSwitcher />
      <BrutalToast message={toast} tone="error" onDismiss={() => setToast(null)} />

      <main style={{ padding: '12px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SectionHeaderBox>Accept this run?</SectionHeaderBox>

        {!t && !toast && <BrutalSkeleton height={140} />}
        {t && <TicketCard t={t} />}

        {t?.night && (
          <div className="warn" style={{ fontSize: 13, fontWeight: 700 }}>
            Night rule: the run starts only when a second verified volunteer accepts, or for a verified partner vehicle.
          </div>
        )}

        <BrutalCard variant="parchment" style={{ padding: '10px 12px' }}>
          <p className="nb-muted" style={{ margin: 0 }}>
            The person may decline help. That is their choice and a normal outcome. Never insist.
          </p>
        </BrutalCard>

        <BrutalButton variant="primary" fullWidth disabled={!t || busy} onClick={() => void accept()}>
          {busy ? 'Confirming…' : 'Confirm Accept'}
        </BrutalButton>
        <Link to="/volunteer" className="nb-btn nb-btn--secondary nb-btn--full">
          Back to Alerts
        </Link>
      </main>

      <BottomNav mode="staff" activeId="alerts" />
    </MobileShell>
  );
}
