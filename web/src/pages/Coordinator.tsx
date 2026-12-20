import ngeohash from 'ngeohash';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import CoordinatorMap, { type Pin } from '../components/CoordinatorMap';
import { VolunteerLoginModal } from '../components/LoginModal';
import { StockEditor } from '../components/StockEditor';
import {
  AlertTriangleIcon,
  BottomNav,
  BottomSheet,
  BrutalButton,
  BrutalCard,
  BrutalModal,
  BrutalSelect,
  BrutalSkeleton,
  BrutalStepper,
  BrutalToast,
  DemoBanner,
  MapPinIcon,
  MobileShell,
  NavigationIcon,
  TopBar,
  type BottomNavItem,
} from '../components/ui';
import {
  approveCoordinatorVolunteer,
  closeCoordinatorTicket,
  errorText,
  getCoordinatorTicket,
  listCoordinatorQueue,
  listCoordinatorSupply,
  setCoordinatorStock,
  listCoordinatorVolunteers,
  listCoordinatorTickets,
  listVolunteerTickets,
  requeueCoordinatorTicket,
  type CoordinatorCloseReason,
  type CoordinatorTicketDetail,
  type CoordinatorTicketView,
  type SupplyItem,
  type TicketPreview,
  type VehicleType,
  type VolunteerRecord,
} from '../lib/api';
import { currentRoles, logout, setDevIdentity } from '../lib/auth';
import { AUTH_MODE } from '../lib/config';
import { bboxParam, clampBBox, DEMO_NEAR, RANCHI_BBOX, type BBox } from '../lib/near';
import { usePoll } from '../lib/usePoll';

type CoordTab = 'map' | 'shelters' | 'trusted';

const CLOSE_REASONS: CoordinatorCloseReason[] = [
  'HELPED_CONFIRMED_BY_PHONE',
  'DECLINED',
  'NOT_FOUND',
  'DUPLICATE',
  'FALSE_REPORT',
  'HANDED_TO_AUTHORITIES',
  'OTHER',
];

const DEMO_SHELTER_PINS: Pin[] = [
  // Volunteers cannot read live stock (coordinators only), so these are labelled samples with no counts.
  { id: 'demo-sh-1', lat: 23.3977, lng: 85.3291, kind: 'shelter', title: '[FAKE] Morabadi Shelter', subtitle: 'Sample location' },
  { id: 'demo-sh-2', lat: 23.3195, lng: 85.3583, kind: 'shelter', title: '[FAKE] Namkum Basera', subtitle: 'Sample location' },
  { id: 'demo-bl-1', lat: 23.3617, lng: 85.3173, kind: 'blankets', title: '[FAKE] Blanket depot', subtitle: 'Sample location' },
];

/** "40 s ago", "3 min ago": how fresh a team position is. */
function ago(at: number) {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
}


function resolveInitialTab(param: string | null): CoordTab {
  if (param === 'shelters' || param === 'volunteers' || param === 'supply') return 'shelters';
  if (param === 'trusted' || param === 'queue') return 'trusted';
  return 'map';
}

function beep(ctx: AudioContext) {
  for (const [i, f] of [880, 660, 880].entries()) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = f;
    g.gain.value = 0.14;
    o.connect(g).connect(ctx.destination);
    o.start(ctx.currentTime + i * 0.25);
    o.stop(ctx.currentTime + i * 0.25 + 0.2);
  }
}

