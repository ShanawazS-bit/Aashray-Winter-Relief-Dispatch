import type { Confidence } from './freshness.js';

/**
 * Triage is deterministic (decided 2026-12-17, from Aashray v3): the reporter answers a few taps
 * and code turns them into a route and an urgency. No model reads the report photo.
 */
export const MAX_HEADCOUNT = 20;
export const MAX_LANDMARK = 120;

/** What the reporter tapped. Missing on WhatsApp reports (a chat has no tap form). */
export interface ReportTaps {
  peopleCount: number;
  elderly: boolean;
  noCover: boolean;
  wetClothes: boolean;
  /** Not responding or injured: a coordinator, not a volunteer run (the reporter already sees 112). */
  unresponsive: boolean;
  landmark?: string;
}

export interface CleanTriage {
  headcount: number;
  observations: {
    appearsUnresponsive: boolean;
    visibleInjury: boolean;
    noWarmCoverings: boolean;
    elderlyPresent: boolean;
    possibleMinor: boolean;
    traffickingIndicators: boolean;
    wetClothes?: boolean;
  };
  landmarks: string[];
  imageUsable: boolean;
}

/** Free text from the public: letters, numbers and light punctuation only, capped. */
export const cleanLandmark = (v: string) =>
  v
    .replace(/[^\p{L}\p{N}\s,.'-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LANDMARK);

/** Trust boundary. undefined: no taps sent (WhatsApp, older clients). null: sent but invalid. */
export function parseTaps(v: unknown): ReportTaps | undefined | null {
  if (v === undefined) return undefined;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const known = ['peopleCount', 'elderly', 'noCover', 'wetClothes', 'unresponsive', 'landmark'];
  if (Object.keys(o).some((k) => !known.includes(k))) return null;
  const n = o.peopleCount;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_HEADCOUNT) return null;
  const flags = ['elderly', 'noCover', 'wetClothes', 'unresponsive'] as const;
  if (flags.some((f) => o[f] !== undefined && typeof o[f] !== 'boolean')) return null;
  if (o.landmark !== undefined && typeof o.landmark !== 'string') return null;
  const landmark = typeof o.landmark === 'string' ? cleanLandmark(o.landmark) : '';
  return {
    peopleCount: n,
    elderly: o.elderly === true,
    noCover: o.noCover === true,
    wetClothes: o.wetClothes === true,
    unresponsive: o.unresponsive === true,
    ...(landmark && { landmark }),
  };
}

/** Taps to the triage record coordinators and volunteers see. No taps: one person, nothing known. */
export function tapsTriage(taps: ReportTaps | undefined): CleanTriage {
  return {
    headcount: taps?.peopleCount ?? 1,
    observations: {
      appearsUnresponsive: taps?.unresponsive ?? false,
      visibleInjury: false,
      noWarmCoverings: taps?.noCover ?? false,
      elderlyPresent: taps?.elderly ?? false,
      possibleMinor: false, // a child is the reporter's separate safeguarding flag, never a tap score
      traffickingIndicators: false,
      wetClothes: taps?.wetClothes ?? false,
    },
    landmarks: taps?.landmark ? [taps.landmark] : [],
    imageUsable: true, // the taps, not the photo, carry the triage
  };
}

export type Route =
  | { kind: 'dispatch'; urgency: 1 | 2 | 3; confidence: Confidence; headcount: number }
  | { kind: 'coordinator'; queue: 'P0' | 'P2'; reason: string };

/**
 * Deterministic routing.
 * - Children or suspected trafficking: coordinator (P0) with helplines, NEVER volunteer dispatch.
 * - Possible medical emergency: coordinator (P0); reporter already sees 112.
 * - Nobody counted: coordinator (P2) for manual triage.
 * - Without taps (WhatsApp) confidence starts at medium: nobody answered the questions.
 */
export function decideRoute(t: CleanTriage, reporterFlaggedChild: boolean, tapped = true): Route {
  if (reporterFlaggedChild || t.observations.possibleMinor || t.observations.traffickingIndicators) {
    return { kind: 'coordinator', queue: 'P0', reason: 'SAFEGUARDING' };
  }
  if (t.observations.appearsUnresponsive || t.observations.visibleInjury) {
    return { kind: 'coordinator', queue: 'P0', reason: 'POSSIBLE_MEDICAL_EMERGENCY' };
  }
  if (!t.imageUsable || t.headcount === 0) {
    return { kind: 'coordinator', queue: 'P2', reason: 'MANUAL_TRIAGE_NEEDED' };
  }
  // Urgency: each risk factor (no cover, wet clothes, an elderly person) raises it one level, max 3.
  const factors = [t.observations.noWarmCoverings, t.observations.wetClothes === true, t.observations.elderlyPresent].filter(Boolean).length;
  const urgency = Math.min(3, 1 + factors) as 1 | 2 | 3;
  return { kind: 'dispatch', urgency, confidence: tapped ? 'high' : 'medium', headcount: t.headcount };
}

/** Priority is a plain number used for ordering; duplicates boost it. */
export function priorityScore(urgency: number, reportCount: number): number {
  return urgency * 10 + Math.min(reportCount - 1, 5) * 3;
}
