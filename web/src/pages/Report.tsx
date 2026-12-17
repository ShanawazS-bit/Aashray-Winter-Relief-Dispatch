import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CHILDLINE, EMERGENCY } from '../lib/config';
import { isFreshCapture, prepareImage } from '../lib/image';
import { myReports, queueReport, serverNow, syncServerTime } from '../lib/reports';

type Geo = { lat: number; lng: number } | null;

export function EmergencyBanner() {
  return (
    <a className="emergency" href={`tel:${EMERGENCY}`}>
      <span className="big">Call {EMERGENCY}</span>
      <span>If someone is unresponsive, injured or in danger, call now. This app is not an emergency service.</span>
    </a>
  );
}

export default function Report() {
  const nav = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string; capturedAt: number } | null>(null);
  const [geo, setGeo] = useState<Geo>(null);
  const [geoError, setGeoError] = useState('');
  const [child, setChild] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reportId = useRef(crypto.randomUUID());

  useEffect(() => {
    void syncServerTime();
  }, []);

  function locate() {
    setGeoError('');
    if (!navigator.geolocation) return setGeoError('Location is not available on this device.');
    navigator.geolocation.getCurrentPosition(
      (p) => setGeo({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => setGeoError('We need your location to send help to the right place. Allow location and try again.'),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  }

  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    setError('');
    const f = e.target.files?.[0];
    if (!f) return;
    if (!isFreshCapture(f)) {
      setError('Please take a new photo now, not one from your gallery.');
      return;
    }
    try {
      const blob = await prepareImage(f);
      setPhoto({ blob, url: URL.createObjectURL(blob), capturedAt: serverNow() });
      if (!geo) locate();
    } catch {
      setError('Could not read that photo. Try again.');
    }
  }

  async function submit() {
    if (!photo || !geo) return;
    setBusy(true);
    const id = await queueReport({ reportId: reportId.current, photo: photo.blob, lat: geo.lat, lng: geo.lng, capturedAt: photo.capturedAt, childConcern: child });
    nav(`/status/${id}`);
  }

  const recent = myReports().slice(0, 3);

  return (
    <main className="page">
      <EmergencyBanner />
      <h1>Someone sleeping out in the cold?</h1>
      <p className="lead">Send a photo and your location. Volunteers nearby can bring a blanket or a shelter bed. Faces are blurred before anyone sees the photo.</p>

      <section className="card">
        <h2>1. Photo</h2>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={onPhoto} hidden />
        {photo ? (
          <>
            <img className="preview" src={photo.url} alt="Your photo (only a blurred copy is ever shown to anyone)" />
            <button className="secondary" onClick={() => fileRef.current?.click()}>Retake</button>
          </>
        ) : (
          <button className="primary" onClick={() => fileRef.current?.click()}>Take photo</button>
        )}
        <p className="hint">Please keep your distance and ask before photographing if the person is awake.</p>
      </section>

      <section className="card">
        <h2>2. Location</h2>
        {geo ? <p className="ok">Location captured.</p> : <button className="secondary" onClick={locate}>Use my location</button>}
        {geoError && <p className="error">{geoError}</p>}
      </section>

      <section className="card">
        <label className="check">
          <input type="checkbox" checked={child} onChange={(e) => setChild(e.target.checked)} />
          <span>A child may be involved, or something feels wrong (for example, someone being controlled)</span>
        </label>
        {child && (
          <p className="warn">
            This goes straight to a coordinator, not to volunteers. You can also call Childline <a href={`tel:${CHILDLINE}`}>{CHILDLINE}</a> or <a href={`tel:${EMERGENCY}`}>{EMERGENCY}</a>.
          </p>
        )}
      </section>

      {error && <p className="error">{error}</p>}
      <button className="primary wide" disabled={!photo || !geo || busy} onClick={submit}>
        {busy ? 'Sending…' : 'Send report'}
      </button>
      <p className="hint">You will only see whether help is on the way. Nobody can use this app to find where a person is.</p>

      {recent.length > 0 && (
        <section className="card">
          <h2>Your recent reports</h2>
          <ul className="plain">
            {recent.map((r) => (
              <li key={r.reportId}>
                <Link to={`/status/${r.reportId}`}>Report from {new Date(r.createdAt).toLocaleTimeString()}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <footer className="foot">
        <Link to="/staff">Volunteer, coordinator or shelter staff? Sign in</Link>
      </footer>
    </main>
  );
}
