import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import CoordinatorMap, { type Pin } from '../components/CoordinatorMap';
import { api, errorText } from '../lib/api';
import { bboxParam, RANCHI_BBOX, type BBox } from '../lib/near';
import { usePoll } from '../lib/usePoll';

interface CTicket {
  ticketId: string;
  status: string;
  lat: number;
  lng: number;
  queue?: 'P0' | 'P2';
  escalationReason?: string;
  urgency?: number;
  priority: number;
  reportCount: number;
  safeguarding: boolean;
  ageMinutes: number;
  confidence: string;
  staleByClock: boolean;
  nightRun?: boolean;
  team?: string[];
  firstAcceptorId?: string;
  supplyHold?: { name: string; type: string; quantity: number; needsReconfirm: boolean };
  triage?: { headcount: number; landmarks: string[]; observations: Record<string, boolean> };
  helplines?: { name: string; number: string }[];
}
interface Detail extends CTicket {
  blurredImageUrl: string | null;
  events: { timestamp: number; actorRole: string; fromState: string; toState: string; reasonCode: string }[];
}
interface Vol {
  volunteerId: string;
  displayName: string;
  approved: boolean;
  verified: boolean;
  kind: 'volunteer' | 'partner_vehicle' | 'donor';
  vehicleType?: 'NONE' | 'BIKE' | 'SCOOTER' | 'CAR' | 'VAN';
  activeTicketId?: string;
}
interface Supply {
  itemId: string;
  type: string;
  name: string;
  lat: number;
  lng: number;
  available: number;
  lastConfirmed: number;
}

/** A short two-tone alarm. Browsers allow audio only after a click, hence the "sound on" button. */
function beep(ctx: AudioContext) {
  for (const [i, f] of [880, 660, 880].entries()) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = f;
    g.gain.value = 0.15;
    o.connect(g).connect(ctx.destination);
    o.start(ctx.currentTime + i * 0.25);
    o.stop(ctx.currentTime + i * 0.25 + 0.2);
  }
}

const CLOSE_REASONS = ['HELPED_CONFIRMED_BY_PHONE', 'DECLINED', 'NOT_FOUND', 'DUPLICATE', 'FALSE_REPORT', 'HANDED_TO_AUTHORITIES', 'OTHER'];

