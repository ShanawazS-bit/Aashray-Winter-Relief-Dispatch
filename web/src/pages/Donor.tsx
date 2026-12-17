import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorText, presignedPost } from '../lib/api';
import { AUTH_MODE } from '../lib/config';
import { prepareImage } from '../lib/image';
import { usePoll } from '../lib/usePoll';

interface Listing {
  listingId: string;
  packaging: 'INDIVIDUAL_PACKS' | 'BULK_VESSELS';
  portions: number;
  createdAt: number;
  state: string;
  readyAt: number | null;
  booked: boolean;
  retryReady: boolean;
  deliveredAt: number | null;
  message: string;
}

/** Link a WhatsApp number (stored only as a hash) so the donor can list by voice note. */
function WhatsAppNumber({ onDone }: { onDone: () => Promise<void> }) {
  const [phone, setPhone] = useState('+91');
  const [msg, setMsg] = useState('');
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('POST', '/donor/register', { whatsapp: phone });
      await onDone();
    } catch (er) {
      setMsg(errorText(er));
    }
  }
  return (
    <form className="card" onSubmit={save}>
      <label>
        WhatsApp number (optional, to list food by voice note)
        <input type="tel" inputMode="tel" autoComplete="tel" pattern="\+91[6-9][0-9]{9}" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^+0-9]/g, ''))} />
      </label>
      <button type="submit">Link number</button>
      {msg && <p className="error" role="alert">{msg}</p>}
    </form>
  );
}

