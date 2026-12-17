import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CHILDLINE, EMERGENCY } from '../lib/config';
import { isFreshCapture, prepareImage } from '../lib/image';
import { LangToggle, useT } from '../lib/i18n';
import { myReports, queueReport, serverNow, syncServerTime, type Taps } from '../lib/reports';

type Geo = { lat: number; lng: number } | null;

export function EmergencyBanner() {
  const t = useT();
  return (
    <a className="emergency" href={`tel:${EMERGENCY}`}>
      <span className="big">{t('Call')} {EMERGENCY}</span>
      <span>{t('If someone is unresponsive, injured or in danger, call now. This app is not an emergency service.')}</span>
    </a>
  );
}

export default function Report() {
  const nav = useNavigate();
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string; capturedAt: number } | null>(null);
  const [geo, setGeo] = useState<Geo>(null);
  const [geoError, setGeoError] = useState('');
  const [child, setChild] = useState(false);
  const [taps, setTaps] = useState<Taps>({ peopleCount: 1, elderly: false, noCover: false, wetClothes: false, unresponsive: false, landmark: '' });
  const tap = (k: 'elderly' | 'noCover' | 'wetClothes' | 'unresponsive') => (e: React.ChangeEvent<HTMLInputElement>) => setTaps({ ...taps, [k]: e.target.checked });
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
    const id = await queueReport({ reportId: reportId.current, photo: photo.blob, lat: geo.lat, lng: geo.lng, capturedAt: photo.capturedAt, childConcern: child, taps: { ...taps, landmark: taps.landmark?.trim() || undefined } });
    nav(`/status/${id}`);
  }

  const recent = myReports().slice(0, 3);

  return (
    <main className="page">
      <EmergencyBanner />
      <LangToggle />
      <h1>{t('Someone sleeping out in the cold?')}</h1>
      <p className="lead">{t('Send a photo and your location. Volunteers nearby can bring a blanket or a shelter bed. Faces are blurred before anyone sees the photo.')}</p>

      <section className="card">
        <h2>{t('1. Photo')}</h2>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={onPhoto} hidden />
        {photo ? (
          <>
            <img className="preview" src={photo.url} alt={t('Your photo (only a blurred copy is ever shown to anyone)')} />
            <button className="secondary" onClick={() => fileRef.current?.click()}>{t('Retake')}</button>
          </>
        ) : (
          <button className="primary" onClick={() => fileRef.current?.click()}>{t('Take photo')}</button>
        )}
        <p className="hint">{t('Photograph the surroundings or blankets, not faces. Keep your distance and ask first if the person is awake.')}</p>
      </section>

      <section className="card">
        <h2>{t('2. Location')}</h2>
        {geo ? <p className="ok">{t('Location captured.')}</p> : <button className="secondary" onClick={locate}>{t('Use my location')}</button>}
        {geoError && <p className="error">{t(geoError)}</p>}
      </section>

      <section className="card">
        <h2>{t('3. What you can see')}</h2>
        <div className="stepper" role="group" aria-labelledby="people-count">
          <span id="people-count">{t('How many people?')}</span>
          <span className="row">
            <button type="button" className="secondary" aria-label={t('One fewer person')} disabled={taps.peopleCount <= 1} onClick={() => setTaps({ ...taps, peopleCount: taps.peopleCount - 1 })}>−</button>
            <output aria-live="polite">{taps.peopleCount}</output>
            <button type="button" className="secondary" aria-label={t('One more person')} disabled={taps.peopleCount >= 20} onClick={() => setTaps({ ...taps, peopleCount: taps.peopleCount + 1 })}>+</button>
          </span>
        </div>
        <label className="check"><input type="checkbox" checked={taps.noCover} onChange={tap('noCover')} /><span>{t('No blanket or warm cover')}</span></label>
        <label className="check"><input type="checkbox" checked={taps.wetClothes} onChange={tap('wetClothes')} /><span>{t('Wet clothes')}</span></label>
        <label className="check"><input type="checkbox" checked={taps.elderly} onChange={tap('elderly')} /><span>{t('An elderly person')}</span></label>
        <label className="check"><input type="checkbox" checked={taps.unresponsive} onChange={tap('unresponsive')} /><span>{t('Not responding, or injured')}</span></label>
        {taps.unresponsive && <p className="warn">{t('Call now:')} <a href={`tel:${EMERGENCY}`}>{EMERGENCY}</a>. {t('A coordinator also sees this at once.')}</p>}
        <label>
          <span>{t('Landmark (optional)')}</span>
          <input type="text" maxLength={120} value={taps.landmark} placeholder={t('Near the bus stand gate')} onChange={(e) => setTaps({ ...taps, landmark: e.target.value })} />
        </label>
      </section>

      <section className="card">
        <label className="check">
          <input type="checkbox" checked={child} onChange={(e) => setChild(e.target.checked)} />
          <span>{t('A child may be involved, or something feels wrong (for example, someone being controlled)')}</span>
        </label>
        {child && (
          <p className="warn">
            {t('This goes straight to a coordinator, not to volunteers. You can also call:')} {t('Childline')} <a href={`tel:${CHILDLINE}`}>{CHILDLINE}</a> {t('or')} <a href={`tel:${EMERGENCY}`}>{EMERGENCY}</a>.
          </p>
        )}
      </section>

      {error && <p className="error">{t(error)}</p>}
      <button className="primary wide" disabled={!photo || !geo || busy} onClick={submit}>
        {t(busy ? 'Sending…' : 'Send report')}
      </button>
      <p className="hint">{t('You will only see whether help is on the way. Nobody can use this app to find where a person is.')}</p>

      {recent.length > 0 && (
        <section className="card">
          <h2>{t('Your recent reports')}</h2>
          <ul className="plain">
            {recent.map((r) => (
              <li key={r.reportId}>
                <Link to={`/status/${r.reportId}`}>{t('Report from')} {new Date(r.createdAt).toLocaleTimeString()}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <footer className="foot">
        <Link to="/staff">{t('Volunteer, coordinator or shelter staff? Sign in')}</Link>
      </footer>
    </main>
  );
}
