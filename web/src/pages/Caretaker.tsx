import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../lib/api';
import { usePoll } from '../lib/usePoll';

interface Incoming {
  ticketId: string;
  ref: string;
  status: string;
  people: number;
  food: { packaging: 'INDIVIDUAL_PACKS' | 'BULK_VESSELS'; portions: number } | null;
  codeIssued: boolean;
}

/** Shelter caretaker: sees incoming runs for their shelter only (no locations) and issues handoff codes. */
export default function Caretaker() {
  const list = usePoll(() => api<Incoming[]>('GET', '/caretaker/incoming'), 8_000);
  const [codes, setCodes] = useState<Record<string, { code: string; expiresAt: number }>>({});
  const [msg, setMsg] = useState('');

  async function issue(id: string) {
    setMsg('');
    try {
      const c = await api<{ code: string; expiresAt: number }>('POST', `/caretaker/tickets/${id}/code`);
      setCodes((x) => ({ ...x, [id]: c }));
      await list.refresh();
    } catch (e) {
      setMsg(errorText(e));
    }
  }

  return (
    <main className="page">
      <nav className="top"><Link to="/staff">Account</Link></nav>
      <h1>Shelter arrivals</h1>
      <p className="hint">When the team arrives and the person is checked in, generate a code and read it to the volunteer. Each code works once and expires.</p>
      {list.error && <p className="error">{list.error}</p>}
      {msg && <p className="error">{msg}</p>}
      {list.data?.length === 0 && <p className="hint">No teams on the way.</p>}
      {list.data?.map((t) => (
        <article key={t.ticketId} className="card">
          <header><strong>Ref {t.ref}</strong> <span className="tag">{t.status.replace('_', ' ')}</span></header>
          {t.food ? (
            <p>Food coming: {t.food.portions} {t.food.packaging === 'BULK_VESSELS' ? 'portions in bulk vessels (have serving utensils ready)' : 'packed meals'}. Check it on arrival before giving the code.</p>
          ) : (
            <p>{t.people} {t.people === 1 ? 'bed' : 'beds'} reserved</p>
          )}
          {codes[t.ticketId] ? (
            <p className="code" aria-live="polite">{codes[t.ticketId]!.code}<small>valid until {new Date(codes[t.ticketId]!.expiresAt).toLocaleTimeString()}</small></p>
          ) : (
            <button className="primary" onClick={() => issue(t.ticketId)}>{t.codeIssued ? 'Generate a new code' : 'Person arrived: generate code'}</button>
          )}
        </article>
      ))}
    </main>
  );
}
