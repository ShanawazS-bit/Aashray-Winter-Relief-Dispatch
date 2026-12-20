import { useEffect, useRef, useState } from 'react';
import {
  closeVolunteerTicket,
  compressImageToJpeg,
  errorText,
  getVolunteerTicket,
  progressVolunteerTicket,
  reportVolunteerPosition,
  requestDropoffUpload,
  uploadPresignedJpeg,
  withdrawVolunteerTicket,
  type VolunteerOutcome,
  type VolunteerTicketDetail,
} from '../lib/api';
import { usePoll } from '../lib/usePoll';
import {
  BrutalButton,
  BrutalCard,
  BrutalInput,
  BrutalSkeleton,
  BrutalToast,
  CameraIcon,
  MapPinIcon,
  NavigationIcon,
} from './ui';

const gmapsDirUrl = (lat: number, lng: number) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

const SHARE_EVERY_MS = 30_000;

/**
 * While the team is on its way or at the handoff, send the phone's position about every 30 s so
 * coordinators can see the team. Only coordinators see it; the server deletes it when the run closes.
 */
function useSharePosition(ticketId: string, active: boolean) {
  const [state, setState] = useState<'off' | 'sharing' | 'denied' | 'unavailable'>('off');
  useEffect(() => {
    if (!active) return setState('off');
    if (!('geolocation' in navigator)) return setState('unavailable');
    let last = 0;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        setState('sharing');
        if (Date.now() - last < SHARE_EVERY_MS) return;
        last = Date.now();
        void reportVolunteerPosition(ticketId, p.coords.latitude, p.coords.longitude).catch(() => {
          last = 0; // try again with the next fix
        });
      },
      (e) => setState(e.code === e.PERMISSION_DENIED ? 'denied' : 'unavailable'),
      { enableHighAccuracy: true, maximumAge: 15_000, timeout: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [ticketId, active]);
  return state;
}

export interface ActiveTaskPanelProps {
  ticketId: string;
  onFinished: (message: string) => void;
}

export function ActiveTaskPanel({ ticketId, onFinished }: ActiveTaskPanelProps) {
  const {
    data: t,
    error: loadError,
    refresh,
  } = usePoll<VolunteerTicketDetail>(() => getVolunteerTicket(ticketId), 10_000, [ticketId]);

  const [photoKey, setPhotoKey] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'error' | 'success' } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sharing = useSharePosition(ticketId, !!t?.assignedToMe && (t.status === 'en_route' || t.status === 'awaiting_handoff'));

  async function handleProgress(to: 'en_route' | 'awaiting_handoff') {
    setBusy(true);
    setToast(null);
    try {
      await progressVolunteerTicket(ticketId, to);
      await refresh();
      setToast({ msg: to === 'en_route' ? 'Status updated: En Route' : 'Status updated: Arrived at Handoff', tone: 'success' });
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleProofFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setBusy(true);
    setToast(null);
    try {
      const jpeg = await compressImageToJpeg(f);
      const { key, upload } = await requestDropoffUpload(ticketId);
      await uploadPresignedJpeg(upload, jpeg);
      setPhotoKey(key);
      setToast({ msg: 'Proof photo uploaded!', tone: 'success' });
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  async function handleClose(outcome: VolunteerOutcome) {
    setBusy(true);
    setToast(null);
    try {
      await closeVolunteerTicket(ticketId, {
        outcome,
        ...(outcome === 'helped' ? { photoKey, ...(t?.requiresHandoffCode ? { code } : {}) } : {}),
      });
      onFinished(
        outcome === 'helped'
          ? 'Run closed as Helped. Thank you!'
          : outcome === 'declined'
            ? 'Run closed: Person declined help.'
            : 'Run closed: Not found.',
      );
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleWithdraw() {
    setBusy(true);
    setToast(null);
    try {
      await withdrawVolunteerTicket(ticketId);
      onFinished('Withdrew from run. Ticket returned to coordinator.');
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  if (!t) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {loadError ? (
          <BrutalCard style={{ background: '#FDE8E4', borderColor: 'var(--bg-terracotta)' }}>
            <p className="error" style={{ margin: 0 }}>{loadError}</p>
          </BrutalCard>
        ) : (
          <>
            <BrutalSkeleton height={140} />
            <BrutalSkeleton height={160} />
            <BrutalSkeleton height={100} />
          </>
        )}
      </div>
    );
  }

  if (!t.assignedToMe) {
    return (
      <BrutalCard>
        <p style={{ margin: 0, fontWeight: 700 }}>This run is not assigned to your team.</p>
      </BrutalCard>
    );
  }

  const statusLabel =
    t.status === 'en_route'
      ? 'EN ROUTE'
      : t.status === 'awaiting_handoff'
        ? 'AT HANDOFF'
        : 'IN PROGRESS';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <BrutalToast message={toast?.msg ?? null} tone={toast?.tone ?? 'neutral'} onDismiss={() => setToast(null)} />

      {/* Top Emerald Status Banner over horizontal rule */}
      <div style={{ position: 'relative', textAlign: 'center', margin: '2px 0' }}>
        <div
          aria-hidden="true"
          style={{ position: 'absolute', top: '50%', left: 0, right: 0, height: 2, background: 'var(--accent-emerald)', zIndex: 0 }}
        />
        <span
          className="nb-pill nb-pill--emerald"
          style={{ position: 'relative', zIndex: 1, fontSize: 11, fontWeight: 800, padding: '4px 14px', letterSpacing: '0.04em' }}
        >
          ASSIGNED TASK • {statusLabel}
        </span>
      </div>

      {sharing !== 'off' && (
        <p role="status" className="nb-muted" style={{ margin: 0, fontSize: 12.5, fontWeight: 700, textAlign: 'center' }}>
          {sharing === 'sharing'
            ? 'Sharing your location with coordinators while on this run. It is deleted when the run closes.'
            : sharing === 'denied'
              ? 'Location is off for this site, so coordinators cannot see your team on the map. The run still works.'
              : 'Your location is not available right now. The run still works.'}
        </p>
      )}

      {/* Quick Progress Transition Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
        <BrutalButton
          variant={t.status === 'assigned' ? 'pine' : 'secondary'}
          disabled={busy || t.status !== 'assigned'}
          onClick={() => void handleProgress('en_route')}
          style={{ fontSize: 12.5, padding: '8px 10px' }}
        >
          {t.status === 'assigned' ? 'Start: En Route' : '✓ En Route'}
        </BrutalButton>
        <BrutalButton
          variant={t.status !== 'awaiting_handoff' ? 'pine' : 'secondary'}
          disabled={busy || t.status === 'awaiting_handoff'}
          onClick={() => void handleProgress('awaiting_handoff')}
          style={{ fontSize: 12.5, padding: '8px 10px' }}
        >
          {t.status === 'awaiting_handoff' ? '✓ At Handoff' : 'Arrived at Handoff'}
        </BrutalButton>
      </div>

      {t.night && (
        <div className="warn" style={{ fontSize: 12.5, fontWeight: 700 }}>
          Night rule active: stay with your partner the whole time (team of {t.teamSize ?? 2}).
        </div>
      )}

      {/* BLURRED PHOTO Card */}
      <BrutalCard style={{ padding: '12px' }}>
        <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 8 }}>
          BLURRED PHOTO
        </div>
        <div
          style={{
            position: 'relative',
            height: 124,
            borderRadius: 10,
            border: '2px solid #0D0D0D',
            overflow: 'hidden',
            background: '#2C2A27',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {t.blurredImageUrl && (
            <img
              src={t.blurredImageUrl}
              alt={t.food ? 'Blurred photo of packed trays' : 'Blurred photo from citizen report'}
              style={{ width: '100%', height: '100%', objectFit: 'cover', filter: 'blur(2px)' }}
            />
          )}
          <div
            style={{
              position: 'absolute',
              inset: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                background: 'rgba(13, 13, 13, 0.78)',
                color: '#EDDBBB',
                borderRadius: 8,
                padding: '8px 12px',
                textAlign: 'center',
                border: '1px solid rgba(255,255,255,0.2)',
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.03em' }}>
                REKOGNITION PRIVACY BLUR • NO FACES SHOWN
              </div>
              <div style={{ fontSize: 10.5, opacity: 0.9, marginTop: 2 }}>
                Original photo purged on ticket close
              </div>
            </div>
          </div>
        </div>
      </BrutalCard>

      {/* EXACT PIN & LOCATION Card */}
      <BrutalCard style={{ padding: '12px' }}>
        <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 8 }}>
          EXACT PIN &amp; LOCATION
        </div>

        {/* Mini Map Graphic with Pin & Exact Coords */}
        <div
          style={{
            position: 'relative',
            borderRadius: 10,
            border: '2px solid #0D0D0D',
            overflow: 'hidden',
            background: '#EFE7D6',
            marginBottom: 8,
          }}
        >
          <svg viewBox="0 0 360 96" width="100%" height="96" style={{ display: 'block', background: '#E9E0CE' }} aria-hidden="true">
            <path d="M0 24 L360 12 M0 60 L360 72 M45 0 L75 96 M145 0 L125 96 M250 0 L280 96" stroke="#CFC4AE" strokeWidth="6" />
            <path d="M0 44 L360 40 M180 0 L195 96" stroke="#EDDBBB" strokeWidth="9" />
            <path d="M0 44 L360 40 M180 0 L195 96" stroke="#B8B0A0" strokeWidth="1.5" />
          </svg>
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              padding: '0 14px',
            }}
          >
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: '9999px',
                background: 'var(--bg-terracotta)',
                color: '#EDDBBB',
                border: '2px solid #0D0D0D',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <MapPinIcon size={18} />
            </div>
            <div
              style={{
                background: 'rgba(247, 243, 233, 0.94)',
                border: '2px solid #0D0D0D',
                borderRadius: 8,
                padding: '5px 10px',
                fontSize: 12,
                fontWeight: 800,
                lineHeight: 1.25,
              }}
            >
              <div>{t.pickupName ? `Pickup: ${t.pickupName}` : `Area ${t.area}`}</div>
              <div style={{ color: '#524C44', fontWeight: 700 }}>
                {t.lat?.toFixed(5)}, {t.lng?.toFixed(5)}
                {t.distanceKm !== undefined ? ` (${t.distanceKm} km)` : ''}
              </div>
            </div>
          </div>
        </div>

        {t.lat !== undefined && t.lng !== undefined && (
          <a
            href={gmapsDirUrl(t.lat, t.lng)}
            target="_blank"
            rel="noopener noreferrer"
            className="nb-btn nb-btn--secondary nb-btn--full"
            style={{ fontSize: 13, minHeight: 40 }}
          >
            <NavigationIcon size={15} />
            <span>NAVIGATE (GOOGLE MAPS)</span>
          </a>
        )}

        {t.destination && (
          <div
            style={{
              marginTop: 8,
              padding: '8px 10px',
              borderRadius: 8,
              border: '2px solid #0D0D0D',
              background: 'var(--surface-parchment)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              fontSize: 12.5,
              fontWeight: 700,
            }}
          >
            <div>
              <div>{t.destination.name}</div>
              <div className="nb-muted" style={{ fontSize: 11.5 }}>
                {t.destination.quantity} reserved • {t.destination.type.replace('_', ' ')}
              </div>
            </div>
            <a
              href={gmapsDirUrl(t.destination.lat, t.destination.lng)}
              target="_blank"
              rel="noopener noreferrer"
              className="nb-pill nb-pill--pine"
            >
              DROP-OFF MAP
            </a>
          </div>
        )}
      </BrutalCard>

      {/* REPORTER TAP ANSWERS / FOOD CHECK Card */}
      <BrutalCard style={{ padding: '12px' }}>
        <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 8 }}>
          {t.food ? 'FOOD RESCUE CHECKLIST' : 'REPORTER TAP ANSWERS'}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {t.food ? (
            <>
              <span className="nb-chip">{t.food.portions} {t.food.packaging === 'BULK_VESSELS' ? 'bulk portions' : 'packed meals'}</span>
              <span className="nb-chip">{t.food.minutesLeft} min left</span>
            </>
          ) : (
            <span className="nb-chip">{t.headcount ?? 1} {t.headcount === 1 ? 'Person' : 'People'}</span>
          )}
          {t.supplyType && <span className="nb-chip">{t.supplyType.replace('_', ' ')}</span>}
          {t.destinationName && <span className="nb-chip">{t.destinationName}</span>}
        </div>
        {t.landmarks && t.landmarks.length > 0 && (
          <p style={{ margin: '8px 0 0', fontSize: 12.5, fontWeight: 600 }}>
            <strong>Landmark:</strong> {t.landmarks.join(', ')}
          </p>
        )}
        {t.food && (
          <p className="warn" style={{ margin: '8px 0 0', fontSize: 12, fontWeight: 700 }}>
            Check food at pickup: hot still hot, cold still cold, sealed as pictured. If unsafe, close as Not Found.
          </p>
        )}
      </BrutalCard>

      {/* Close & Proof Flow */}
      <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={handleProofFile} hidden />
      <BrutalButton
        variant="success"
        fullWidth
        disabled={busy}
        onClick={() => fileRef.current?.click()}
        style={{ fontSize: 14, padding: '10px 14px' }}
      >
        <CameraIcon size={18} />
        <span>{photoKey ? '✓ PROOF PHOTO SAVED (TAP TO RETAKE)' : '📷 UPLOAD PROOF OF DELIVERY'}</span>
      </BrutalButton>

      {t.requiresHandoffCode && (
        <BrutalCard style={{ background: '#F6E6C2', padding: '12px' }}>
          <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 4 }}>
            SHELTER / MEAL HANDOFF CODE REQUIRED
          </div>
          <BrutalInput
            label="Enter 6-digit code from caretaker"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={8}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            placeholder="482910"
            style={{ textAlign: 'center', fontSize: 22, fontWeight: 800, letterSpacing: '0.25em' }}
          />
        </BrutalCard>
      )}

      <BrutalButton
        variant="pine"
        fullWidth
        disabled={busy || !photoKey || (t.requiresHandoffCode && code.length < 4)}
        onClick={() => void handleClose('helped')}
        style={{ fontSize: 14.5 }}
      >
        ✓ CONFIRM HELPED &amp; CLOSE RUN
      </BrutalButton>

      {/* Bottom 3-Button Row */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
        <BrutalButton
          variant="secondary"
          disabled={busy}
          onClick={() => void handleClose('declined')}
          style={{ padding: '8px 6px', fontSize: 12.5 }}
        >
          Declined
        </BrutalButton>
        <BrutalButton
          variant="secondary"
          disabled={busy}
          onClick={() => void handleClose('not_found')}
          style={{ padding: '8px 6px', fontSize: 12.5 }}
        >
          Not Found
        </BrutalButton>
        <BrutalButton
          variant="danger"
          disabled={busy}
          onClick={() => void handleWithdraw()}
          style={{ padding: '8px 6px', fontSize: 12.5 }}
        >
          Withdraw
        </BrutalButton>
      </div>
    </div>
  );
}
