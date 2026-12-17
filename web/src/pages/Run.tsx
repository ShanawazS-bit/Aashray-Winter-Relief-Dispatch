import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorText, presignedPost } from '../lib/api';
import { prepareImage } from '../lib/image';
import { usePoll } from '../lib/usePoll';
import { supplyLabel, type TicketPreview } from './Volunteer';

interface RunView extends TicketPreview {
  assignedToMe: boolean;
  lat?: number;
  lng?: number;
  landmarks?: string[];
  pickupName?: string | null;
  teamSize?: number;
  destination?: { name: string; type: string; lat: number; lng: number; quantity: number } | null;
  blurredImageUrl?: string | null;
  requiresHandoffCode?: boolean;
}

const geoLink = (lat: number, lng: number) => `geo:${lat},${lng}?q=${lat},${lng}`;

export default function Run() {
  const { ticketId = '' } = useParams();
  const nav = useNavigate();
  const { data: t, error: loadError, refresh } = usePoll(() => api<RunView>('GET', `/volunteer/tickets/${ticketId}`), 10_000, [ticketId]);
  const [photoKey, setPhotoKey] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function act(fn: () => Promise<unknown>, after?: () => void) {
    setBusy(true);
    setError('');
    try {
      await fn();
      after?.();
      await refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const progress = (to: string) => act(() => api('POST', `/volunteer/tickets/${ticketId}/progress`, { to }));
  const close = (outcome: 'helped' | 'declined' | 'not_found') =>
    act(() => api('POST', `/volunteer/tickets/${ticketId}/close`, { outcome, photoKey: photoKey || undefined, code: code || undefined }), () => nav('/volunteer'));

  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    await act(async () => {
      const r = await api<{ key: string; upload: { url: string; fields: Record<string, string> } }>('POST', `/volunteer/tickets/${ticketId}/dropoff-upload`);
      await presignedPost(r.upload, await prepareImage(f));
      setPhotoKey(r.key);
    });
  }

  if (!t) return <main className="page">{loadError ? <p className="error">{loadError}</p> : <p>Loading…</p>}</main>;
  if (!t.assignedToMe) return <main className="page"><p>This run is not assigned to you.</p><Link to="/volunteer">Back</Link></main>;

  return (
    <main className="page">
      <nav className="top"><Link to="/volunteer">All requests</Link></nav>
      <h1>Your run</h1>
      <p className="tag">{t.status.replace('_', ' ')}</p>
      {t.night && <p className="warn">Night run: stay with your partner the whole time. Team of {t.teamSize}.</p>}
      <section className="card">
        <h2>Pick up</h2>
        {t.blurredImageUrl && <img className="preview" src={t.blurredImageUrl} alt={t.food ? 'Photo of the packed trays' : 'Blurred photo from the report'} />}
        {t.food ? (
          <>
            <p>{t.pickupName}: {t.food.portions} {t.food.packaging === 'BULK_VESSELS' ? 'portions in bulk vessels' : 'packed meals'}, {t.food.minutesLeft} min left</p>
            <p className="warn">Check the food at pickup: hot food still hot, cold food still cold, packed as in the photo. If not, close as "not found" and do not deliver it.</p>
          </>
        ) : (
          <p>{t.headcount} {t.headcount === 1 ? 'person' : 'people'} · {t.landmarks?.join(', ')}</p>
        )}
        {t.lat !== undefined && t.lng !== undefined && <a className="button secondary" href={geoLink(t.lat, t.lng)}>Open in maps</a>}
      </section>
      {t.destination && (
        <section className="card">
          <h2>{supplyLabel(t.destination.type as TicketPreview['supplyType'])}</h2>
          <p>{t.destination.name} · {t.destination.quantity} reserved for you</p>
          <a className="button secondary" href={geoLink(t.destination.lat, t.destination.lng)}>Directions</a>
        </section>
      )}
      <section className="card">
        <h2>Steps</h2>
        <div className="row">
          <button className="secondary" disabled={busy || t.status !== 'assigned'} onClick={() => progress('en_route')}>On the way</button>
          <button className="secondary" disabled={busy || t.status === 'awaiting_handoff'} onClick={() => progress('awaiting_handoff')}>Arrived at handoff</button>
        </div>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={onPhoto} />
        <button className="secondary wide" disabled={busy} onClick={() => fileRef.current?.click()}>{photoKey ? 'Drop-off photo saved ✓ (retake)' : 'Take drop-off photo'}</button>
        {t.requiresHandoffCode && (
          <label>
            Code from the shelter caretaker
            <input inputMode="numeric" pattern="[0-9]*" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </label>
        )}
        <button className="primary wide" disabled={busy || !photoKey || (t.requiresHandoffCode && code.length < 4)} onClick={() => close('helped')}>Helped: close run</button>
      </section>
      <section className="card">
        <h2>Other outcomes</h2>
        <p className="hint">Declining help is a valid choice. Respect it.</p>
        <div className="row">
          <button className="secondary" disabled={busy} onClick={() => close('declined')}>Person declined help</button>
          <button className="secondary" disabled={busy} onClick={() => close('not_found')}>Could not find anyone</button>
        </div>
        <button className="danger wide" disabled={busy} onClick={() => act(() => api('POST', `/volunteer/tickets/${ticketId}/withdraw`), () => nav('/volunteer'))}>Withdraw (hand back to coordinator)</button>
      </section>
      {error && <p className="error">{error}</p>}
    </main>
  );
}
