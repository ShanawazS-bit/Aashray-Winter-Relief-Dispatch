import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText } from '../lib/api';
import { AUTH_MODE } from '../lib/config';
import { DEMO_NEAR, useNearCell } from '../lib/near';
import { usePoll } from '../lib/usePoll';

export interface TicketPreview {
  ticketId: string;
  status: string;
  area: string;
  headcount: number | null;
  urgency: number | null;
  confidence: string;
  ageMinutes: number;
  supplyType: 'shelter_bed' | 'blanket_bundle' | 'meal_point' | null;
  food: { packaging: 'INDIVIDUAL_PACKS' | 'BULK_VESSELS'; portions: number; vehicleRequired: boolean; minutesLeft: number } | null;
  destinationName: string | null;
  night: boolean;
  waitingForSecond: boolean;
  iAmFirstAcceptor: boolean;
  distanceKm?: number;
}

interface Me {
  registered: boolean;
  approved?: boolean;
  verified?: boolean;
  kind?: string;
  activeTicketId?: string | null;
  buddy?: { displayName: string; verified: boolean } | null;
}

/** Pair with a buddy at shift start: one shows a 6-digit code, the other types it. */
function BuddyPanel({ me, onChange }: { me: Me; onChange: () => Promise<unknown> }) {
  const [code, setCode] = useState<string | null>(null);
  const [entry, setEntry] = useState('');
  const [msg, setMsg] = useState('');
  const run = (f: () => Promise<unknown>) => async () => {
    setMsg('');
    try {
      await f();
      await onChange();
    } catch (e) {
      setMsg(errorText(e));
    }
  };
  if (me.buddy) {
    return (
      <section className="card">
        <h2>Buddy team</h2>
        <p>
          Paired with <strong>{me.buddy.displayName}</strong>
          {me.buddy.verified ? ' (verified)' : ' (not verified: daytime runs only as a pair)'}. When either of you accepts, you both go.
        </p>
        <button className="secondary" disabled={!!me.activeTicketId} onClick={run(() => api('POST', '/volunteer/buddy/leave'))}>
          End pairing
        </button>
        {msg && <p className="error">{msg}</p>}
      </section>
    );
  }
  return (
    <section className="card">
      <h2>Buddy team</h2>
      <p className="hint">Going out with someone? Pair up so one accept sends you both. At night both of you must be verified.</p>
      {code ? (
        <p>
          Show your buddy this code: <strong className="code">{code}</strong> (valid 10 minutes)
        </p>
      ) : (
        <button className="secondary" onClick={run(async () => setCode((await api<{ code: string }>('POST', '/volunteer/buddy/invite')).code))}>
          Show a pairing code
        </button>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api('POST', '/volunteer/buddy/join', { code: entry }))();
        }}
      >
        <label>
          Or enter your buddy's code{' '}
          <input inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={entry} onChange={(e) => setEntry(e.target.value.replace(/\D/g, ''))} />
        </label>
        <button type="submit" disabled={entry.length !== 6}>Pair</button>
      </form>
      {msg && <p className="error">{msg}</p>}
    </section>
  );
}

export const supplyLabel = (t: TicketPreview['supplyType']) =>
  t === 'shelter_bed' ? 'Shelter bed' : t === 'blanket_bundle' ? 'Blanket bundle' : t === 'meal_point' ? 'Deliver food to' : '—';

export function TicketCard({ t, children }: { t: TicketPreview; children?: React.ReactNode }) {
  return (
    <article className={`card ticket urgency-${t.urgency ?? 0}`}>
      <header>
        {t.food ? (
          <strong>Food run: {t.food.portions} {t.food.packaging === 'BULK_VESSELS' ? 'portions in bulk vessels' : 'packed meals'}</strong>
        ) : (
          <strong>{t.headcount ?? '?'} {t.headcount === 1 ? 'person' : 'people'}</strong>
        )}
        {t.food?.vehicleRequired && <span className="tag warn">Car or van needed</span>}
        {t.food && <span className="tag">{t.food.minutesLeft} min left</span>}
        <span className="tag">Urgency {t.urgency ?? '?'}</span>
        {t.night && <span className="tag night">Night: team of 2</span>}
        {t.waitingForSecond && <span className="tag warn">Needs a second volunteer</span>}
      </header>
      <p>
        Area <code>{t.area}</code>{t.distanceKm !== undefined && <> · about {t.distanceKm} km</>} · {t.ageMinutes} min ago · confidence {t.confidence}
      </p>
      <p>
        {supplyLabel(t.supplyType)}: {t.destinationName}
      </p>
      {children}
    </article>
  );
}

