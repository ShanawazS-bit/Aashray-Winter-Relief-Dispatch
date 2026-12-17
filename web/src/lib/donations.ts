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

export function getRememberedDonorProfile(): DonorProfile {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '{}') as Partial<DonorProfile>;
    return {
      fullName: typeof raw.fullName === 'string' ? raw.fullName : '',
      phone: typeof raw.phone === 'string' ? raw.phone : '',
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
    return JSON.parse(localStorage.getItem(DONATIONS_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function findDemoDonation(id: string): DemoDonation | undefined {
  return getDemoDonations().find((d) => d.id === id);
}

export function saveDemoDonation(input: Omit<DemoDonation, 'id' | 'createdAt' | 'status' | 'shelterLabel'>): DemoDonation {
  const created: DemoDonation = {
    ...input,
    id: `demo-${crypto.randomUUID().slice(0, 8)}`,
    createdAt: Date.now(),
    status: 'Resolved',
    shelterLabel: 'Salt Lake Shelter',
  };
  const next = [created, ...getDemoDonations()].slice(0, 30);
  try {
    localStorage.setItem(DONATIONS_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage errors in private mode */
  }
  rememberDonorProfile({ fullName: input.fullName, phone: input.phone });
  return created;
}

export function getDemoBlanketsTotal(): number {
  const extra = getDemoDonations()
    .filter((d) => d.item === 'blanket')
    .reduce((sum, d) => sum + d.quantity, 0);
  return BASE_DEMO_BLANKETS + extra;
}
