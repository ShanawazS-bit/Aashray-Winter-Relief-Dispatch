import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorText } from '../lib/api';
import { TicketCard, type TicketPreview } from './Volunteer';

/** Accept links open this page; only the button sends the POST. A GET never changes state. */
export default function AcceptConfirm() {
  const { ticketId = '' } = useParams();
  const nav = useNavigate();
  const [t, setT] = useState<TicketPreview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<TicketPreview>('GET', `/volunteer/tickets/${ticketId}`).then(setT, (e) => setError(errorText(e)));
  }, [ticketId]);

  async function accept() {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ status: string }>('POST', `/volunteer/tickets/${ticketId}/accept`);
      nav(r.status === 'assigned' ? `/volunteer/run/${ticketId}` : '/volunteer');
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <main className="page">
      <h1>Accept this run?</h1>
      {t && <TicketCard t={t} />}
      {t?.night && <p className="warn">Night rule: the run starts only when a second verified volunteer accepts, or for a verified partner vehicle.</p>}
      <p className="hint">The person may decline help. That is their choice and a normal outcome. Never insist.</p>
      {error && <p className="error">{error}</p>}
      <button className="primary wide" disabled={!t || busy} onClick={accept}>Confirm accept</button>
      <Link to="/volunteer">Back</Link>
    </main>
  );
}
