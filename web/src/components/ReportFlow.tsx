import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  compressImageToJpeg,
  errorText,
  requestReportUpload,
  saveCitizenReport,
  submitReport,
  uploadPresignedJpeg,
  type ReportTaps,
} from '../lib/api';
import { LangToggle, useI18n } from '../lib/i18n';
import { randomToken48 } from '../lib/image';
import {
  AlertTriangleIcon,
  AshrayBrand,
  BrutalButton,
  BrutalCard,
  BrutalToast,
  CameraIcon,
  CheckCircleIcon,
  CheckIcon,
  CloseIcon,
  GalleryIcon,
  HeartIcon,
  MenuIcon,
  MinusIcon,
  NoCoverIcon,
  PlusIcon,
  WetClothesIcon,
} from './ui';

type Step = 1 | 2 | 3;

interface GeoFix {
  lat: number;
  lng: number;
  label: string;
}

// Ranchi: where the [FAKE] seed shelters and meal points are, so a demo report can be matched.
const DEMO_RANCHI: GeoFix = { lat: 23.3441, lng: 85.3096, label: 'RANCHI' };

export interface ReportFlowProps {
  /** Provided when rendered inside Home's BottomSheet; omitted on `/report`. */
  onClose?: () => void;
}

export function ReportFlow({ onClose }: ReportFlowProps) {
  const nav = useNavigate();
  const { t } = useI18n();

  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [step, setStep] = useState<Step>(1);
  const [photo, setPhoto] = useState<{ file: File; url: string; capturedAt: number } | null>(null);
  const [cameraLive, setCameraLive] = useState(false);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const [geo, setGeo] = useState<GeoFix | null>(null);
  const [geoDenied, setGeoDenied] = useState(false);

  const [peopleCount, setPeopleCount] = useState(2);
  const [elderly, setElderly] = useState(false);
  const [noCover, setNoCover] = useState(false);
  const [wetClothes, setWetClothes] = useState(false);
  const [unresponsive, setUnresponsive] = useState(false);
  const [landmark, setLandmark] = useState('');
  const [childConcern, setChildConcern] = useState(false);

  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [submittedId, setSubmittedId] = useState<string | null>(null);

  function requestGps() {
    setGeoDenied(false);
    if (!('geolocation' in navigator)) {
      setGeoDenied(true);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeo({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          label: `${pos.coords.latitude.toFixed(3)}, ${pos.coords.longitude.toFixed(3)}`,
        });
        setGeoDenied(false);
      },
      () => setGeoDenied(true),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 },
    );
  }

  useEffect(() => {
    requestGps();
  }, []);

  useEffect(() => {
    let cancelled = false;

    function stopStream() {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((tr) => tr.stop());
        streamRef.current = null;
      }
      if (videoRef.current) videoRef.current.srcObject = null;
      setCameraLive(false);
    }

    if (step !== 1 || photo) {
      stopStream();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraBlocked(true);
      return;
    }

    void navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        streamRef.current = stream;
        setCameraBlocked(false);
        setCameraLive(true);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => { });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCameraBlocked(true);
          setCameraLive(false);
        }
      });

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [step, photo]);

  useEffect(() => {
    return () => {
      if (photo?.url) URL.revokeObjectURL(photo.url);
    };
  }, [photo]);

  function onFilePicked(e: React.ChangeEvent<HTMLInputElement>) {
    setToast(null);
    const f = e.target.files?.[0];
    if (!f) return;
    if (photo?.url) URL.revokeObjectURL(photo.url);
    setPhoto({ file: f, url: URL.createObjectURL(f), capturedAt: Date.now() });
    if (!geo) requestGps();
    e.target.value = '';
  }

  function captureLiveFrame() {
    setToast(null);
    const video = videoRef.current;
    if (!cameraLive || !video || video.videoWidth === 0 || video.videoHeight === 0) {
      cameraRef.current?.click();
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      cameraRef.current?.click();
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          cameraRef.current?.click();
          return;
        }
        const file = new File([blob], 'capture.jpg', { type: 'image/jpeg', lastModified: Date.now() });
        if (photo?.url) URL.revokeObjectURL(photo.url);
        setPhoto({ file, url: URL.createObjectURL(blob), capturedAt: Date.now() });
        if (!geo) requestGps();
      },
      'image/jpeg',
      0.92,
    );
  }

  function handleRetake() {
    if (photo?.url) URL.revokeObjectURL(photo.url);
    setPhoto(null);
  }

  async function handleSubmit() {
    if (!photo || !geo || busy) return;
    setBusy(true);
    setToast(null);
    try {
      // 1. Generate lowercase UUID v4 reportId and 48-char URL-safe statusToken
      const reportId = crypto.randomUUID().toLowerCase();
      const statusToken = randomToken48();

      // 2. Compress photo strictly under 1.8 MB JPEG
      const jpegBlob = await compressImageToJpeg(photo.file);

      // 3. Presign upload + upload JPEG with fields first, file last
      const { upload, serverNow } = await requestReportUpload(reportId);
      await uploadPresignedJpeg(upload, jpegBlob);

      // 4. Clamp capturedAt against serverNow and submit report with strict taps keys
      const clampedCapturedAt = Math.max(serverNow - 24 * 3600_000, Math.min(photo.capturedAt, serverNow));
      const trimmedLandmark = landmark.trim();
      const taps: ReportTaps = {
        peopleCount,
        elderly,
        noCover,
        wetClothes,
        unresponsive,
        ...(trimmedLandmark ? { landmark: trimmedLandmark } : {}),
      };

      await submitReport({
        reportId,
        statusToken,
        lat: geo.lat,
        lng: geo.lng,
        capturedAt: clampedCapturedAt,
        childConcern,
        taps,
      });

      // 5. Persist { reportId, statusToken, createdAt } to localStorage and advance to Step 3
      saveCitizenReport({ reportId, statusToken, createdAt: serverNow });
      setSubmittedId(reportId);
      setStep(3);
    } catch (err) {
      setToast(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const stepLabel =
    step === 1
      ? t('STEP 1 OF 3 • CAPTURE SITUATION')
      : step === 2
        ? t('STEP 2 OF 3 • QUICK TAPS')
        : t('STEP 3 OF 3 • CONFIRMATION');

  return (
    <div style={{ background: onClose ? 'var(--surface-parchment)' : 'transparent', minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
      <BrutalToast message={toast} tone="error" onDismiss={() => setToast(null)} />

      {/* TopBar matching mockup: lotus + ashray logo, EN/HI, menu/close */}
      <header className="nb-topbar" style={{ background: 'var(--surface-cream)' }}>
        <AshrayBrand />
        <div className="nb-topbar-actions">
          <LangToggle className="nb-pill" />
          <button
            type="button"
            aria-label={onClose ? 'Close report sheet' : 'Back to home'}
            onClick={() => (onClose ? onClose() : nav('/'))}
            style={{
              background: 'transparent',
              border: 0,
              boxShadow: 'none',
              padding: 4,
              margin: 0,
              minHeight: 36,
              minWidth: 36,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--ink-black)',
              cursor: 'pointer',
            }}
          >
            {onClose ? <CloseIcon size={22} /> : <MenuIcon size={22} />}
          </button>
        </div>
      </header>

      <div style={{ padding: '12px 14px 20px', display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
        {/* Centered Step Pill */}
        <div style={{ textAlign: 'center' }}>
          <span
            className="nb-pill"
            style={{
              boxShadow: 'none',
              fontSize: 11,
              fontWeight: 800,
              letterSpacing: '0.04em',
              padding: '4px 14px',
            }}
          >
            {stepLabel}
          </span>
        </div>

        {/* claude.md: 112 is on screen before anything is submitted, on every step. */}
        <a href="tel:112" className="nb-pill nb-pill--terracotta" style={{ alignSelf: 'center', fontWeight: 800, textDecoration: 'none' }}>
          {t('Emergency? Call 112')}
        </a>

        {/* STEP 1 — CAPTURE */}
        {step === 1 && (
          <>
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={onFilePicked} hidden />
            <input ref={galleryRef} type="file" accept="image/*" onChange={onFilePicked} hidden />

            {/* Dark Viewfinder Frame */}
            <div
              style={{
                position: 'relative',
                width: '100%',
                aspectRatio: '4 / 3',
                background: '#171717',
                border: '2px solid #0D0D0D',
                borderRadius: 12,
                overflow: 'hidden',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {photo ? (
                <>
                  <img
                    src={photo.url}
                    alt={t('Your photo (only a blurred copy is ever shown to anyone)')}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                  <button
                    type="button"
                    onClick={handleRetake}
                    className="nb-pill"
                    style={{
                      position: 'absolute',
                      top: 10,
                      right: 10,
                      background: '#EDDBBB',
                      fontSize: 11,
                      fontWeight: 800,
                      minHeight: 28,
                      padding: '3px 10px',
                      zIndex: 2,
                    }}
                  >
                    ↻ {t('Retake')}
                  </button>
                </>
              ) : (
                <>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      display: cameraLive ? 'block' : 'none',
                    }}
                  />
                  {!cameraLive && (
                    <span style={{ color: '#D6CFC2', fontSize: 12.5, fontWeight: 700, padding: '0 24px', textAlign: 'center' }}>
                      {cameraBlocked
                        ? t('Tap the shutter or gallery icon below to capture')
                        : t('Starting camera…')}
                    </span>
                  )}
                </>
              )}

              {/* 4 Outer Corner Brackets */}
              <span style={{ position: 'absolute', top: 10, left: 10, width: 20, height: 20, borderTop: '3px solid #EDDBBB', borderLeft: '3px solid #EDDBBB', pointerEvents: 'none' }} />
              <span style={{ position: 'absolute', top: 10, right: 10, width: 20, height: 20, borderTop: '3px solid #EDDBBB', borderRight: '3px solid #EDDBBB', pointerEvents: 'none' }} />
              <span style={{ position: 'absolute', bottom: 10, left: 10, width: 20, height: 20, borderBottom: '3px solid #EDDBBB', borderLeft: '3px solid #EDDBBB', pointerEvents: 'none' }} />
              <span style={{ position: 'absolute', bottom: 10, right: 10, width: 20, height: 20, borderBottom: '3px solid #EDDBBB', borderRight: '3px solid #EDDBBB', pointerEvents: 'none' }} />

              {/* Center Crosshair */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  width: 58,
                  height: 58,
                  pointerEvents: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <span style={{ position: 'absolute', top: 0, left: 0, width: 14, height: 14, borderTop: '2.5px solid #EDDBBB', borderLeft: '2.5px solid #EDDBBB' }} />
                <span style={{ position: 'absolute', top: 0, right: 0, width: 14, height: 14, borderTop: '2.5px solid #EDDBBB', borderRight: '2.5px solid #EDDBBB' }} />
                <span style={{ position: 'absolute', bottom: 0, left: 0, width: 14, height: 14, borderBottom: '2.5px solid #EDDBBB', borderLeft: '2.5px solid #EDDBBB' }} />
                <span style={{ position: 'absolute', bottom: 0, right: 0, width: 14, height: 14, borderBottom: '2.5px solid #EDDBBB', borderRight: '2.5px solid #EDDBBB' }} />
                <span style={{ position: 'absolute', width: 20, height: 2.5, background: '#EDDBBB' }} />
                <span style={{ position: 'absolute', width: 2.5, height: 20, background: '#EDDBBB' }} />
              </div>

              {/* Bottom-center GPS Pill */}
              <button
                type="button"
                onClick={requestGps}
                className="nb-pill"
                style={{
                  position: 'absolute',
                  bottom: 10,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  background: '#EDDBBB',
                  fontSize: 11,
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  minHeight: 28,
                  padding: '3px 10px',
                }}
              >
                📍 {geo ? `GPS LOCKED (${geo.label})` : geoDenied ? t('GPS UNAVAILABLE — TAP RETRY') : t('LOCATING GPS…')}
              </button>
            </div>

            {/* Desktop / Denied GPS Fallback */}
            {!geo && geoDenied && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  background: '#F6E6C2',
                  border: '2px solid #0D0D0D',
                  borderRadius: 10,
                  padding: '8px 10px',
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                <span>{t('GPS blocked on this device.')}</span>
                <button
                  type="button"
                  className="nb-pill nb-pill--terracotta"
                  onClick={() => {
                    setGeo(DEMO_RANCHI);
                    setGeoDenied(false);
                  }}
                >
                  {t('Use Demo GPS (Ranchi)')}
                </button>
              </div>
            )}

            {/* Privacy Warning Card */}
            <BrutalCard style={{ padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 10, boxShadow: '3px 3px 0 #0D0D0D' }}>
              <AlertTriangleIcon size={22} style={{ flexShrink: 0 }} />
              <span style={{ fontSize: 13.5, fontWeight: 700, lineHeight: 1.3 }}>
                {t('Photograph the surroundings or blankets, not faces.')}
              </span>
            </BrutalCard>

            {/* Shutter Row */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-around', padding: '6px 12px' }}>
              <button
                type="button"
                aria-label={t('Take photo')}
                onClick={() => cameraRef.current?.click()}
                style={{
                  background: 'transparent',
                  border: 0,
                  boxShadow: 'none',
                  padding: 8,
                  margin: 0,
                  minHeight: 44,
                  minWidth: 44,
                  color: '#0D0D0D',
                  cursor: 'pointer',
                }}
              >
                <CameraIcon size={28} />
              </button>

              <button
                type="button"
                aria-label={photo ? t('Retake') : t('Take photo')}
                onClick={photo ? handleRetake : captureLiveFrame}
                style={{
                  width: 62,
                  height: 62,
                  minHeight: 62,
                  borderRadius: '9999px',
                  background: 'var(--bg-terracotta)',
                  border: '2px solid #0D0D0D',
                  boxShadow: '0 0 0 4px #EDDBBB, 0 0 0 6px #0D0D0D',
                  padding: 0,
                  margin: 0,
                  cursor: 'pointer',
                }}
              />

              <button
                type="button"
                aria-label={t('Choose from gallery')}
                onClick={() => galleryRef.current?.click()}
                style={{
                  background: 'transparent',
                  border: 0,
                  boxShadow: 'none',
                  padding: 8,
                  margin: 0,
                  minHeight: 44,
                  minWidth: 44,
                  color: '#0D0D0D',
                  cursor: 'pointer',
                }}
              >
                <GalleryIcon size={28} />
              </button>
            </div>

            <BrutalButton
              variant="secondary"
              fullWidth
              disabled={!photo || !geo}
              onClick={() => setStep(2)}
              style={{ marginTop: 'auto', fontSize: 15, fontWeight: 800 }}
            >
              {t('NEXT: QUICK TAPS →')}
            </BrutalButton>
          </>
        )}

        {/* STEP 2 — QUICK TAPS */}
        {step === 2 && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="nb-chip" style={{ fontSize: 11 }}>
                {t('QUICK SITUATIONAL TAPS:')}
              </span>
              <button type="button" className="nb-pill" style={{ fontSize: 12, fontWeight: 700 }} onClick={() => setStep(1)}>
                ← {t('Back')}
              </button>
            </div>

            {/* 2x2 Tactile Toggle Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10 }}>
              {/* People Count Stepper Card */}
              <div
                className="nb-card"
                style={{
                  padding: '10px 8px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  minHeight: 92,
                  boxShadow: '3px 3px 0 #0D0D0D',
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 800 }}>{t('People Count:')}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button
                    type="button"
                    aria-label={t('One fewer person')}
                    disabled={peopleCount <= 1}
                    onClick={() => setPeopleCount((n) => Math.max(1, n - 1))}
                    style={{
                      width: 34,
                      height: 34,
                      minHeight: 34,
                      borderRadius: '9999px',
                      border: '2px solid #0D0D0D',
                      background: '#EDDBBB',
                      color: '#0D0D0D',
                      boxShadow: 'none',
                      padding: 0,
                      margin: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <MinusIcon size={16} />
                  </button>
                  <output aria-live="polite" style={{ fontSize: 20, fontWeight: 800, minWidth: '1.5ch', textAlign: 'center' }}>
                    {peopleCount}
                  </output>
                  <button
                    type="button"
                    aria-label={t('One more person')}
                    disabled={peopleCount >= 20}
                    onClick={() => setPeopleCount((n) => Math.min(20, n + 1))}
                    style={{
                      width: 34,
                      height: 34,
                      minHeight: 34,
                      borderRadius: '9999px',
                      border: '2px solid #0D0D0D',
                      background: 'var(--bg-terracotta)',
                      color: '#0D0D0D',
                      boxShadow: 'none',
                      padding: 0,
                      margin: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <PlusIcon size={16} />
                  </button>
                </div>
              </div>

              {/* Children / Elderly -> taps.elderly */}
              <button
                type="button"
                aria-pressed={elderly}
                onClick={() => setElderly((v) => !v)}
                className="nb-card"
                style={{
                  position: 'relative',
                  margin: 0,
                  padding: '10px 8px',
                  minHeight: 92,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  background: elderly ? 'var(--bg-terracotta)' : 'var(--surface-cream)',
                  color: '#0D0D0D',
                  boxShadow: '3px 3px 0 #0D0D0D',
                  cursor: 'pointer',
                }}
              >
                {elderly && (
                  <span style={{ position: 'absolute', top: 6, right: 6 }}>
                    <CheckCircleIcon size={18} />
                  </span>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <CheckIcon size={20} />
                  <HeartIcon size={20} />
                </div>
                <span style={{ fontSize: 13.5, fontWeight: 800, lineHeight: 1.2, textAlign: 'center' }}>
                  {t('Children / Elderly')}
                </span>
              </button>

              {/* No Cover -> taps.noCover */}
              <button
                type="button"
                aria-pressed={noCover}
                onClick={() => setNoCover((v) => !v)}
                className="nb-card"
                style={{
                  position: 'relative',
                  margin: 0,
                  padding: '10px 8px',
                  minHeight: 92,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  background: noCover ? 'var(--bg-terracotta)' : 'var(--surface-cream)',
                  color: '#0D0D0D',
                  boxShadow: '3px 3px 0 #0D0D0D',
                  cursor: 'pointer',
                }}
              >
                {noCover && (
                  <span style={{ position: 'absolute', top: 6, right: 6 }}>
                    <CheckCircleIcon size={18} />
                  </span>
                )}
                <NoCoverIcon size={28} />
                <span style={{ fontSize: 13.5, fontWeight: 800 }}>{t('No Cover')}</span>
              </button>

              {/* Wet Clothes -> taps.wetClothes */}
              <button
                type="button"
                aria-pressed={wetClothes}
                onClick={() => setWetClothes((v) => !v)}
                className="nb-card"
                style={{
                  position: 'relative',
                  margin: 0,
                  padding: '10px 8px',
                  minHeight: 92,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  background: wetClothes ? 'var(--bg-terracotta)' : 'var(--surface-cream)',
                  color: '#0D0D0D',
                  boxShadow: '3px 3px 0 #0D0D0D',
                  cursor: 'pointer',
                }}
              >
                {wetClothes && (
                  <span style={{ position: 'absolute', top: 6, right: 6 }}>
                    <CheckCircleIcon size={18} />
                  </span>
                )}
                <WetClothesIcon size={28} />
                <span style={{ fontSize: 13.5, fontWeight: 800 }}>{t('Wet Clothes')}</span>
              </button>
            </div>

            {/* Compact 5th toggle pill -> taps.unresponsive */}
            <button
              type="button"
              aria-pressed={unresponsive}
              onClick={() => setUnresponsive((v) => !v)}
              className="nb-btn nb-btn--full"
              style={{
                justifyContent: 'space-between',
                background: unresponsive ? 'var(--bg-terracotta)' : 'var(--surface-cream)',
                color: unresponsive ? '#EDDBBB' : '#0D0D0D',
                padding: '8px 14px',
                fontSize: 13.5,
              }}
            >
              <span>{t('Appears Unresponsive')}</span>
              {unresponsive ? <CheckCircleIcon size={18} /> : <span className="nb-chip">P0</span>}
            </button>

            {/* Landmark Textarea */}
            <textarea
              rows={2}
              maxLength={120}
              value={landmark}
              onChange={(e) => setLandmark(e.target.value)}
              placeholder={t('Landmark note... (e.g. near bus shelter, corner shop)')}
              aria-label={t('Landmark (optional)')}
              style={{
                resize: 'none',
                marginTop: 0,
                background: 'var(--surface-cream)',
                borderRadius: 10,
                boxShadow: '2px 2px 0 #0D0D0D',
              }}
            />

            {/* Red-bordered Child Concern / Safeguarding Box */}
            <div
              role="button"
              tabIndex={0}
              aria-pressed={childConcern}
              onClick={() => setChildConcern((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setChildConcern((v) => !v);
                }
              }}
              style={{
                position: 'relative',
                overflow: 'hidden',
                background: childConcern ? '#FDE8E4' : '#EDDBBB',
                border: '2px solid var(--bg-terracotta)',
                borderRadius: 10,
                padding: '10px 30px 10px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: 'pointer',
              }}
            >
              <AlertTriangleIcon size={22} style={{ color: 'var(--bg-terracotta)', flexShrink: 0 }} />
              <div style={{ fontSize: 13, lineHeight: 1.3 }}>
                <div style={{ fontWeight: 800, color: '#0D0D0D' }}>
                  {t('Children / in danger?')} {childConcern ? '✓' : ''}
                </div>
                <div style={{ fontWeight: 600, color: '#0D0D0D' }}>
                  <a href="tel:1098" onClick={(e) => e.stopPropagation()} style={{ color: '#0D0D0D', fontWeight: 700 }}>
                    Childline 1098
                  </a>{' '}
                  •{' '}
                  <a href="tel:112" onClick={(e) => e.stopPropagation()} style={{ color: '#0D0D0D', fontWeight: 700 }}>
                    Police 112
                  </a>
                </div>
              </div>
              {/* Subtle red/cream checkerboard edge accent */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 0,
                  right: 0,
                  bottom: 0,
                  width: 18,
                  backgroundImage:
                    'linear-gradient(45deg, #81C8DE 25%, transparent 25%), linear-gradient(-45deg, #81C8DE 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #81C8DE 75%), linear-gradient(-45deg, transparent 75%, #81C8DE 75%)',
                  backgroundSize: '12px 12px',
                  backgroundPosition: '0 0, 0 6px, 6px -6px, -6px 0',
                  opacity: 0.45,
                }}
              />
            </div>

            <BrutalButton variant="primary" fullWidth disabled={busy} onClick={() => void handleSubmit()} style={{ fontSize: 15 }}>
              {busy ? t('Sending…') : t('SUBMIT REPORT →')}
            </BrutalButton>
          </>
        )}

        {/* STEP 3 — CONFIRMATION */}
        {step === 3 && (
          <>
            <div style={{ position: 'relative', marginTop: 18 }}>
              {/* Bold tilted/stamped RECEIVED terracotta banner with spark lines */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 2,
                  margin: '0 auto -18px',
                  width: 'fit-content',
                  background: 'var(--bg-terracotta)',
                  border: '2px solid #0D0D0D',
                  borderRadius: 10,
                  boxShadow: '3px 3px 0 #0D0D0D',
                  padding: '4px 18px',
                  transform: 'rotate(-1.5deg)',
                }}
              >
                <span
                  style={{
                    fontSize: 28,
                    fontWeight: 800,
                    letterSpacing: '0.02em',
                    color: '#EDDBBB',
                    textShadow: '2px 2px 0 #0D0D0D, -1px -1px 0 #0D0D0D, 1px -1px 0 #0D0D0D, -1px 1px 0 #0D0D0D',
                  }}
                >
                  {t('RECEIVED')}
                </span>
                {/* Spark accent lines */}
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                  style={{ position: 'absolute', top: -14, right: -16 }}
                >
                  <path d="M4 16 14 4M10 18l11-6M14 21l8 1" stroke="#0D0D0D" strokeWidth="2.25" strokeLinecap="round" />
                </svg>
              </div>

              <BrutalCard style={{ paddingTop: 26, textAlign: 'left' }}>
                <p style={{ margin: 0, fontSize: 13.5, fontWeight: 700, lineHeight: 1.4 }}>
                  {t('Report logged. If others nearby have already reported, your update boosts priority.')}
                </p>
              </BrutalCard>
            </div>

            <div>
              <span className="nb-chip" style={{ marginBottom: 8 }}>
                {t('EMERGENCY HELPLINES')}
              </span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[
                  { num: '1098', label: 'Childline' },
                  { num: '112', label: 'Police' },
                  { num: '108', label: 'Medical' },
                ].map((h) => (
                  <a
                    key={h.num}
                    href={`tel:${h.num}`}
                    className="nb-btn nb-btn--secondary nb-btn--full"
                    style={{ justifyContent: 'center', fontSize: 14, fontWeight: 800, minHeight: 42 }}
                  >
                    {h.num} • {t(h.label)}
                  </a>
                ))}
              </div>
            </div>

            <BrutalCard style={{ padding: '10px 12px' }}>
              <p style={{ margin: 0, fontSize: 12.5, fontWeight: 700 }}>
                <strong>{t('Status:')}</strong> {t('Received & Deduplicating • Pending Dispatch')}
              </p>
            </BrutalCard>

            <BrutalButton
              variant="primary"
              fullWidth
              style={{ marginTop: 'auto', fontSize: 15 }}
              onClick={() => {
                onClose?.();
                nav(submittedId ? `/status/${submittedId}` : '/track');
              }}
            >
              {t('TRACK MY REPORT →')}
            </BrutalButton>
          </>
        )}
      </div>
    </div>
  );
}
