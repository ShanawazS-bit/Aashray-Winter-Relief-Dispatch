
export type DemoDonationItem = 'blanket' | 'meal';

export interface DemoDonation {
  id: string;
  fullName: string;
  phone: string;
  item: DemoDonationItem;
  quantity: number;
  createdAt: number;
  status: 'Received' | 'Assigned' | 'Resolved';
  shelterLabel: string;
}

export interface DonorProfile {
  fullName: string;
  phone: string;
}

const DONATIONS_KEY = 'wrd.demoDonations';
const PROFILE_KEY = 'wrd.donorProfile';

export const BASE_DEMO_BLANKETS = 412;

function isDemoDonation(value: unknown): value is DemoDonation {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const donation = value as Record<string, unknown>;

  return (
    typeof donation.id === 'string' &&
    typeof donation.fullName === 'string' &&
    typeof donation.phone === 'string' &&
    (donation.item === 'blanket' || donation.item === 'meal') &&
    typeof donation.quantity === 'number' &&
    Number.isFinite(donation.quantity) &&
    donation.quantity > 0 &&
    typeof donation.createdAt === 'number' &&
    Number.isFinite(donation.createdAt) &&
    (donation.status === 'Received' ||
      donation.status === 'Assigned' ||
      donation.status === 'Resolved') &&
    typeof donation.shelterLabel === 'string'
  );
}

export function getRememberedDonorProfile(): DonorProfile {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(PROFILE_KEY) ?? '{}'
    );

    if (typeof raw !== 'object' || raw === null) {
      return { fullName: '', phone: '' };
    }

    const profile = raw as Record<string, unknown>;

    return {
      fullName:
        typeof profile.fullName === 'string' ? profile.fullName : '',
      phone: typeof profile.phone === 'string' ? profile.phone : '',
    };
  } catch {
    return { fullName: '', phone: '' };
  }
}

export function rememberDonorProfile(profile: DonorProfile): void {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    /* ignore storage errors in private mode */
  }
}

export function getDemoDonations(): DemoDonation[] {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(DONATIONS_KEY) ?? '[]'
    );

    if (!Array.isArray(raw)) {
      return [];
    }

    return raw.filter(isDemoDonation);
  } catch {
    return [];
  }
}

export function findDemoDonation(id: string): DemoDonation | undefined {
  return getDemoDonations().find((donation) => donation.id === id);
}

export function saveDemoDonation(
  input: Omit<DemoDonation, 'id' | 'createdAt' | 'status' | 'shelterLabel'>
): DemoDonation {
  const created: DemoDonation = {
    ...input,
    id: `demo-${crypto.randomUUID().slice(0, 8)}`,
    createdAt: Date.now(),
    status: 'Resolved',
    shelterLabel: '[FAKE] Ranchi Night Shelter',
  };

  const next = [created, ...getDemoDonations()].slice(0, 30);

  try {
    localStorage.setItem(DONATIONS_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage errors in private mode */
  }

  rememberDonorProfile({
    fullName: input.fullName,
    phone: input.phone,
  });

  return created;
}

export function getDemoBlanketsTotal(): number {
  const extra = getDemoDonations()
    .filter((donation) => donation.item === 'blanket')
    .reduce((sum, donation) => sum + donation.quantity, 0);

  return BASE_DEMO_BLANKETS + extra;
}
