// -----------------------------------------------------------------------------
// Every text the integration writes, in English and French: the device names
// and summaries (in the language of the configuration), the status and the
// test button (both languages, Gladys picks). Times are shown in Swedish
// time; Västtrafik texts (stop names, destinations, traffic situations) stay
// as Västtrafik sends them (mostly Swedish).
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const TEXTS = {
  en: {
    noDeparture: 'No departure',
    nextIn: ({ label, minutes }) => `next: ${label} in ${minutes} min`,
    noSituation: 'No traffic situation',
    noNext: ({ clock }) => `No departure (read ${clock})`,
    noSecond: ({ clock }) => `No following departure (read ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} in ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} now (${clock})`,
    platform: ({ platform }) => `platform ${platform}`,
    late: ({ minutes }) => `${minutes} min late`,
    scheduled: 'timetable time',
    partCancelled: 'partly cancelled',
    moreSituations: ({ count }) => (count === 1 ? '1 more situation' : `${count} more situations`),
    stopDefault: ({ gid }) => `Västtrafik stop ${gid}`,
    stopNamed: ({ name }) => `${name} (departures)`,
    nextFeature: 'Next departure',
    secondFeature: 'Following departure',
    departuresFeature: 'Departures (30 min)',
    summaryFeature: 'Departures',
    situationsFeature: 'Traffic situations in effect',
    situationTextFeature: 'Traffic situation',
  },
  fr: {
    noDeparture: 'Aucun départ',
    nextIn: ({ label, minutes }) => `prochain : ${label} dans ${minutes} min`,
    noSituation: 'Aucune perturbation',
    noNext: ({ clock }) => `Aucun départ (lu à ${clock})`,
    noSecond: ({ clock }) => `Aucun départ suivant (lu à ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} dans ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} maintenant (${clock})`,
    platform: ({ platform }) => `quai ${platform}`,
    late: ({ minutes }) => `${minutes} min de retard`,
    scheduled: 'horaire théorique',
    partCancelled: 'partiellement supprimé',
    moreSituations: ({ count }) =>
      count === 1 ? '1 autre perturbation' : `${count} autres perturbations`,
    stopDefault: ({ gid }) => `Arrêt Västtrafik ${gid}`,
    stopNamed: ({ name }) => `${name} (départs)`,
    nextFeature: 'Prochain départ',
    secondFeature: 'Départ suivant',
    departuresFeature: 'Départs (30 min)',
    summaryFeature: 'Départs',
    situationsFeature: 'Perturbations en cours',
    situationTextFeature: 'Perturbation',
  },
};

export function t(language, key, params = {}) {
  const text = (TEXTS[language] ?? TEXTS.en)[key];
  return typeof text === 'function' ? text(params) : text;
}

function parts(ms) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
}

/** The hour and minute in Swedish time, `"08:05"` (summaries). */
export function formatClock(ms) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  return `${p.hour}:${p.minute}`;
}

const MONTHS = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  fr: [
    'janv.',
    'févr.',
    'mars',
    'avr.',
    'mai',
    'juin',
    'juil.',
    'août',
    'sept.',
    'oct.',
    'nov.',
    'déc.',
  ],
};

/** A time in Swedish time: "Dec 3, 14:05 (Swedish time)" / "3 déc., 14 h 05 (heure de Suède)". */
export function formatTime(ms, language) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  const month = Number(p.month);
  if (language === 'fr') {
    return `${Number(p.day)} ${MONTHS.fr[month - 1]}, ${p.hour} h ${p.minute} (heure de Suède)`;
  }
  return `${MONTHS.en[month - 1]} ${Number(p.day)}, ${p.hour}:${p.minute} (Swedish time)`;
}

const ERRORS = {
  gid_invalid: {
    en: 'is not the 16-digit gid of a stop area (e.g. 9021014001760000 for Brunnsparken)',
    fr: "n'est pas le gid à 16 chiffres d'une zone d'arrêt (ex. 9021014001760000 pour Brunnsparken)",
  },
  platforms_invalid: {
    en: 'holds an invalid platform (letters and digits, comma separated, e.g. A, C2)',
    fr: 'contient un quai invalide (lettres et chiffres, séparés par des virgules, ex. A, C2)',
  },
  platforms_too_many: { en: 'names more than 6 platforms', fr: 'nomme plus de 6 quais' },
  lines_invalid: {
    en: 'holds an invalid line (letters, digits, spaces or dashes, comma separated, e.g. 6, 11, GRÖN)',
    fr: 'contient une ligne invalide (lettres, chiffres, espaces ou tirets, séparés par des virgules, ex. 6, 11, GRÖN)',
  },
  lines_too_many: { en: 'names more than 10 lines', fr: 'nomme plus de 10 lignes' },
  name_invalid: {
    en: 'is invalid (60 characters at most, no control character)',
    fr: 'est invalide (60 caractères au plus, sans caractère de contrôle)',
  },
  refresh: {
    en: 'must be a whole number of seconds between 30 and 600 (60 used)',
    fr: 'doit être un nombre entier de secondes entre 30 et 600 (60 utilisé)',
  },
  credential_invalid: {
    en: 'is not a key or secret of the Västtrafik portal (8 to 128 letters, digits or . _ ~ + / = -): not used',
    fr: "n'est pas une clé ou un secret du portail Västtrafik (8 à 128 lettres, chiffres ou . _ ~ + / = -) : non utilisé",
  },
  credential_missing: {
    en: 'is empty: the key and the secret go together, nothing is sent with one alone',
    fr: "est vide : la clé et le secret vont ensemble, rien n'est envoyé avec un seul des deux",
  },
};