export default function Coordinator() {
  const [tab, setTab] = useState<'queue' | 'volunteers' | 'supply'>('queue');
  const [selected, setSelected] = useState<string | null>(null);
  // The map asks only for its viewport; the queue lists statewide tickets that need a human.
  const [bbox, setBbox] = useState<BBox>(RANCHI_BBOX);
  const view = bboxParam(bbox);
  const inView = usePoll(() => api<CTicket[]>('GET', `/coordinator/tickets?bbox=${view}`), 5_000, [view]);
  // P0 (safeguarding) and P2 (routine) are separate queues; P0 is polled and shown first, always.
  const p0 = usePoll(() => api<CTicket[]>('GET', '/coordinator/queue?queue=P0'), 5_000);
  const p2 = usePoll(() => api<CTicket[]>('GET', '/coordinator/queue?queue=P2'), 5_000);
  const [only, setOnly] = useState<'all' | 'P0' | 'P2'>('all');
  const queue = useMemo(() => {
    const parts = only === 'P0' ? [p0] : only === 'P2' ? [p2] : [p0, p2];
    return {
      data: parts.every((q) => q.data) ? parts.flatMap((q) => q.data!) : undefined,
      error: parts.map((q) => q.error).find(Boolean),
      refresh: async () => void (await Promise.all(parts.map((q) => q.refresh()))),
    };
  }, [only, p0, p2]);
  const audio = useRef<AudioContext | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const heard = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!p0.data) return;
    const ids = new Set(p0.data.map((t) => t.ticketId));
    const isNew = heard.current !== null && [...ids].some((id) => !heard.current!.has(id));
    heard.current = ids;
    if (isNew && audio.current) beep(audio.current);
  }, [p0.data]);
  const supply = usePoll(() => api<Supply[]>('GET', `/coordinator/supply?bbox=${view}`), 15_000, [view]);
  const tickets = useMemo(() => {
    const seen = new Set<string>();
    const data = [...(queue.data ?? []), ...(only === 'all' ? (inView.data ?? []) : [])].filter((t) => !seen.has(t.ticketId) && seen.add(t.ticketId));
    return {
      data: queue.data || inView.data ? data : undefined,
      error: queue.error || inView.error,
      refresh: async () => void (await Promise.all([queue.refresh(), inView.refresh()])),
    };
  }, [queue, inView, only]);
  const select = useCallback((id: string) => {
    if (!id.startsWith('supply:')) setSelected(id);
  }, []);

  const pins = useMemo<Pin[]>(
    () => [
      ...(inView.data ?? []).map((t) => ({ id: t.ticketId, lat: t.lat, lng: t.lng, kind: (t.queue === 'P0' ? 'p0' : 'ticket') as Pin['kind'], label: `${t.status} · ${t.triage?.headcount ?? '?'} people` })),
      ...(supply.data ?? []).map((s) => ({ id: `supply:${s.itemId}`, lat: s.lat, lng: s.lng, kind: (s.type === 'shelter_bed' ? 'shelter' : s.type === 'meal_point' ? 'meals' : 'blankets') as Pin['kind'], label: `${s.name}: ${s.available} available` })),
    ],
    [inView.data, supply.data],
  );

  return (
    <main className="page wide">
      <nav className="top"><Link to="/staff">Account</Link></nav>
      <h1>Coordinator</h1>
      <div className="tabs">
        {(['queue', 'volunteers', 'supply'] as const).map((t) => (
          <button key={t} className={tab === t ? 'tab on' : 'tab'} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      {(p0.data?.length ?? 0) > 0 && (
        <p className="error p0-banner" role="alert">
          {p0.data!.length} P0 safeguarding ticket{p0.data!.length > 1 ? 's' : ''}: helpline steps only, never volunteer dispatch.{' '}
          <button className="secondary" onClick={() => { setTab('queue'); setOnly('P0'); }}>Show P0</button>
        </p>
      )}
      {tab === 'queue' && (
        <div className="split">
          <section>
            <div className="tabs">
              {(['all', 'P0', 'P2'] as const).map((q) => (
                <button key={q} className={only === q ? 'tab on' : 'tab'} onClick={() => setOnly(q)}>
                  {q === 'all' ? 'All' : `${q} (${(q === 'P0' ? p0 : p2).data?.length ?? '…'})`}
                </button>
              ))}
              <button
                className="tab"
                aria-pressed={soundOn}
                onClick={() => {
                  if (!audio.current) audio.current = new AudioContext();
                  else if (soundOn) { void audio.current.close(); audio.current = null; }
                  setSoundOn(!soundOn);
                }}
              >
                {soundOn ? 'P0 sound on' : 'Turn on P0 sound'}
              </button>
            </div>
            <CoordinatorMap pins={pins} onSelect={select} onViewport={setBbox} />
            {tickets.error && <p className="error">{tickets.error}</p>}
            {tickets.data?.length === 0 && <p className="hint">Nothing needs attention, and no open tickets in this map view.</p>}
            <ul className="plain queue">
              {tickets.data?.map((t) => (
                <li key={t.ticketId}>
                  <button className={`row-btn ${selected === t.ticketId ? 'on' : ''}`} onClick={() => setSelected(t.ticketId)}>
                    {t.queue && <span className={`tag ${t.queue === 'P0' ? 'p0' : 'p2'}`}>{t.queue}</span>}
                    <span className="tag">{t.status}</span>
                    {t.safeguarding && <span className="tag p0">safeguarding</span>}
                    {t.nightRun && <span className="tag night">night</span>}
                    <span>{t.triage?.headcount ?? '?'} people · {t.ageMinutes} min · {t.reportCount} report{t.reportCount > 1 ? 's' : ''}</span>
                    {t.escalationReason && <em>{t.escalationReason}</em>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section>{selected ? <TicketDetail id={selected} onChange={tickets.refresh} /> : <p className="hint">Select a ticket.</p>}</section>
        </div>
      )}
      {tab === 'volunteers' && <Volunteers />}
      {tab === 'supply' && (
        <table>
          <caption>Supply in the current map view</caption>
          <thead><tr><th>Name (all fake seed data)</th><th>Type</th><th>Available</th><th>Last confirmed</th></tr></thead>
          <tbody>
            {supply.data?.map((s) => (
              <tr key={s.itemId}><td>{s.name}</td><td>{s.type}</td><td>{s.available}</td><td>{new Date(s.lastConfirmed).toLocaleString()}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

function TicketDetail({ id, onChange }: { id: string; onChange: () => void }) {
  const d = usePoll(() => api<Detail>('GET', `/coordinator/tickets/${id}`), 5_000, [id]);
  const [reason, setReason] = useState(CLOSE_REASONS[0]!);
  const [headcount, setHeadcount] = useState(1);
  const [urgency, setUrgency] = useState(2);
  const [msg, setMsg] = useState('');
  const t = d.data;
  if (!t) return <p>{d.error || 'Loading…'}</p>;

  async function act(fn: () => Promise<unknown>) {
    setMsg('');
    try {
      await fn();
      await d.refresh();
      onChange();
    } catch (e) {
      setMsg(errorText(e));
    }
  }
  const open = !['helped', 'declined', 'not_found', 'closed_by_coordinator'].includes(t.status);

  return (
    <article className="card">
      <h2>Ticket <code>{t.ticketId.slice(0, 8)}</code></h2>
      {t.helplines && (
        <div className="emergency static">
          <strong>Safeguarding: never send volunteers.</strong>
          <ul className="plain">{t.helplines.map((h) => <li key={h.number}><a href={`tel:${h.number}`}>{h.name}: {h.number}</a></li>)}</ul>
        </div>
      )}
      {t.blurredImageUrl ? <img className="preview" src={t.blurredImageUrl} alt="Blurred report photo" /> : <p className="hint">No blurred image (blur failed or already deleted). Raw images are never shown.</p>}
      <dl>
        <dt>Status</dt><dd>{t.status}{t.escalationReason ? ` (${t.escalationReason})` : ''}</dd>
        <dt>Location</dt><dd>{t.lat.toFixed(5)}, {t.lng.toFixed(5)}</dd>
        <dt>Headcount</dt><dd>{t.triage?.headcount ?? '—'}</dd>
        <dt>Observations</dt><dd>{t.triage ? Object.entries(t.triage.observations).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none' : '—'}</dd>
        <dt>Landmarks</dt><dd>{t.triage?.landmarks.join(', ') || '—'}</dd>
        <dt>Supply hold</dt><dd>{t.supplyHold ? `${t.supplyHold.name} ×${t.supplyHold.quantity}${t.supplyHold.needsReconfirm ? ' (call shelter to re-confirm bed)' : ''}` : '—'}</dd>
        <dt>Team</dt><dd>{t.team?.join(', ') ?? (t.firstAcceptorId ? `${t.firstAcceptorId} (waiting for second)` : '—')}</dd>
      </dl>
      {open && (
        <>
          {(t.status === 'escalated' || t.status === 'stale') && !t.safeguarding && (
            <div className="row">
              {!t.triage && (
                <>
                  <label>People<input type="number" min={1} max={20} value={headcount} onChange={(e) => setHeadcount(Number(e.target.value))} /></label>
                  <label>Urgency<select value={urgency} onChange={(e) => setUrgency(Number(e.target.value))}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select></label>
                </>
              )}
              <button className="primary" onClick={() => act(() => api('POST', `/coordinator/tickets/${id}/requeue`, { headcount, urgency }))}>Confirm and send to dispatch</button>
            </div>
          )}
          <div className="row">
            <select value={reason} onChange={(e) => setReason(e.target.value)}>{CLOSE_REASONS.map((r) => <option key={r}>{r}</option>)}</select>
            <button className="secondary" onClick={() => act(() => api('POST', `/coordinator/tickets/${id}/close`, { reason }))}>Close with reason</button>
          </div>
        </>
      )}
      {msg && <p className="error">{msg}</p>}
      <h3>Audit trail</h3>
      <ol className="events">
        {t.events.map((e, i) => (
          <li key={i}>{new Date(e.timestamp).toLocaleTimeString()} · {e.actorRole} · {e.fromState} → {e.toState} · {e.reasonCode}</li>
        ))}
      </ol>
    </article>
  );
}

function Volunteers() {
  const v = usePoll(() => api<Vol[]>('GET', '/coordinator/volunteers'), 10_000);
  const [msg, setMsg] = useState('');
  const set = async (x: Vol, patch: Partial<Vol>) => {
    try {
      await api('POST', `/coordinator/volunteers/${x.volunteerId}/approve`, { approved: x.approved, verified: x.verified, kind: x.kind, vehicleType: x.vehicleType ?? 'NONE', ...patch });
      await v.refresh();
    } catch (e) {
      setMsg(errorText(e));
    }
  };
  return (
    <>
      <p className="hint">Approval lets a volunteer see tickets, or a donor list food. Verified (ID check, NGO sponsor in a real pilot) is required for night runs. Check the vehicle yourself: a car or van is needed for bulk food vessels.</p>
      {msg && <p className="error">{msg}</p>}
      <table>
        <thead><tr><th>Name</th><th>Approved</th><th>Verified</th><th>Type</th><th>Vehicle</th><th>On run</th></tr></thead>
        <tbody>
          {v.data?.map((x) => (
            <tr key={x.volunteerId}>
              <td>{x.displayName}</td>
              <td><input type="checkbox" checked={x.approved} onChange={(e) => set(x, { approved: e.target.checked })} /></td>
              <td>{x.kind !== 'donor' && <input type="checkbox" checked={x.verified} onChange={(e) => set(x, { verified: e.target.checked })} />}</td>
              <td>
                {x.kind === 'donor' ? (
                  'food donor'
                ) : (
                  <select value={x.kind} onChange={(e) => set(x, { kind: e.target.value as Vol['kind'] })}><option value="volunteer">volunteer</option><option value="partner_vehicle">partner vehicle</option></select>
                )}
              </td>
              <td>
                {x.kind !== 'donor' && (
                  <select value={x.vehicleType ?? 'NONE'} onChange={(e) => set(x, { vehicleType: e.target.value as Vol['vehicleType'] })}>
                    {(['NONE', 'BIKE', 'SCOOTER', 'CAR', 'VAN'] as const).map((v) => <option key={v} value={v}>{v === 'NONE' ? 'none' : v.toLowerCase()}</option>)}
                  </select>
                )}
              </td>
              <td>{x.activeTicketId ? x.activeTicketId.slice(0, 8) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
