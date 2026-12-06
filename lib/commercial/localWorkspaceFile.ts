import fs from 'fs';
import path from 'path';

import type { CommercialState } from '@/lib/commercial/types';

const KIND = 'fine-diet-commercial-workspace';
const VERSION = 1;

const LISTS = [
  'offers',
  'checkouts',
  'amounts',
  'pageViews',
  'landings',
  'assessments',
  'partners',
  'agreements',
  'signoffs',
  'resources',
  'automations',
  'customers',
  'subscriptions',
  'costs',
  'audit',
] as const;

/**
 * Local JSON file for commercial workspace writes.
 * Tests stay in memory unless COMMERCIAL_WORKSPACE_FILE is set.
 * This never talks to Supabase, Stripe, or any hosted database.
 */
export function commercialWorkspaceFilePath(): string | null {
  const explicit = process.env.COMMERCIAL_WORKSPACE_FILE?.trim();
  if (explicit) return path.resolve(explicit);
  if (process.env.NODE_ENV === 'test') return null;
  return path.join(process.cwd(), '.local', 'commercial-workspace.json');
}

export function commercialWorkspaceFileExists(filePath: string): boolean {
  return fs.existsSync(filePath);
}

export function readCommercialWorkspaceFile(filePath: string): CommercialState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    throw new Error('The local workspace file is not valid JSON. It was not overwritten.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('The local workspace file has no object. It was not overwritten.');
  }
  const record = parsed as { kind?: unknown; version?: unknown; state?: unknown };
  if (record.kind !== KIND || record.version !== VERSION) {
    throw new Error('The local workspace file is not version 1 of this workspace. It was not overwritten.');
  }
  assertState(record.state);
  return record.state;
}

export function writeCommercialWorkspaceFile(filePath: string, state: CommercialState): void {
  assertState(state);
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = path.join(directory, `.${path.basename(filePath)}.${process.pid}.tmp`);
  const body = `${JSON.stringify({ kind: KIND, version: VERSION, state })}\n`;
  fs.writeFileSync(temporary, body, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(temporary, filePath);
    fs.chmodSync(filePath, 0o600);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // The original file is unchanged when the replace fails.
    }
    throw error;
  }
}

function assertState(value: unknown): asserts value is CommercialState {
  if (!value || typeof value !== 'object') {
    throw new Error('The local workspace file has no state. It was not overwritten.');
  }
  const state = value as CommercialState;
  if (state.productionWrite !== false || state.liveActivationAuthorized !== false) {
    throw new Error('The local workspace file allows a production write. It was not overwritten.');
  }
  if (state.reportingZone !== 'America/Chicago') {
    throw new Error('The local workspace file has an unexpected reporting zone. It was not overwritten.');
  }
  for (const key of LISTS) {
    if (!Array.isArray(state[key])) {
      throw new Error(`The local workspace file is missing ${key}. It was not overwritten.`);
    }
  }
  for (const offer of state.offers) {
    if (!offer || offer.liveActivationAuthorized !== false || !Array.isArray(offer.prices)) {
      throw new Error('The local workspace file authorizes live activation. It was not overwritten.');
    }
    for (const price of offer.prices) {
      if (!price || price.stripePriceId !== null) {
        throw new Error('The local workspace file contains a Stripe price id. It was not overwritten.');
      }
    }
  }
}