/** "Field stop1_gid is ..." in both languages. */
export function configErrors(errors) {
  const line = (lang) =>
    errors
      .map(
        (e) =>
          `${lang === 'fr' ? 'Le champ' : 'Field'} ${e.field} ${ERRORS[e.code]?.[lang] ?? e.code}`,
      )
      .join('; ');
  return { en: line('en'), fr: line('fr') };
}

const FAILURES = {
  network: { en: 'Västtrafik could not be reached', fr: 'Västtrafik injoignable' },
  timeout: { en: 'Västtrafik did not answer in time', fr: "Västtrafik n'a pas répondu à temps" },
  rate: {
    en: 'Västtrafik asked to slow down (429)',
    fr: 'Västtrafik demande de ralentir (429)',
  },
  server: { en: 'Västtrafik server error', fr: 'erreur du serveur de Västtrafik' },
  http: { en: 'unexpected answer from Västtrafik', fr: 'réponse inattendue de Västtrafik' },
  bad_request: {
    en: 'Västtrafik refused the request',
    fr: 'Västtrafik a refusé la requête',
  },
  format: { en: 'Västtrafik answer not readable', fr: 'réponse de Västtrafik illisible' },
  too_big: { en: 'Västtrafik answer too large', fr: 'réponse de Västtrafik trop grande' },
  unreadable: {
    en: 'Västtrafik sends items that cannot be read (its format may have changed), nothing published',
    fr: 'Västtrafik envoie des éléments illisibles (son format a peut-être changé), rien publié',
  },
  no_date: {
    en: 'the Västtrafik answer carries no usable time (Date header), nothing published',
    fr: "la réponse de Västtrafik n'a pas d'heure utilisable (en-tête Date), rien publié",
  },
  clock: {
    en: 'the time of the Västtrafik answer differs from the clock of this machine (set the clock of the machine, or a cache serves an old answer): nothing published',
    fr: "l'heure de la réponse de Västtrafik diffère de l'horloge de cette machine (réglez l'horloge de la machine, ou un cache sert une vieille réponse) : rien publié",
  },
  stop_missing: {
    en: 'Västtrafik does not know this stop area, or it has no traffic soon: check the gid (asked again in 30 min)',
    fr: "Västtrafik ne connaît pas cette zone d'arrêt, ou elle n'a pas de trafic sous peu : vérifiez le gid (redemandé dans 30 min)",
  },
  denied_departures: {
    en: 'Västtrafik refused the token for Planera Resa (401/403): check that the application subscribes to "Planera Resa v4" on the portal (asked again later, the delay doubling up to 1 h)',
    fr: "Västtrafik refuse le jeton pour Planera Resa (401/403) : vérifiez que l'application est abonnée à « Planera Resa v4 » sur le portail (redemandé plus tard, délai doublé jusqu'à 1 h)",
  },
  denied_situations: {
    en: 'Västtrafik refused the token for the traffic situations (401/403): subscribe the application to "Traffic Situations" (Störning) on the portal; a new subscription is seen with the next token (within 24 h, or after a restart)',
    fr: "Västtrafik refuse le jeton pour les perturbations (401/403) : abonnez l'application à « Traffic Situations » (Störning) sur le portail ; un nouvel abonnement est vu avec le jeton suivant (sous 24 h, ou après un redémarrage)",
  },
  no_credentials: {
    en: 'no key and secret of the Västtrafik portal in the configuration',
    fr: 'aucune clé ni aucun secret du portail Västtrafik dans la configuration',
  },
  refused: {
    en: 'Västtrafik refused the key and secret: nothing is sent with them until they change or the button "Show the last read / retry the key" succeeds',
    fr: "Västtrafik a refusé la clé et le secret : plus rien n'est envoyé avec eux tant qu'ils ne changent pas ou que le bouton « Voir la dernière lecture / réessayer la clé » ne réussit pas",
  },
  token: {
    en: 'no access token from Västtrafik yet',
    fr: "pas encore de jeton d'accès de Västtrafik",
  },
  accepted: {
    en: 'the key and secret were accepted: read at the next round',
    fr: 'la clé et le secret ont été acceptés : lecture au prochain tour',
  },
  paused: { en: 'not read (pause)', fr: 'non lu (pause)' },
};

export function failure(kind, status, lang) {
  const text = FAILURES[kind]?.[lang] ?? FAILURES.http[lang];
  const full =
    status && ['http', 'server', 'bad_request'].includes(kind) ? `${text} (HTTP ${status})` : text;
  return full.charAt(0).toUpperCase() + full.slice(1);
}

/** The bilingual messages of the status and the test button. */
export const M = {
  starting: {
    en: 'Starting: the first read of Västtrafik comes shortly.',
    fr: 'Démarrage : la première lecture de Västtrafik arrive sous peu.',
  },
  configRetry: ({ seconds }) => ({
    en: `The configuration could not be read from Gladys; next try in ${seconds} s.`,
    fr: `La configuration n'a pas pu être lue dans Gladys ; nouvel essai dans ${seconds} s.`,
  }),
  noStop: {
    en: 'No valid stop: fill in the 16-digit gid of a stop area (e.g. 9021014001760000 for Brunnsparken).',
    fr: "Aucun arrêt valide : renseignez le gid à 16 chiffres d'une zone d'arrêt (ex. 9021014001760000 pour Brunnsparken).",
  },
  busy: {
    en: 'A read is in progress: press again in a few seconds.',
    fr: 'Une lecture est en cours : appuyez de nouveau dans quelques secondes.',
  },
};

/** The device name: the name typed, else the Västtrafik name, else its gid. */
export function stopLabel(stop, language, name = null) {
  if (stop.name) return stop.name;
  if (name) return t(language, 'stopNamed', { name });
  return t(language, 'stopDefault', { gid: stop.gid });
}