/** Food donors: list surplus food. Every listing is checked again at pickup. All demo data is fake. */
export default function Donor() {
  const [me, setMe] = useState<{ approved?: boolean; whatsapp?: boolean } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    (async () => {
      try {
        await api('POST', '/donor/register');
        setMe(await api('GET', '/donor/me'));
      } catch (e) {
        setErr(errorText(e));
      }
    })();
  }, []);
  const approved = me?.approved === true;
  const listings = usePoll(() => (approved ? api<Listing[]>('GET', '/donor/listings') : Promise.resolve([])), 10_000, [approved]);

  return (
    <main className="page">
      <nav className="top"><Link to="/staff">Account</Link></nav>
      <h1>List surplus food</h1>
      {err && <p className="error">{err}</p>}
      {me && !approved && <p className="warn">Thanks for signing up. A coordinator must approve you before you can list food.</p>}
      {me && !me.whatsapp && <WhatsAppNumber onDone={async () => setMe(await api('GET', '/donor/me'))} />}
      {me?.whatsapp && <p className="hint">Your WhatsApp number is linked: you can also list food by sending us a voice note.</p>}
      {approved && <ListingForm onDone={listings.refresh} />}
      {approved && (
        <>
          <h2>Your listings</h2>
          {listings.data?.length === 0 && <p className="hint">Nothing listed yet.</p>}
          <ul className="plain">
            {listings.data?.map((l) => (
              <li key={l.listingId} className="card">
                <strong>{l.portions} {l.packaging === 'BULK_VESSELS' ? 'portions in bulk vessels' : 'packed meals'}</strong> · {l.state}
                <p className="hint">{new Date(l.createdAt).toLocaleTimeString()} · {l.message}</p>
                {l.booked && l.readyAt && <ReadyButton listingId={l.listingId} readyAt={l.readyAt} onDone={listings.refresh} />}
                {l.retryReady && <RetryReady listingId={l.listingId} onDone={listings.refresh} />}
                {l.deliveredAt && <p className="ok">✓ Delivered {new Date(l.deliveredAt).toLocaleTimeString()} · confirmed by the meal point's code</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}

/** Local datetime-local value, `minutes` from now. */
const localInput = (minutes: number) => new Date(Date.now() + minutes * 60_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

async function uploadTrayPhoto(listingId: string, photo: File) {
  const { upload } = await api<{ upload: { url: string; fields: Record<string, string> } }>('POST', '/donor/listings/upload', { listingId });
  await presignedPost(upload, await prepareImage(photo));
}

/** A listing that has not started its run yet (normally for seconds): sending again is safe. */
function RetryReady({ listingId, onDone }: { listingId: string; onDone: () => Promise<unknown> }) {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  async function retry() {
    setBusy(true);
    setMsg('');
    try {
      await api('POST', `/donor/listings/${listingId}/ready`);
      await onDone();
    } catch (err) {
      setMsg(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {msg && <p className="error" role="alert">{msg}</p>}
      <button type="button" disabled={busy} onClick={retry}>{busy ? 'Sending…' : 'Not moving? Send again'}</button>
    </>
  );
}

/** A booked listing: once the food is packed, the tray photo sends it out. */
function ReadyButton({ listingId, readyAt, onDone }: { listingId: string; readyAt: number; onDone: () => Promise<unknown> }) {
  const [photo, setPhoto] = useState<File | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  async function ready(e: React.FormEvent) {
    e.preventDefault();
    if (!photo) return;
    setBusy(true);
    setMsg('');
    try {
      await uploadTrayPhoto(listingId, photo);
      await api('POST', `/donor/listings/${listingId}/ready`);
      await onDone();
    } catch (err) {
      setMsg(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={ready}>
      <p className="hint">Ready at {new Date(readyAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
      <label>
        Photo of the packed trays
        <input type="file" accept="image/*" capture="environment" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} required />
      </label>
      {msg && <p className="error" role="alert">{msg}</p>}
      <button className="primary" disabled={busy || !photo}>{busy ? 'Sending…' : 'Food ready'}</button>
    </form>
  );
}

function ListingForm({ onDone }: { onDone: () => Promise<unknown> }) {
  const [packaging, setPackaging] = useState<'INDIVIDUAL_PACKS' | 'BULK_VESSELS'>('INDIVIDUAL_PACKS');
  const [portions, setPortions] = useState(20);
  const [later, setLater] = useState(false);
  const [readyAt, setReadyAt] = useState(() => localInput(120));
  const [pickupName, setPickupName] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [where, setWhere] = useState<{ lat: number; lng: number } | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const locate = () =>
    navigator.geolocation.getCurrentPosition(
      (p) => setWhere({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => setMsg('Could not get your location. Allow location to list food.'),
      { enableHighAccuracy: true, timeout: 10_000 },
    );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if ((!later && !photo) || !where) return;
    setBusy(true);
    setMsg('');
    try {
      const listingId = crypto.randomUUID();
      if (!later) await uploadTrayPhoto(listingId, photo!);
      const res = await api<{ nightPickup?: boolean }>('POST', '/donor/listings', { listingId, packaging, portions, pickupName, ...where, ...(later && { readyAt: new Date(readyAt).getTime() }) });
      setMsg(
        later
          ? `Booked. When the food is packed, add the tray photo below and tap Food ready.${res.nightPickup ? ' This is a night pickup (10 PM to 6 AM): it needs two volunteers or a partner van, so book early.' : ''}`
          : 'Listed. A volunteer will be matched if a meal point can take it.',
      );
      setPhoto(null);
      await onDone();
    } catch (err) {
      setMsg(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <fieldset>
        <legend>How is it packed?</legend>
        <label><input type="radio" checked={packaging === 'INDIVIDUAL_PACKS'} onChange={() => setPackaging('INDIVIDUAL_PACKS')} /> Individual packs (any volunteer, bike or scooter)</label>
        <label><input type="radio" checked={packaging === 'BULK_VESSELS'} onChange={() => setPackaging('BULK_VESSELS')} /> Bulk vessels (car or van only; goes to a shelter or hunger spot that can serve it)</label>
      </fieldset>
      <label>Portions<input type="number" min={1} max={500} value={portions} onChange={(e) => setPortions(Number(e.target.value))} required /></label>
      <label><input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} /> Ready later (for example when the function ends)</label>
      {later && <label>Ready at<input type="datetime-local" value={readyAt} min={localInput(15)} max={localInput(24 * 60)} onChange={(e) => setReadyAt(e.target.value)} required /></label>}
      <label>Pickup point name<input maxLength={80} value={pickupName} onChange={(e) => setPickupName(e.target.value)} placeholder="Kitchen back door, ask for the manager" required /></label>
      {!later && (
        <label>
          Photo of the packed trays
          <input type="file" accept="image/*" capture="environment" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} required />
        </label>
      )}
      <p>
        {where ? 'Pickup location set.' : <button type="button" className="secondary" onClick={locate}>Use my location for pickup</button>}{' '}
        {AUTH_MODE === 'dev' && !where && <button type="button" className="secondary" onClick={() => setWhere({ lat: 23.3821, lng: 85.2915 })}>Demo pickup (Ratu Road)</button>}
      </p>
      <p className="hint">Faces in the photo are blurred before anyone sees it. The volunteer checks the food at pickup.</p>
      {msg && <p className="warn">{msg}</p>}
      <button className="primary wide" disabled={busy || (!later && !photo) || !where}>{busy ? 'Listing…' : later ? 'Book pickup' : 'List food'}</button>
    </form>
  );
}