export default function Volunteer() {
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      try {
        await api('POST', '/volunteer/register');
        setMe(await api<Me>('GET', '/volunteer/me'));
      } catch (e) {
        setErr(errorText(e));
      }
    })();
  }, []);

  const approved = me?.approved === true;
  const loc = useNearCell();
  const near = loc.near;
  const list = usePoll(
    () => (approved && near ? api<TicketPreview[]>('GET', `/volunteer/tickets?near=${near}`) : Promise.resolve([])),
    8_000,
    [approved, near],
  );
  const meNow = usePoll(() => api<Me>('GET', '/volunteer/me'), 8_000);
  // A first night accept also sets activeTicketId, but the run has not started until the second accept.
  const waiting = list.data?.find((t) => t.iAmFirstAcceptor);
  const active = meNow.data?.activeTicketId && meNow.data.activeTicketId !== waiting?.ticketId ? meNow.data.activeTicketId : null;
  const [msg, setMsg] = useState('');
  async function withdraw(id: string) {
    try {
      await api('POST', `/volunteer/tickets/${id}/withdraw`);
      await list.refresh();
      await meNow.refresh();
    } catch (e) {
      setMsg(errorText(e));
    }
  }

  return (
    <main className="page">
      <nav className="top"><Link to="/staff">Account</Link></nav>
      <h1>Volunteer</h1>
      {err && <p className="error">{err}</p>}
      {msg && <p className="error">{msg}</p>}
      {me && !approved && <p className="warn">Thanks for signing up. A coordinator must approve you before you can see any tickets.</p>}
      {approved && (
        <p className="hint">
          {me?.verified ? 'Verified: you can take night runs (10 PM to 6 AM) with a second volunteer.' : 'Not verified yet: daytime runs only.'}
          {me?.kind === 'partner_vehicle' && ' Partner vehicle: you can take night runs alone.'}
        </p>
      )}
      {approved && meNow.data && <BuddyPanel me={meNow.data} onChange={meNow.refresh} />}
      {active && (
        <section className="card active">
          <h2>Your current run</h2>
          <Link className="button primary" to={`/volunteer/run/${active}`}>Open run</Link>
        </section>
      )}
      {approved && (
        <>
          <h2>Open requests near you</h2>
          {loc.error && (
            <div className="warn">
              <p>{loc.error}</p>
              <button className="secondary" onClick={loc.locate}>Try again</button>
              {AUTH_MODE === 'dev' && <button className="secondary" onClick={() => loc.setNear(DEMO_NEAR)}>Use demo area (central Ranchi)</button>}
            </div>
          )}
          {!near && !loc.error && <p className="hint">Finding your area…</p>}
          {list.error && <p className="error">{list.error}</p>}
          {near && list.data?.length === 0 && <p className="hint">Nothing open within about 20 km right now. This list refreshes on its own.</p>}
          {list.data?.map((t) => (
            <TicketCard key={t.ticketId} t={t}>
              {t.iAmFirstAcceptor ? (
                <>
                  <p className="ok">You accepted. Waiting for a second volunteer.</p>
                  <button className="secondary" onClick={() => withdraw(t.ticketId)}>Withdraw my accept</button>
                </>
              ) : (
                <Link className="button primary" to={`/accept/${t.ticketId}`}>Review and accept</Link>
              )}
            </TicketCard>
          ))}
        </>
      )}
    </main>
  );
}
