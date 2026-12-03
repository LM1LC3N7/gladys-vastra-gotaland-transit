// -----------------------------------------------------------------------------
// One Gladys device per watched stop area, read-only. Its id is its slot in
// the configuration and the gid (`stop:1-9021014001760000`): another gid in
// a slot is another device, never an old device (with the values of the old
// stop) under a new stop. The platform and line filters can change without a
// new device: every read publishes every value again.
//
// Features: the next and the following departure (texts: a departure that
// no longer exists is replaced by "no departure", never left as a number),
// the departures within 30 minutes and the traffic situations in effect
// (counters, for the scenes), the summary and the first situation (texts).
// No `poll_frequency`: the app reads Västtrafik at its own pace.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
} from '@gladysassistant/integration-sdk';
import { COUNT_MAX, FEATURES } from './constants.js';
import { stopLabel, t } from './i18n.js';

/** The ids of a stop: slot and gid (`ext:vasttrafik:stop:1-9021014001760000`). */
export const stopIds = (gladys, stop) => gladys.externalIds('stop', `${stop.slot}-${stop.gid}`);

/** Whether an external id belongs to a stop device of the integration. */
export const isStopDevice = (gladys, externalId) =>
  typeof externalId === 'string' && externalId.startsWith(gladys.externalId('stop:'));

export function buildDevice(gladys, stop, language, name = null) {
  const ids = stopIds(gladys, stop);
  const counter = (key, label, history) => ({
    name: label,
    external_id: ids.feature(key),
    category: C.COUNTER_SENSOR,
    type: T.SENSOR.INTEGER,
    min: 0,
    max: COUNT_MAX,
    read_only: true,
    has_feedback: false,
    keep_history: history,
  });
  const text = (key, label) => ({
    name: label,
    external_id: ids.feature(key),
    category: C.TEXT,
    type: T.TEXT.TEXT,
    // The core columns are NOT NULL; a text has no range (0/0 as the core UI).
    min: 0,
    max: 0,
    read_only: true,
    has_feedback: false,
    keep_history: false,
  });
  return {
    name: stopLabel(stop, language, name),
    external_id: ids.device,
    params: [{ name: 'gid', value: stop.gid }],
    features: [
      text(FEATURES.NEXT, t(language, 'nextFeature')),
      text(FEATURES.SECOND, t(language, 'secondFeature')),
      counter(FEATURES.DEPARTURES, t(language, 'departuresFeature'), false),
      text(FEATURES.SUMMARY, t(language, 'summaryFeature')),
      counter(FEATURES.SITUATIONS, t(language, 'situationsFeature'), true),
      text(FEATURES.SITUATION_TEXT, t(language, 'situationTextFeature')),
    ],
  };
}

/** `names`: the Västtrafik name of each stop (by `stop1`), when known. */
export function buildDevices(gladys, config, names = new Map()) {
  return config.stops.map((stop) =>
    buildDevice(gladys, stop, config.language, names.get(`stop${stop.slot}`) ?? null),
  );
}