export default function Coordinator() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<CoordTab>(() => resolveInitialTab(params.get('tab')));

  useEffect(() => {
    const t = params.get('tab');
    if (t) setTab(resolveInitialTab(t));
  }, [params]);

  const [roles, setRoles] = useState<string[] | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'error' | 'success' | 'neutral' } | null>(null);

  const refreshRoles = useCallback(async () => {
    setRoles(await currentRoles());
  }, []);

  useEffect(() => {
    void refreshRoles();
  }, [refreshRoles]);

  const isCoordinator = roles?.includes('coordinator') === true;
  const isVolunteer = roles?.includes('volunteer') === true;

  // Map viewport (clamped so ngeohash4 never exceeds 36 cells -> never 400 VIEWPORT_TOO_LARGE)
  const [bbox, setBbox] = useState<BBox>(RANCHI_BBOX);
  const [recenterSignal, setRecenterSignal] = useState(0);
  const clampedView = bboxParam(clampBBox(bbox));

  const onViewport = useCallback((b: BBox) => {
    setBbox(clampBBox(b));
  }, []);

  // Coordinator live polls
  const coordTickets = usePoll(
    () => (isCoordinator ? listCoordinatorTickets(clampedView) : Promise.resolve<CoordinatorTicketView[]>([])),
    6_000,
    [isCoordinator, clampedView],
  );
  const coordSupply = usePoll(
    () => (isCoordinator ? listCoordinatorSupply(clampedView) : Promise.resolve<SupplyItem[]>([])),
    15_000,
    [isCoordinator, clampedView],
  );
  const coordQueue = usePoll(
    () => (isCoordinator ? listCoordinatorQueue() : Promise.resolve<CoordinatorTicketView[]>([])),
    5_000,
    [isCoordinator],
  );
  // Also on the map: names for the teams on their way.
  const coordVolunteers = usePoll(
    () => (isCoordinator ? listCoordinatorVolunteers() : Promise.resolve<VolunteerRecord[]>([])),
    tab === 'shelters' ? 10_000 : 30_000,
    [isCoordinator, tab],
  );
  const volunteerName = useCallback(
    (id: string) => coordVolunteers.data?.find((v) => v.volunteerId === id)?.displayName ?? `Volunteer ${id.slice(0, 6)}`,
    [coordVolunteers.data],
  );

  // Volunteer fallback poll for Map tab when user is an approved volunteer (non-coordinator)
  const volTickets = usePoll(
    () => (!isCoordinator && isVolunteer && tab === 'map' ? listVolunteerTickets(DEMO_NEAR).catch(() => []) : Promise.resolve<TicketPreview[]>([])),
    12_000,
    [isCoordinator, isVolunteer, tab],
  );

  // P0 sound alert
  const audio = useRef<AudioContext | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const heard = useRef<Set<string> | null>(null);
  const p0Tickets = useMemo(
    () => (coordQueue.data ?? []).filter((t) => t.queue === 'P0' || t.safeguarding),
    [coordQueue.data],
  );

  useEffect(() => {
    if (!isCoordinator || !coordQueue.data) return;
    const ids = new Set(p0Tickets.map((t) => t.ticketId));
    const hasNew = heard.current !== null && [...ids].some((id) => !heard.current!.has(id));
    heard.current = ids;
    if (hasNew && audio.current) beep(audio.current);
  }, [isCoordinator, coordQueue.data, p0Tickets]);

  // Detail / Close / Manual Triage modals
  const [detailId, setDetailId] = useState<string | null>(null);
  const [closeTarget, setCloseTarget] = useState<CoordinatorTicketView | null>(null);
  const [requeueTarget, setRequeueTarget] = useState<CoordinatorTicketView | null>(null);


  const mapPins = useMemo<Pin[]>(() => {
    if (isCoordinator) {
      const tPins: Pin[] = (coordTickets.data ?? []).map((t) => ({
        id: t.ticketId,
        lat: t.lat,
        lng: t.lng,
        kind: t.queue === 'P0' || t.safeguarding ? 'p0' : 'ticket',
        title: t.food ? `Pickup: ${t.food.portions} meals` : `Pickup: ${t.triage?.headcount ?? 1} person`,
        subtitle: `${t.status} • ${t.ageMinutes}m`,
      }));
      // Teams on their way: the last phone fix of each run (coordinators only, deleted at close).
      const teamPins: Pin[] = (coordTickets.data ?? [])
        .filter((t) => t.teamPosition)
        .map((t) => ({
          id: t.ticketId,
          lat: t.teamPosition!.lat,
          lng: t.teamPosition!.lng,
          kind: 'team',
          title: `Team: ${volunteerName(t.teamPosition!.by)}`,
          subtitle: `${t.status.replace('_', ' ')} • ${ago(t.teamPosition!.at)}`,
        }));
      const sPins: Pin[] = (coordSupply.data ?? []).map((s) => ({
        id: `supply:${s.itemId}`,
        lat: s.lat,
        lng: s.lng,
        kind: s.type === 'shelter_bed' ? 'shelter' : s.type === 'meal_point' ? 'meals' : 'blankets',
        title: s.name.replace('', ''),
        subtitle: `${s.available} ${s.type === 'shelter_bed' ? 'Free Beds' : 'avail'}`,
      }));
      return [...tPins, ...teamPins, ...sPins];
    }

    const coarseVolPins: Pin[] = (volTickets.data ?? []).map((t) => {
      const pos = ngeohash.decode(t.area);
      return {
        id: t.ticketId,
        lat: pos.latitude,
        lng: pos.longitude,
        kind: 'ticket',
        title: t.food ? `Pickup: ${t.food.portions} meals` : `Pickup (${t.area})`,
        subtitle: `${t.distanceKm ?? '?'} km • coarse area`,
      };
    });
    return [...coarseVolPins, ...DEMO_SHELTER_PINS];
  }, [isCoordinator, coordTickets.data, coordSupply.data, volTickets.data, volunteerName]);

  // Open reports weighted by how many people: where help is needed right now.
  const [showHeat, setShowHeat] = useState(false);
  const heat = useMemo(
    () => (isCoordinator && showHeat ? (coordTickets.data ?? []).map((t) => ({ lat: t.lat, lng: t.lng, weight: t.food ? 1 : (t.triage?.headcount ?? 1) })) : undefined),
    [isCoordinator, showHeat, coordTickets.data],
  );

  const handlePinSelect = useCallback(
    (id: string) => {
      if (id.startsWith('supply:') || id.startsWith('demo-')) {
        setTab('shelters');
        setParams({ tab: 'shelters' });
        return;
      }
      if (isCoordinator) {
        setDetailId(id);
      } else {
        nav(`/accept/${id}`);
      }
    },
    [isCoordinator, nav, setParams],
  );

  const staffNavItems: BottomNavItem[] = [
    { id: 'alerts', label: 'Alerts', to: '/volunteer', icon: 'alerts' },
    { id: 'active', label: 'Active', to: '/volunteer?tab=active', icon: 'active' },
    {
      id: 'map',
      label: 'Map',
      icon: 'map',
      onClick: () => {
        setTab('map');
        setParams({ tab: 'map' });
      },
    },
    {
      id: 'shelters',
      label: 'Shelters',
      icon: 'shelters',
      onClick: () => {
        setTab('shelters');
        setParams({ tab: 'shelters' });
      },
    },
    {
      id: 'trusted',
      label: 'Trusted',
      icon: 'trusted',
      onClick: () => {
        setTab('trusted');
        setParams({ tab: 'trusted' });
      },
    },
  ];

  const contextPill =
    tab === 'trusted'
      ? 'TRUSTED ONLY • ADMIN'
      : tab === 'shelters'
        ? isCoordinator
          ? 'COORDINATOR • SHELTERS'
          : 'VOLUNTEER • SHELTERS'
        : isCoordinator
          ? 'COORDINATOR • MAP'
          : 'VOLUNTEER • MAP';

  const escalatedReview = useMemo(
    () => (coordQueue.data ?? []).filter((t) => t.status === 'escalated' && !t.safeguarding && t.queue !== 'P0'),
    [coordQueue.data],
  );
  const stuckTickets = useMemo(
    () => (coordQueue.data ?? []).filter((t) => t.status === 'stale' || (t.status === 'escalated' && !t.safeguarding)),
    [coordQueue.data],
  );

  const supplyList = coordSupply.data ?? [];
  const firstShelter = supplyList.find((s) => s.type === 'shelter_bed');

  const pickupCount = isCoordinator ? (coordTickets.data?.length ?? 0) : (volTickets.data?.length ?? 0);
  const shelterCount = isCoordinator ? (coordSupply.data?.filter((s) => s.type === 'shelter_bed').length ?? 0) : 0;

  return (
    <MobileShell hasBottomNav>
      <TopBar
        mode={roles && roles.length > 0 ? 'staff' : 'citizen'}
        roleLabel={isCoordinator ? 'ADMIN' : 'STAFF'}
        onMenuClick={() => setMenuOpen(true)}
        onLoginClick={() => setLoginOpen(true)}
      />
      <DemoBanner
        showRoleSwitcher
        onRoleChange={() => {
          void refreshRoles();
        }}
      />
      <BrutalToast message={toast?.msg ?? null} tone={toast?.tone ?? 'neutral'} onDismiss={() => setToast(null)} />

      {/* App background artwork shines behind cards across all tabs */}
      <main
        style={{
          flex: 1,
          padding: tab === 'map' ? '8px 12px 20px' : '10px 14px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* Top Role Context Pill */}
        <div style={{ textAlign: 'center' }}>
          <span className="nb-pill" style={{ fontSize: 11, fontWeight: 800, padding: '3px 12px', minHeight: 28 }}>
            {contextPill}
          </span>
        </div>

        {/* TAB 1: MAP (Mockup 5 Left) */}
        {tab === 'map' && (
          <>
            <div style={{ position: 'relative' }}>
              <CoordinatorMap
                pins={showHeat ? mapPins.filter((p) => p.kind !== 'ticket') : mapPins}
                heat={heat}
                onSelect={handlePinSelect}
                onViewport={onViewport}
                recenterSignal={recenterSignal}
                height={380}
              />

              {/* Floating Locate / Recenter Buttons */}
              <div
                style={{
                  position: 'absolute',
                  right: 10,
                  bottom: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  zIndex: 5,
                }}
              >
                <button
                  type="button"
                  aria-label="Recenter map"
                  className="nb-stepper-btn"
                  style={{ width: 44, height: 44, background: '#EDDBBB' }}
                  onClick={() => setRecenterSignal((n) => n + 1)}
                >
                  <NavigationIcon size={18} />
                </button>
                <button
                  type="button"
                  aria-label="Refresh viewport"
                  className="nb-stepper-btn"
                  style={{ width: 44, height: 44, background: '#EDDBBB' }}
                  onClick={() => {
                    setRecenterSignal((n) => n + 1);
                    if (isCoordinator) {
                      void coordTickets.refresh();
                      void coordSupply.refresh();
                    }
                  }}
                >
                  <MapPinIcon size={18} />
                </button>
              </div>

              {isCoordinator && (
                <div style={{ position: 'absolute', left: 10, top: 10, zIndex: 5, display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="nb-pill"
                    aria-pressed={showHeat}
                    onClick={() => setShowHeat((v) => !v)}
                    style={{ background: showHeat ? '#81C8DE' : '#EDDBBB', color: showHeat ? '#EDDBBB' : '#0D0D0D', fontWeight: 800 }}
                  >
                    {showHeat ? 'Heatmap on' : 'Heatmap'}
                  </button>
                  {mapPins.some((p) => p.kind === 'team') && (
                    <span className="nb-pill" style={{ background: '#2F5D8A', color: '#EDDBBB', fontWeight: 800 }}>
                      ➤ {mapPins.filter((p) => p.kind === 'team').length} on the way
                    </span>
                  )}
                </div>
              )}
            </div>

            {coordTickets.error && (
              <BrutalCard style={{ background: '#FDE8E4', borderColor: 'var(--bg-terracotta)', padding: '10px 12px' }}>
                <p className="error" style={{ margin: 0, fontSize: 13 }}>{coordTickets.error}</p>
              </BrutalCard>
            )}

            {/* Bottom Summary Card */}
            <BrutalCard style={{ padding: '13px 14px' }}>
              <div style={{ fontSize: 15.5, fontWeight: 800, marginBottom: 6 }}>
                {pickupCount} Nearby Pickups{isCoordinator ? ` • ${shelterCount} Shelters` : ''}
              </div>
              <ul style={{ margin: '0 0 12px', paddingLeft: 18, fontSize: 13, fontWeight: 600, color: '#0D0D0D' }}>
                {isCoordinator && (coordTickets.data?.length ?? 0) > 0 ? (
                  coordTickets.data!.slice(0, 2).map((t) => (
                    <li key={t.ticketId}>
                      {t.food ? `Food Rescue (${t.food.portions} portions)` : `Report (${t.triage?.headcount ?? 1} people)`} • {t.ageMinutes}m ago
                    </li>
                  ))
                ) : (
                  <>
                    <li>{firstShelter ? `${firstShelter.name}: ${firstShelter.available} free` : 'Shelter pins on this map are samples ([FAKE])'}</li>
                    <li>Your runs and their destinations are on the Tasks page</li>
                  </>
                )}
              </ul>
              <BrutalButton
                variant="pine"
                fullWidth
                onClick={() => (isCoordinator ? setTab('trusted') : nav('/volunteer'))}
              >
                {isCoordinator ? 'Open Coordinator Queue' : 'View Route & Tasks'}
              </BrutalButton>
            </BrutalCard>
          </>
        )}

        {/* TAB 2: SHELTERS & VOLUNTEERS (Mockup 5 Center) */}
        {tab === 'shelters' && (
          <>
            {/* Top Card: SHELTER INVENTORY */}
            <BrutalCard style={{ padding: '14px' }}>
              <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 10 }}>
                SHELTER AND SUPPLY STOCK
              </div>

              {isCoordinator ? (
                supplyList.length > 0 ? (
                  <StockEditor
                    items={supplyList}
                    save={async (id, n, open) => {
                      await setCoordinatorStock(id, n, open);
                      await coordSupply.refresh();
                    }}
                    onDone={(msg, tone) => setToast({ msg, tone })}
                  />
                ) : (
                  <p className="nb-muted" style={{ margin: 0 }}>{coordSupply.error ?? 'No shelters, depots or meal points in this map area.'}</p>
                )
              ) : (
                <p className="nb-muted" style={{ margin: 0, fontSize: 13 }}>
                  Coordinators and shelter caretakers update stock here. Sign in to see the [FAKE] seed shelters.
                </p>
              )}
            </BrutalCard>

            {/* Bottom Card: REGISTERED VOLUNTEERS */}
            <BrutalCard style={{ padding: '14px' }}>
              <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 10 }}>
                REGISTERED VOLUNTEERS
              </div>

              {isCoordinator ? (
                <CoordinatorVolunteersList
                  data={coordVolunteers.data}
                  error={coordVolunteers.error}
                  onRefresh={coordVolunteers.refresh}
                  onToast={(msg, tone) => setToast({ msg, tone })}
                />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <p className="nb-muted" style={{ margin: 0, fontSize: 13 }}>
                    Coordinators see and approve volunteers, track teams on their way, and close reports.
                  </p>
                  <BrutalButton variant="pine" fullWidth onClick={() => setLoginOpen(true)}>
                    Sign in as Coordinator
                  </BrutalButton>
                </div>
              )}
            </BrutalCard>
          </>
        )}

        {/* TAB 3: TRUSTED / ADMIN (Mockup 5 Right) */}
        {tab === 'trusted' && (
          <>
            {!isCoordinator ? (
              <BrutalCard>
                <h2 style={{ marginTop: 0 }}>Coordinator Access Required</h2>
                <p className="nb-muted" style={{ marginTop: 0 }}>
                  The Trusted / Admin queue exposes P0 safeguarding alerts, blurred photos, and ticket overrides strictly to coordinators.
                </p>
                {AUTH_MODE === 'dev' ? (
                  <BrutalButton
                    variant="pine"
                    fullWidth
                    onClick={() => {
                      setDevIdentity({ user: 'coord-fake-1', role: 'coordinator' });
                      void refreshRoles();
                    }}
                  >
                    Switch to Coordinator (coord-fake-1)
                  </BrutalButton>
                ) : (
                  <BrutalButton variant="pine" fullWidth onClick={() => setLoginOpen(true)}>
                    Sign In as Coordinator
                  </BrutalButton>
                )}
              </BrutalCard>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    className="nb-pill"
                    onClick={() => {
                      if (!audio.current) audio.current = new AudioContext();
                      else if (soundOn) {
                        void audio.current.close();
                        audio.current = null;
                      }
                      setSoundOn((s) => !s);
                    }}
                  >
                    {soundOn ? '🔊 P0 Alarm On' : '🔇 Turn On P0 Sound'}
                  </button>
                  <button type="button" className="nb-pill" onClick={() => void coordQueue.refresh()}>
                    ↻ Refresh Queue
                  </button>
                </div>

                {coordQueue.error && (
                  <BrutalCard style={{ background: '#FDE8E4', padding: '10px 12px' }}>
                    <p className="error" style={{ margin: 0 }}>{coordQueue.error}</p>
                  </BrutalCard>
                )}

                {!coordQueue.data && !coordQueue.error && <BrutalSkeleton height={140} />}

                {/* Card 1: SAFETY / CHILD ALERT STREAM */}
                <BrutalCard style={{ padding: '13px 14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                    <AlertTriangleIcon size={18} style={{ color: 'var(--accent-pine)' }} />
                    <span className="nb-eyebrow" style={{ color: '#0D0D0D' }}>
                      SAFETY / CHILD ALERT STREAM ({p0Tickets.length})
                    </span>
                  </div>

                  {p0Tickets.length === 0 ? (
                    <p className="nb-muted" style={{ margin: 0 }}>
                      No active P0 safeguarding alerts right now.
                    </p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {p0Tickets.map((t) => (
                        <div key={t.ticketId} style={{ borderTop: '1px solid var(--border-dashed)', paddingTop: 8 }}>
                          <div style={{ fontWeight: 800, fontSize: 14 }}>
                            Alert: {t.escalationReason ?? 'Safeguarding'} ({t.ticketId.slice(0, 8)})
                          </div>
                          <p className="nb-muted" style={{ margin: '4px 0 8px' }}>
                            {t.triage?.headcount ?? 1} person • Helplines: 112 • 1098 • 181 • Never dispatch volunteers
                          </p>
                          <BrutalButton variant="secondary" fullWidth onClick={() => setDetailId(t.ticketId)} style={{ minHeight: 40, fontSize: 13 }}>
                            View Safety Stream
                          </BrutalButton>
                        </div>
                      ))}
                    </div>
                  )}
                </BrutalCard>

                {/* Card 2: PENDING REVIEW / CLOSE */}
                <BrutalCard style={{ padding: '13px 14px' }}>
                  <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 8 }}>
                    PENDING REVIEW / CLOSE ({escalatedReview.length})
                  </div>

                  {escalatedReview.length === 0 ? (
                    <p className="nb-muted" style={{ margin: 0 }}>
                      No escalated tickets awaiting close review.
                    </p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {escalatedReview.slice(0, 5).map((t) => (
                        <div key={t.ticketId} style={{ borderTop: '1px solid var(--border-dashed)', paddingTop: 8 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <strong style={{ fontSize: 14 }}>Ticket #{t.ticketId.slice(0, 8)} • {t.geohash6}</strong>
                            <button type="button" className="link" style={{ fontSize: 12, fontWeight: 700 }} onClick={() => setDetailId(t.ticketId)}>
                              Inspect
                            </button>
                          </div>
                          <p className="nb-muted" style={{ margin: '4px 0 8px' }}>
                            {t.escalationReason ?? t.status} • {t.ageMinutes}m ago • {t.reportCount} report(s)
                          </p>
                          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                            <BrutalButton
                              variant="pine"
                              onClick={async () => {
                                try {
                                  await closeCoordinatorTicket(t.ticketId, 'HELPED_CONFIRMED_BY_PHONE');
                                  await coordQueue.refresh();
                                  setToast({ msg: `Closed #${t.ticketId.slice(0, 8)} as Helped.`, tone: 'success' });
                                } catch (err) {
                                  setToast({ msg: errorText(err), tone: 'error' });
                                }
                              }}
                              style={{ minHeight: 40, fontSize: 13 }}
                            >
                              Confirm
                            </BrutalButton>
                            <BrutalButton
                              variant="primary"
                              onClick={() => setCloseTarget(t)}
                              style={{ minHeight: 40, fontSize: 13 }}
                            >
                              Cancel / Close
                            </BrutalButton>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </BrutalCard>

                {/* Card 3: STUCK TICKETS */}
                <BrutalCard style={{ padding: '13px 14px' }}>
                  <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 8 }}>
                    STUCK TICKETS ({stuckTickets.length})
                  </div>

                  {stuckTickets.length === 0 ? (
                    <p className="nb-muted" style={{ margin: 0 }}>
                      No stuck or stale tickets in queue.
                    </p>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {stuckTickets.slice(0, 5).map((t) => (
                        <div key={t.ticketId} style={{ borderTop: '1px solid var(--border-dashed)', paddingTop: 8 }}>
                          <div style={{ fontWeight: 800, fontSize: 14 }}>
                            Ticket #{t.ticketId.slice(0, 8)} • {t.geohash6} • {t.triage?.headcount ?? '?'} people
                          </div>
                          <p className="nb-muted" style={{ margin: '4px 0 8px' }}>
                            {t.escalationReason ?? t.status} • {t.ageMinutes}m elapsed • {t.confidence} confidence
                          </p>
                          <BrutalButton
                            variant="pine"
                            fullWidth
                            onClick={async () => {
                              if (!t.triage || !t.urgency) {
                                setRequeueTarget(t);
                                return;
                              }
                              try {
                                await requeueCoordinatorTicket(t.ticketId);
                                await coordQueue.refresh();
                                setToast({ msg: `Requeued #${t.ticketId.slice(0, 8)} for dispatch.`, tone: 'success' });
                              } catch (err) {
                                setToast({ msg: errorText(err), tone: 'error' });
                              }
                            }}
                            style={{ minHeight: 40, fontSize: 13 }}
                          >
                            Take Over / Requeue Ticket
                          </BrutalButton>
                        </div>
                      ))}
                    </div>
                  )}
                </BrutalCard>
              </>
            )}
          </>
        )}
      </main>

      <BottomNav mode="staff" activeId={tab} items={staffNavItems} />

      {/* Ticket Detail Modal (GET /coordinator/tickets/:id) */}
      {detailId && (
        <TicketDetailModal
          ticketId={detailId}
          onClose={() => setDetailId(null)}
          onChanged={() => {
            void coordQueue.refresh();
            void coordTickets.refresh();
          }}
          onToast={(msg, tone) => setToast({ msg, tone })}
          onCancelTicket={(t) => {
            setDetailId(null);
            setCloseTarget(t);
          }}
          volunteerName={volunteerName}
        />
      )}

      {/* Close Reason Modal (all 7 CoordinatorCloseReason values) */}
      {closeTarget && (
        <CloseReasonModal
          ticket={closeTarget}
          onClose={() => setCloseTarget(null)}
          onDone={async (msg) => {
            setCloseTarget(null);
            await coordQueue.refresh();
            setToast({ msg, tone: 'success' });
          }}
          onError={(msg) => setToast({ msg, tone: 'error' })}
        />
      )}

      {/* Manual Triage Requeue Modal (when !triage || !urgency) */}
      {requeueTarget && (
        <ManualRequeueModal
          ticket={requeueTarget}
          onClose={() => setRequeueTarget(null)}
          onDone={async (msg) => {
            setRequeueTarget(null);
            await coordQueue.refresh();
            setToast({ msg, tone: 'success' });
          }}
          onError={(msg) => setToast({ msg, tone: 'error' })}
        />
      )}

      <BottomSheet open={menuOpen} onClose={() => setMenuOpen(false)} title="Operations Menu">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Link to="/" className="nb-btn nb-btn--secondary nb-btn--full" onClick={() => setMenuOpen(false)}>
            Citizen Home
          </Link>
          <Link to="/volunteer" className="nb-btn nb-btn--secondary nb-btn--full" onClick={() => setMenuOpen(false)}>
            Volunteer Alerts
          </Link>
          <Link to="/caretaker" className="nb-btn nb-btn--secondary nb-btn--full" onClick={() => setMenuOpen(false)}>
            Caretaker Handoffs
          </Link>
          <Link to="/donor" className="nb-btn nb-btn--secondary nb-btn--full" onClick={() => setMenuOpen(false)}>
            Food Donor Portal
          </Link>
          <BrutalButton
            variant="danger"
            fullWidth
            onClick={async () => {
              await logout();
              setMenuOpen(false);
              void refreshRoles();
            }}
          >
            Sign Out
          </BrutalButton>
        </div>
      </BottomSheet>

      <VolunteerLoginModal
        open={loginOpen}
        onClose={() => {
          setLoginOpen(false);
          void refreshRoles();
        }}
        preferredRole="coordinator"
      />
    </MobileShell>
  );
}

function CoordinatorVolunteersList({
  data,
  error,
  onRefresh,
  onToast,
}: {
  data: VolunteerRecord[] | undefined;
  error: string;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone: 'error' | 'success') => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);

  async function updateVol(v: VolunteerRecord, patch: Partial<Pick<VolunteerRecord, 'approved' | 'verified' | 'kind' | 'vehicleType'>>) {
    setBusyId(v.volunteerId);
    try {
      await approveCoordinatorVolunteer(v.volunteerId, {
        approved: patch.approved ?? v.approved,
        verified: patch.verified ?? v.verified,
        kind: (patch.kind ?? v.kind) === 'partner_vehicle' ? 'partner_vehicle' : 'volunteer', // the server keeps a donor a donor
        vehicleType: patch.vehicleType ?? v.vehicleType ?? 'NONE',
      });
      await onRefresh();
      onToast(`Updated ${v.displayName}`, 'success');
    } catch (err) {
      onToast(errorText(err), 'error');
    } finally {
      setBusyId(null);
    }
  }

  if (error) return <p className="error" style={{ margin: 0 }}>{error}</p>;
  if (!data) return <BrutalSkeleton height={120} />;
  if (data.length === 0) return <p className="nb-muted" style={{ margin: 0 }}>No registered volunteers yet.</p>;

  // Waiting for approval first: a new donor or volunteer sees nothing until a coordinator approves them.
  const pending = data.filter((v) => !v.approved);
  const ordered = [...pending, ...data.filter((v) => v.approved)];
  const donorsWaiting = pending.filter((v) => v.kind === 'donor').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {pending.length > 0 ? (
        <div role="status" className="nb-pill nb-pill--sand" style={{ alignSelf: 'flex-start', fontWeight: 800 }}>
          Waiting for approval: {donorsWaiting} {donorsWaiting === 1 ? 'food donor' : 'food donors'}, {pending.length - donorsWaiting}{' '}
          {pending.length - donorsWaiting === 1 ? 'volunteer' : 'volunteers'}
        </div>
      ) : (
        <p className="nb-muted" style={{ margin: 0, fontSize: 12.5 }}>No one is waiting for approval.</p>
      )}
      {ordered.map((v) => {
        const statusLabel = v.activeTicketId ? 'Busy' : v.approved ? 'Available' : 'Pending';
        const statusCls = v.activeTicketId ? 'nb-pill--terracotta' : v.approved ? 'nb-pill--emerald' : 'nb-pill--sand';

        return (
          <div
            key={v.volunteerId}
            style={{
              border: '2px solid #0D0D0D',
              borderRadius: 10,
              padding: '10px',
              background: '#EDDBBB',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: 14 }}>{v.displayName}</div>
                <div className="nb-muted" style={{ fontSize: 11 }}>
                  {v.kind === 'donor' ? 'Food Donor' : v.kind === 'partner_vehicle' ? 'Partner Vehicle' : 'Volunteer'}
                  {v.activeTicketId ? ` • Run ${v.activeTicketId.slice(0, 8)}` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <span className={`nb-pill ${statusCls}`}>{statusLabel}</span>
                {v.verified && <span className="nb-pill nb-pill--pine">Verified</span>}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <BrutalButton
                variant={v.approved ? 'secondary' : 'success'}
                disabled={busyId === v.volunteerId}
                onClick={() => void updateVol(v, { approved: !v.approved })}
                style={{ minHeight: 38, padding: '6px 10px', fontSize: 12 }}
              >
                {v.approved ? 'Revoke Approval' : 'Approve'}
              </BrutalButton>

              {v.kind !== 'donor' && (
                <>
                  <BrutalButton
                    variant={v.verified ? 'secondary' : 'pine'}
                    disabled={busyId === v.volunteerId}
                    onClick={() => void updateVol(v, { verified: !v.verified })}
                    style={{ minHeight: 38, padding: '6px 10px', fontSize: 12 }}
                  >
                    {v.verified ? 'Unverify' : 'Verify Night'}
                  </BrutalButton>

                  <select
                    aria-label={`Vehicle for ${v.displayName}`}
                    value={v.vehicleType ?? 'NONE'}
                    disabled={busyId === v.volunteerId}
                    onChange={(e) => void updateVol(v, { vehicleType: e.target.value as VehicleType })}
                    style={{ width: 'auto', margin: 0, padding: '6px 8px', minHeight: 38, fontSize: 13 }}
                  >
                    {(['NONE', 'BIKE', 'SCOOTER', 'CAR', 'VAN'] as const).map((vt) => (
                      <option key={vt} value={vt}>
                        {vt}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TicketDetailModal({
  ticketId,
  onClose,
  onChanged: _onChanged,
  onToast: _onToast,
  onCancelTicket,
  volunteerName,
}: {
  ticketId: string;
  onClose: () => void;
  onChanged: () => void;
  onToast: (msg: string, tone: 'error' | 'success') => void;
  onCancelTicket: (t: CoordinatorTicketView) => void;
  volunteerName: (id: string) => string;
}) {
  const { data: t, error } = usePoll<CoordinatorTicketDetail>(() => getCoordinatorTicket(ticketId), 5_000, [ticketId]);

  return (
    <BrutalModal open onClose={onClose} badge={`TICKET ${ticketId.slice(0, 8)}`} title="Ticket Stream & Details">
      <div style={{ maxHeight: '72dvh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
        {!t && !error && <BrutalSkeleton height={180} />}
        {t && (
          <>
            {t.helplines && (
              <div className="warn" style={{ background: '#FDE8E4', borderColor: 'var(--bg-terracotta)' }}>
                <strong style={{ display: 'block', marginBottom: 4 }}>Safeguarding: never dispatch volunteers.</strong>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {t.helplines.map((h) => (
                    <a key={h.number} href={`tel:${h.number}`} style={{ fontWeight: 800, color: '#0D0D0D' }}>
                      {h.number} • {h.name}
                    </a>
                  ))}
                </div>
              </div>
            )}

            {t.blurredImageUrl ? (
              <img
                src={t.blurredImageUrl}
                alt="Blurred report photo"
                style={{ width: '100%', maxHeight: 190, objectFit: 'cover', borderRadius: 10, border: '2px solid #0D0D0D' }}
              />
            ) : (
              <div className="nb-card nb-card--dashed" style={{ textAlign: 'center', padding: 12 }}>
                <span className="nb-muted">No blurred photo available (purged or failed). Raw photos never shown.</span>
              </div>
            )}

            <div style={{ fontSize: 13, lineHeight: 1.45 }}>
              <div><strong>Status:</strong> {t.status} {t.escalationReason ? `(${t.escalationReason})` : ''}</div>
              <div><strong>Coords:</strong> {t.lat.toFixed(5)}, {t.lng.toFixed(5)}</div>
              <div><strong>Headcount:</strong> {t.triage?.headcount ?? '—'} • <strong>Landmarks:</strong> {t.triage?.landmarks.join(', ') || '—'}</div>
              {t.supplyHold && (
                <div>
                  <strong>Supply Hold:</strong> {t.supplyHold.name} ×{t.supplyHold.quantity}
                  {t.supplyHold.needsReconfirm && ' • count is old: phone the shelter to confirm'}
                </div>
              )}
              {t.nightRun && <div><strong>Night run:</strong> needs two verified volunteers or a verified partner vehicle</div>}
              {t.team && t.team.length > 0 && <div><strong>Team:</strong> {t.team.map(volunteerName).join(', ')}</div>}
              {t.teamPosition && (
                <div>
                  <strong>Team position:</strong> {t.teamPosition.lat.toFixed(5)}, {t.teamPosition.lng.toFixed(5)} • {ago(t.teamPosition.at)} (from{' '}
                  {volunteerName(t.teamPosition.by)})
                </div>
              )}
              {t.food && (
                <div>
                  <strong>Food:</strong> {t.food.portions} {t.food.packaging === 'BULK_VESSELS' ? 'portions in bulk vessels' : 'packed meals'}
                  {t.status === 'booked'
                    ? ` • booked, ready at ${new Date(t.food.readyAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                    : ` • pickup by ${new Date(t.food.safeUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
                </div>
              )}
            </div>

            {!['helped', 'declined', 'not_found', 'closed_by_coordinator'].includes(t.status) && (
              <BrutalButton variant="primary" fullWidth onClick={() => onCancelTicket(t)}>
                Cancel / close report…
              </BrutalButton>
            )}

            <div>
              <div className="nb-eyebrow" style={{ color: '#0D0D0D', marginBottom: 6 }}>
                AUDIT TRAIL ({t.events.length})
              </div>
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#524C44' }}>
                {t.events.map((ev, idx) => (
                  <li key={idx}>
                    {new Date(ev.timestamp).toLocaleTimeString()} • {ev.actorRole} • {ev.fromState} → {ev.toState} ({ev.reasonCode})
                  </li>
                ))}
              </ol>
            </div>
          </>
        )}
      </div>
    </BrutalModal>
  );
}

function CloseReasonModal({
  ticket,
  onClose,
  onDone,
  onError,
}: {
  ticket: CoordinatorTicketView;
  onClose: () => void;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [reason, setReason] = useState<CoordinatorCloseReason>('DECLINED');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await closeCoordinatorTicket(ticket.ticketId, reason);
      await onDone(`Closed #${ticket.ticketId.slice(0, 8)} (${reason}).`);
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BrutalModal open onClose={onClose} badge="CLOSE TICKET" title={`Ticket #${ticket.ticketId.slice(0, 8)}`}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <BrutalSelect label="Select official close reason" value={reason} onChange={(e) => setReason(e.target.value as CoordinatorCloseReason)}>
          {CLOSE_REASONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </BrutalSelect>
        <BrutalButton type="submit" variant="primary" fullWidth disabled={busy}>
          {busy ? 'Closing…' : 'Confirm Close'}
        </BrutalButton>
      </form>
    </BrutalModal>
  );
}

function ManualRequeueModal({
  ticket,
  onClose,
  onDone,
  onError,
}: {
  ticket: CoordinatorTicketView;
  onClose: () => void;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [headcount, setHeadcount] = useState(1);
  const [urgency, setUrgency] = useState<1 | 2 | 3>(2);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await requeueCoordinatorTicket(ticket.ticketId, { headcount, urgency });
      await onDone(`Requeued #${ticket.ticketId.slice(0, 8)} for dispatch.`);
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BrutalModal open onClose={onClose} badge="MANUAL TRIAGE" title={`Requeue #${ticket.ticketId.slice(0, 8)}`}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p className="nb-muted" style={{ margin: 0 }}>
          This ticket lacks triage metadata. Enter headcount and urgency to send it back to dispatch.
        </p>
        <BrutalStepper label="Headcount (1–20)" value={headcount} min={1} max={20} onChange={setHeadcount} />
        <BrutalSelect label="Urgency Level" value={urgency} onChange={(e) => setUrgency(Number(e.target.value) as 1 | 2 | 3)}>
          <option value={1}>1 — Low</option>
          <option value={2}>2 — Medium</option>
          <option value={3}>3 — High</option>
        </BrutalSelect>
        <BrutalButton type="submit" variant="pine" fullWidth disabled={busy}>
          {busy ? 'Requeuing…' : 'Confirm & Send to Dispatch'}
        </BrutalButton>
      </form>
    </BrutalModal>
  );
}
