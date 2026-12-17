import { useNavigate, useParams } from 'react-router-dom';
import { ActiveTaskPanel } from '../components/ActiveTaskPanel';
import { BottomNav, DemoBanner, MobileShell, TopBar } from '../components/ui';

export default function Run() {
  const { ticketId = '' } = useParams();
  const nav = useNavigate();

  return (
    <MobileShell hasBottomNav>
      <TopBar mode="staff" roleLabel="ACTIVE RUN" />
      <DemoBanner showRoleSwitcher />

      <main style={{ padding: '12px 14px 20px', flex: 1 }}>
        <ActiveTaskPanel
          ticketId={ticketId}
          onFinished={() => nav('/volunteer')}
        />
      </main>

      <BottomNav mode="staff" activeId="active" />
    </MobileShell>
  );
}
