import { useEffect, useRef, useState } from 'react';
import { VolunteerLoginModal } from '../components/LoginModal';
import {
  BottomNav,
  BrutalButton,
  BrutalCard,
  BrutalInput,
  BrutalSkeleton,
  BrutalToast,
  CameraIcon,
  DemoBanner,
  MinusIcon,
  MobileShell,
  PlusIcon,
  SectionHeaderBox,
  TopBar,
} from '../components/ui';
import {
  compressImageToJpeg,
  createDonorListing,
  errorText,
  getDonorMe,
  listDonorListings,
  markDonorListingReady,
  registerDonor,
  requestDonorListingUpload,
  uploadPresignedJpeg,
  type DonorListingItem,
  type DonorMeResponse,
  type Packaging,
} from '../lib/api';
import { currentRoles, setDevIdentity } from '../lib/auth';
import { AUTH_MODE } from '../lib/config';
import { useI18n } from '../lib/i18n';
import { usePoll } from '../lib/usePoll';

const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;

function WhatsAppLinkCard({ onDone, onError }: { onDone: () => Promise<void>; onError: (m: string) => void }) {
  const [phone, setPhone] = useState('+91');
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const clean = phone.replace(/[\s-]/g, '');
    if (clean && !INDIAN_MOBILE.test(clean)) {
      onError('Enter an Indian mobile number as +91 followed by 10 digits.');
      return;
    }
    setBusy(true);
    try {
      await registerDonor(clean);
      await onDone();
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BrutalCard>
      <form onSubmit={save}>
        <span className="nb-eyebrow" style={{ color: '#0D0D0D' }}>
          WHATSAPP VOICE LISTING (OPTIONAL)
        </span>
        <BrutalInput
          label="Link Indian mobile (+91...)"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value.replace(/[^+0-9]/g, ''))}
          placeholder="+919876543210"
        />
        <BrutalButton type="submit" variant="secondary" fullWidth disabled={busy}>
          {busy ? 'Saving…' : 'Link WhatsApp number'}
        </BrutalButton>
      </form>
    </BrutalCard>
  );
}

