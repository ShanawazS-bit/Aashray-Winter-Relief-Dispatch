import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
BASE_DEMO_BLANKETS,
findDemoDonation,
getDemoBlanketsTotal,
getDemoDonations,
getRememberedDonorProfile,
rememberDonorProfile,
saveDemoDonation,
} from '../src/lib/donations';

const DONATIONS_KEY = 'wrd.demoDonations';
const PROFILE_KEY = 'wrd.donorProfile';

const storage = new Map<string, string>();

const mockLocalStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, value);
  },
  removeItem: (key: string) => {
    storage.delete(key);
  },
  clear: () => storage.clear(),
};

function makeDonation(
  overrides: Record<string, unknown> = {}
) {
  return {
    id: 'demo-12345678',
    fullName: 'Test Donor',
    phone: '9876543210',
    item: 'blanket',
    quantity: 2,
    createdAt: Date.now(),
    status: 'Resolved',
    shelterLabel: '[FAKE] Ranchi Night Shelter',
    ...overrides,
  };
}

describe('donations storage', () => {
  beforeEach(() => {
    storage.clear();

    vi.stubGlobal('localStorage', mockLocalStorage);

    vi.stubGlobal('crypto', {
      randomUUID: () => '12345678-abcd-efgh-ijkl',
    });

    vi.spyOn(Date, 'now').mockReturnValue(123456789);
  });

  it('returns the base blanket total when there are no donations', () => {
    expect(getDemoBlanketsTotal()).toBe(BASE_DEMO_BLANKETS);
  });

  it('adds blanket donation quantities to the total', () => {
    storage.set(
      DONATIONS_KEY,
      JSON.stringify([
        makeDonation({ quantity: 3 }),
        makeDonation({ id: 'demo-2', quantity: 5 }),
        makeDonation({ id: 'demo-3', item: 'meal', quantity: 10 }),
      ])
    );

    expect(getDemoBlanketsTotal()).toBe(BASE_DEMO_BLANKETS + 8);
  });

  it('returns an empty list when saved donation JSON is malformed', () => {
    storage.set(DONATIONS_KEY, '{broken-json');

    expect(getDemoDonations()).toEqual([]);
    expect(getDemoBlanketsTotal()).toBe(BASE_DEMO_BLANKETS);
  });

  it('returns an empty list when saved data is not an array', () => {
    storage.set(DONATIONS_KEY, JSON.stringify({ donation: makeDonation() }));

    expect(getDemoDonations()).toEqual([]);
  });

  it('filters malformed donation records', () => {
    storage.set(
      DONATIONS_KEY,
      JSON.stringify([
        makeDonation(),
        makeDonation({ quantity: 'invalid' }),
        null,
        makeDonation({ item: 'unknown' }),
      ])
    );

    expect(getDemoDonations()).toHaveLength(1);
  });

  it('keeps a maximum of 30 donations', () => {
    storage.set(
      DONATIONS_KEY,
      JSON.stringify(
        Array.from({ length: 30 }, (_, index) =>
          makeDonation({ id: `demo-${index}` })
        )
      )
    );

    saveDemoDonation({
      fullName: 'New Donor',
      phone: '9999999999',
      item: 'blanket',
      quantity: 1,
    });

    const donations = getDemoDonations();

    expect(donations).toHaveLength(30);
    expect(donations[0]?.fullName).toBe('New Donor');
  });

  it('labels new demo donations with the Ranchi fake shelter name', () => {
    const donation = saveDemoDonation({
      fullName: 'Test Donor',
      phone: '9876543210',
      item: 'blanket',
      quantity: 2,
    });

    expect(donation.shelterLabel).toBe('[FAKE] Ranchi Night Shelter');
  });

  it('can find a saved donation by ID', () => {
    const donation = saveDemoDonation({
      fullName: 'Test Donor',
      phone: '9876543210',
      item: 'meal',
      quantity: 1,
    });

    expect(findDemoDonation(donation.id)).toEqual(donation);
  });

  it('remembers and retrieves a donor profile', () => {
    rememberDonorProfile({
      fullName: 'Test Donor',
      phone: '9876543210',
    });

    expect(getRememberedDonorProfile()).toEqual({
      fullName: 'Test Donor',
      phone: '9876543210',
    });
  });

  it('handles malformed saved donor profile data', () => {
    storage.set(PROFILE_KEY, '{broken-json');

    expect(getRememberedDonorProfile()).toEqual({
      fullName: '',
      phone: '',
    });
  });
});
