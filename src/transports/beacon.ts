import type { Transport } from '../core/types.js';
import type { JsonTransportOptions } from './json.js';

import { assertUrl } from './json.js';

export interface BeaconOptions extends JsonTransportOptions {
  sendBeacon?: SendBeaconLike;
}

export type SendBeaconLike = (url: string, body: string) => boolean;

/** Resolves when the browser accepts the payload for delivery. */
export function beaconTransport(url: string, options: BeaconOptions = {}): Transport {
  assertUrl(url);
  const { sendBeacon, serialize = JSON.stringify } = options;

  return (records) => {
    const send = sendBeacon ?? getSendBeacon();
    if (!send(url, serialize(records))) {
      throw new Error('navigator.sendBeacon() did not accept the payload.');
    }
  };
}

function getSendBeacon(): SendBeaconLike {
  const navigator = (globalThis as { navigator?: { sendBeacon?: SendBeaconLike } }).navigator;
  if (typeof navigator?.sendBeacon !== 'function') {
    throw new Error('navigator.sendBeacon is unavailable.');
  }
  return navigator.sendBeacon.bind(navigator);
}