export default function Donor() {
  const { t } = useI18n();
  const [hasDonorRole, setHasDonorRole] = useState<boolean | null>(null);
  const [me, setMe] = useState<DonorMeResponse | null>(null);
  const [loadingMe, setLoadingMe] = useState(true);
  const [toast, setToast] = useState<{ msg: string; tone: 'error' | 'success' } | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [waPhone, setWaPhone] = useState('');
  const [regBusy, setRegBusy] = useState(false);

  async function refreshAccount() {
    setLoadingMe(true);
    try {
      const roles = await currentRoles();
      const isDonor = roles.includes('donor');
      setHasDonorRole(isDonor);
      if (!isDonor) {
        setMe(null);
        return;
      }
      setMe(await getDonorMe());
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setLoadingMe(false);
    }
  }

  useEffect(() => {
    void refreshAccount();
  }, []);

  const approved = hasDonorRole === true && me?.registered === true && me?.approved === true;
  const listings = usePoll(
    () => (approved ? listDonorListings() : Promise.resolve<DonorListingItem[]>([])),
    10_000,
    [approved],
  );

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    const clean = waPhone.replace(/[\s-]/g, '');
    if (clean && !INDIAN_MOBILE.test(clean)) {
      setToast({ msg: 'Enter an Indian mobile number as +91 followed by 10 digits.', tone: 'error' });
      return;
    }
    setRegBusy(true);
    try {
      await registerDonor(clean || undefined);
      setMe(await getDonorMe());
      setToast({ msg: 'Donor registration submitted.', tone: 'success' });
    } catch (err) {
      setToast({ msg: errorText(err), tone: 'error' });
    } finally {
      setRegBusy(false);
    }
  }

  return (
    <MobileShell hasBottomNav>
      <TopBar mode={hasDonorRole ? 'staff' : 'citizen'} roleLabel="DONOR" onLoginClick={() => setLoginOpen(true)} />
      <DemoBanner
        showRoleSwitcher
        onRoleChange={() => {
          void refreshAccount();
        }}
      />
      <BrutalToast message={toast?.msg ?? null} tone={toast?.tone ?? 'neutral'} onDismiss={() => setToast(null)} />

      <main style={{ padding: '12px 16px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SectionHeaderBox>{t('Report Leftover Wedding Food')}</SectionHeaderBox>

        {loadingMe && (
          <>
            <BrutalSkeleton height={110} />
            <BrutalSkeleton height={180} />
          </>
        )}

        {!loadingMe && !hasDonorRole && (
          <BrutalCard>
            <h2 style={{ marginTop: 0 }}>Food Donor Sign In</h2>
            <p className="nb-muted" style={{ marginTop: 0 }}>
              Surplus cooked food listings require a registered &amp; coordinator-approved food donor account.
            </p>
            {AUTH_MODE === 'dev' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <BrutalButton
                  variant="primary"
                  fullWidth
                  onClick={() => {
                    setDevIdentity({ user: 'donor-fake-1', role: 'donor' });
                    void refreshAccount();
                  }}
                >
                  Continue as Demo Food Donor (donor-fake-1)
                </BrutalButton>
                <BrutalButton variant="secondary" fullWidth onClick={() => setLoginOpen(true)}>
                  Choose another dev identity
                </BrutalButton>
              </div>
            ) : (
              <BrutalButton variant="primary" fullWidth onClick={() => setLoginOpen(true)}>
                Sign in / Register as Food Donor
              </BrutalButton>
            )}
          </BrutalCard>
        )}

        {!loadingMe && hasDonorRole && me && !me.registered && (
          <BrutalCard>
            <h2 style={{ marginTop: 0 }}>Register as Food Donor</h2>
            <p className="nb-muted" style={{ marginTop: 0 }}>
              Complete donor registration so a coordinator can approve your kitchen or venue.
            </p>
            <form onSubmit={handleRegister}>
              <BrutalInput
                label="WhatsApp number (optional, +91...)"
                type="tel"
                inputMode="tel"
                value={waPhone}
                onChange={(e) => setWaPhone(e.target.value.replace(/[^+0-9]/g, ''))}
                placeholder="+919876543210"
              />
              <BrutalButton type="submit" variant="primary" fullWidth disabled={regBusy} style={{ marginTop: 8 }}>
                {regBusy ? 'Registering…' : 'Register Food Donor'}
              </BrutalButton>
            </form>
          </BrutalCard>
        )}

        {!loadingMe && hasDonorRole && me?.registered && !me.approved && (
          <>
            <BrutalCard style={{ background: '#F6E6C2' }}>
              <span className="nb-chip" style={{ marginBottom: 8 }}>
                PENDING COORDINATOR APPROVAL
              </span>
              <h2 style={{ margin: '4px 0' }}>Pending coordinator approval</h2>
              <p style={{ margin: 0, fontSize: 13.5, fontWeight: 600 }}>
                Your donor account is registered. A coordinator must approve your account before you can list surplus food.
              </p>
            </BrutalCard>
            {!me.whatsapp && (
              <WhatsAppLinkCard
                onDone={async () => setMe(await getDonorMe())}
                onError={(msg) => setToast({ msg, tone: 'error' })}
              />
            )}
          </>
        )}

        {!loadingMe && approved && (
          <>
            {!me.whatsapp ? (
              <WhatsAppLinkCard
                onDone={async () => {
                  setMe(await getDonorMe());
                  setToast({ msg: 'WhatsApp number linked.', tone: 'success' });
                }}
                onError={(msg) => setToast({ msg, tone: 'error' })}
              />
            ) : (
              <BrutalCard variant="parchment" style={{ padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>WhatsApp voice-note listing active</span>
                <span className="nb-pill nb-pill--emerald">LINKED ✓</span>
              </BrutalCard>
            )}

            <ListingForm
              onSuccess={async (msg) => {
                setToast({ msg, tone: 'success' });
                await listings.refresh();
              }}
              onError={(msg) => setToast({ msg, tone: 'error' })}
            />

            <div style={{ marginTop: 6 }}>
              <span className="nb-chip" style={{ marginBottom: 8 }}>
                YOUR LIVE LISTINGS ({listings.data?.length ?? 0})
              </span>
              {listings.error && (
                <p className="error" style={{ fontSize: 13 }}>
                  {listings.error}
                </p>
              )}
              {listings.data?.length === 0 && (
                <BrutalCard variant="dashed">
                  <p className="nb-muted" style={{ margin: 0, textAlign: 'center' }}>
                    Nothing listed yet.
                  </p>
                </BrutalCard>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {listings.data?.map((l) => (
                  <BrutalCard key={l.listingId} style={{ padding: '12px 14px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 14.5 }}>
                        {l.portions} {l.packaging === 'BULK_VESSELS' ? 'portions (bulk vessels)' : 'packed meals'}
                      </strong>
                      <span
                        className={`nb-pill ${
                          l.state === 'Resolved' ? 'nb-pill--emerald' : l.state === 'Assigned' ? 'nb-pill--sand' : ''
                        }`}
                      >
                        {l.state}
                      </span>
                    </div>
                    <p className="nb-muted" style={{ margin: '6px 0 0' }}>
                      {new Date(l.createdAt).toLocaleTimeString()} · {l.message}
                    </p>
                    {l.booked && l.readyAt && (
                      <ReadyButton
                        listingId={l.listingId}
                        readyAt={l.readyAt}
                        onDone={async () => {
                          setToast({ msg: 'Sent out. Matching a meal point now.', tone: 'success' });
                          await listings.refresh();
                        }}
                        onError={(msg) => setToast({ msg, tone: 'error' })}
                      />
                    )}
                    {l.retryReady && (
                      <RetryReady listingId={l.listingId} onDone={listings.refresh} onError={(msg) => setToast({ msg, tone: 'error' })} />
                    )}
                    {l.deliveredAt && (
                      <p className="ok" style={{ margin: '6px 0 0', fontSize: 13 }}>
                        ✓ Delivered {new Date(l.deliveredAt).toLocaleTimeString()} · confirmed by meal point code
                      </p>
                    )}
                  </BrutalCard>
                ))}
              </div>
            </div>
          </>
        )}
      </main>

      <BottomNav mode="citizen" activeId="home" />
      <VolunteerLoginModal
        open={loginOpen}
        onClose={() => {
          setLoginOpen(false);
          void refreshAccount();
        }}
        preferredRole="donor"
      />
    </MobileShell>
  );
}

function ListingForm({
  onSuccess,
  onError,
}: {
  onSuccess: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [packaging, setPackaging] = useState<Packaging>('INDIVIDUAL_PACKS');
  const [portions, setPortions] = useState(25);
  const [later, setLater] = useState(false);
  const [readyAt, setReadyAt] = useState(() => localInput(120));
  const [pickupName, setPickupName] = useState('');
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [where, setWhere] = useState<{ lat: number; lng: number } | null>(null);
  const [busy, setBusy] = useState(false);

  function locate() {
    if (!('geolocation' in navigator)) {
      onError('Geolocation is unavailable on this browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => setWhere({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => onError('Allow location to set the pickup point.'),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  function onPhotoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (photo?.url) URL.revokeObjectURL(photo.url);
    setPhoto({ file: f, url: URL.createObjectURL(f) });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!later && !photo) return onError('Upload a photo of the packed trays.');
    if (!where) return onError('Set pickup GPS location first.');
    if (!pickupName.trim() || pickupName.length > 80) return onError('Enter a pickup venue name (max 80 characters).');

    setBusy(true);
    try {
      const listingId = crypto.randomUUID().toLowerCase();
      if (!later) await uploadTrayPhoto(listingId, photo!.file);
      const res = await createDonorListing({
        listingId,
        packaging,
        portions,
        pickupName: pickupName.trim(),
        lat: where.lat,
        lng: where.lng,
        ...(later && { readyAt: new Date(readyAt).getTime() }),
      });
      if (photo?.url) URL.revokeObjectURL(photo.url);
      setPhoto(null);
      setPickupName('');
      await onSuccess(
        later
          ? `Booked. When the food is packed, add the tray photo below and tap Food ready.${res.nightPickup ? ' This is a night pickup (10 PM to 6 AM): it needs two volunteers or a partner van, so book early.' : ''}`
          : 'Food listing posted! Matching a meal point now.',
      );
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BrutalCard>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <span className="nb-eyebrow" style={{ color: '#0D0D0D', display: 'block', marginBottom: 6 }}>
            PACKAGING TYPE
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
            <button
              type="button"
              aria-pressed={packaging === 'INDIVIDUAL_PACKS'}
              onClick={() => setPackaging('INDIVIDUAL_PACKS')}
              className="nb-btn"
              style={{
                padding: '8px 10px',
                fontSize: 13,
                background: packaging === 'INDIVIDUAL_PACKS' ? 'var(--bg-terracotta)' : 'var(--surface-parchment)',
                color: packaging === 'INDIVIDUAL_PACKS' ? '#FFFFFF' : '#0D0D0D',
              }}
            >
              Individual Packs
            </button>
            <button
              type="button"
              aria-pressed={packaging === 'BULK_VESSELS'}
              onClick={() => setPackaging('BULK_VESSELS')}
              className="nb-btn"
              style={{
                padding: '8px 10px',
                fontSize: 13,
                background: packaging === 'BULK_VESSELS' ? 'var(--bg-terracotta)' : 'var(--surface-parchment)',
                color: packaging === 'BULK_VESSELS' ? '#FFFFFF' : '#0D0D0D',
              }}
            >
              Bulk Vessels
            </button>
          </div>
          <p className="nb-muted" style={{ margin: '6px 0 0', fontSize: 12 }}>
            {packaging === 'BULK_VESSELS'
              ? 'Requires a volunteer with a CAR or VAN and a shelter kitchen that serves bulk.'
              : 'Any approved volunteer (bike, scooter, or car) can pick up packed meals.'}
          </p>
        </div>

        {/* Portions Stepper + Numeric Input */}
        <div style={{ border: '2px solid #0D0D0D', borderRadius: 10, padding: '10px 12px', background: 'var(--surface-parchment)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontWeight: 800, fontSize: 14 }}>Portions (1–500)</span>
            <div className="nb-stepper-controls">
              <button
                type="button"
                className="nb-stepper-btn"
                aria-label="Fewer portions"
                disabled={portions <= 1}
                onClick={() => setPortions((p) => Math.max(1, p - 5))}
                style={{ width: 38, height: 38, minHeight: 38 }}
              >
                <MinusIcon size={16} />
              </button>
              <input
                type="number"
                min={1}
                max={500}
                value={portions}
                onChange={(e) => setPortions(Math.max(1, Math.min(500, Math.round(Number(e.target.value) || 1))))}
                aria-label="Portions count"
                style={{ width: 72, textAlign: 'center', margin: 0, padding: '6px 4px', fontWeight: 800 }}
              />
              <button
                type="button"
                className="nb-stepper-btn"
                aria-label="More portions"
                disabled={portions >= 500}
                onClick={() => setPortions((p) => Math.min(500, p + 5))}
                style={{ width: 38, height: 38, minHeight: 38 }}
              >
                <PlusIcon size={16} />
              </button>
            </div>
          </div>
        </div>

        {/* Ready now or later (booking) */}
        <div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 800, fontSize: 14 }}>
            <input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} />
            Ready later (book a pickup)
          </label>
          {later && (
            <BrutalInput
              label="Ready at"
              type="datetime-local"
              value={readyAt}
              min={localInput(15)}
              max={localInput(24 * 60)}
              onChange={(e) => setReadyAt(e.target.value)}
              required
            />
          )}
          <p className="nb-muted" style={{ margin: '6px 0 0', fontSize: 12 }}>
            {later
              ? 'Nothing is sent until you add the tray photo and tap Food ready.'
              : 'The volunteer checks the food at pickup.'}
          </p>
        </div>

        {/* Pickup Venue */}
        <BrutalInput
          label="Pickup venue name (max 80 chars)"
          maxLength={80}
          value={pickupName}
          onChange={(e) => setPickupName(e.target.value)}
          placeholder="Marriage Hall Kitchen Gate 2, ask for manager"
          required
        />

        {/* Tray Photo Upload */}
        <div>
          <span className="nb-eyebrow" style={{ color: '#0D0D0D', display: 'block', marginBottom: 6 }}>
            TRAY PHOTO{later ? ' (ADD WHEN READY)' : ''}
          </span>
          <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={onPhotoChange} hidden />
          {photo && !later && (
            <img
              src={photo.url}
              alt="Packed food trays preview"
              style={{
                width: '100%',
                maxHeight: 190,
                objectFit: 'cover',
                borderRadius: 10,
                border: '2px solid #0D0D0D',
                marginBottom: 8,
              }}
            />
          )}
          {!later && (
            <BrutalButton variant="secondary" fullWidth onClick={() => fileRef.current?.click()}>
              <CameraIcon size={18} />
              <span>{photo ? 'Retake tray photo' : 'Take / upload tray photo'}</span>
            </BrutalButton>
          )}
        </div>

        {/* GPS Location */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <BrutalButton variant={where ? 'success' : 'pine'} fullWidth onClick={locate}>
              {where ? `📍 Pickup GPS Set (${where.lat.toFixed(3)}, ${where.lng.toFixed(3)})` : '📍 Use Current GPS for Pickup'}
            </BrutalButton>
            {AUTH_MODE === 'dev' && !where && (
              <BrutalButton variant="secondary" fullWidth onClick={() => setWhere({ lat: 23.3821, lng: 85.2915 })}>
                Use Demo Pickup (Ratu Road)
              </BrutalButton>
            )}
          </div>
        </div>

        <BrutalButton type="submit" variant="primary" fullWidth disabled={busy || (!later && !photo) || !where} style={{ fontSize: 15 }}>
          {busy ? 'Uploading & Listing…' : later ? 'BOOK PICKUP →' : 'SUBMIT FOOD RESCUE →'}
        </BrutalButton>
      </form>
    </BrutalCard>
  );
}

/** datetime-local value for now + minutes, in the device's time zone. */
function localInput(minutes: number) {
  const d = new Date(Date.now() + minutes * 60_000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

async function uploadTrayPhoto(listingId: string, file: File) {
  const jpegBlob = await compressImageToJpeg(file);
  const { upload } = await requestDonorListingUpload(listingId);
  await uploadPresignedJpeg(upload, jpegBlob);
}

/** A booked listing: once the food is packed, the tray photo sends it out. */
function ReadyButton({
  listingId,
  readyAt,
  onDone,
  onError,
}: {
  listingId: string;
  readyAt: number;
  onDone: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setBusy(true);
    try {
      await uploadTrayPhoto(listingId, f);
      await markDonorListingReady(listingId);
      await onDone();
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ marginTop: 8 }}>
      <p className="nb-muted" style={{ margin: '0 0 6px' }}>
        Ready at {new Date(readyAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </p>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={onPhoto} hidden aria-label="Photo of the packed trays" />
      <BrutalButton variant="primary" fullWidth disabled={busy} onClick={() => fileRef.current?.click()}>
        <CameraIcon size={18} />
        <span>{busy ? 'Sending…' : 'Food ready: add tray photo'}</span>
      </BrutalButton>
    </div>
  );
}

/** A listing that has not started its run yet (normally for seconds): sending again is safe. */
function RetryReady({ listingId, onDone, onError }: { listingId: string; onDone: () => Promise<unknown>; onError: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  async function retry() {
    setBusy(true);
    try {
      await markDonorListingReady(listingId);
      await onDone();
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <BrutalButton variant="secondary" fullWidth disabled={busy} onClick={retry} style={{ marginTop: 8 }}>
      {busy ? 'Sending…' : 'Not moving? Send again'}
    </BrutalButton>
  );
}
