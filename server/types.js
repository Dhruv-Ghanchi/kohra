// Shared JSDoc shapes for editor/type-checker support. No runtime exports beyond an empty module:
// runtime validation lives in zod schemas (data.js upstreams, gemini.js plan output,
// community.js check-ins) and validate.js (request bodies).

/**
 * @typedef {Object} Hour
 * @property {string} t           Local ISO hour (no offset), e.g. "2026-11-29T14:00".
 * @property {number|null} pm25   µg/m³
 * @property {number|null} pm10   µg/m³
 * @property {number|null} no2    µg/m³
 * @property {number|null} aqi    US AQI
 * @property {number|null} temp   °C
 * @property {number|null} wind   m/s
 * @property {number|null} windDir degrees
 * @property {number|null} blh    boundary layer height, m
 * @property {number|null} rh     relative humidity, %
 */

/**
 * @typedef {Object} Station
 * @property {number} id
 * @property {string} name
 * @property {number} lat
 * @property {number} lon
 * @property {number|null} distanceKm
 * @property {number} pm25
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} Stations
 * @property {boolean} available
 * @property {string} reason      ok | not_configured | no_stations | no_recent_readings | timeout | invalid_response | http_NNN | unreachable
 * @property {'live'|'partial'|'stale_only'|'no_stations'|'not_configured'|'error'} coverage
 * @property {boolean} partial
 * @property {number} totalFound
 * @property {number} staleCount
 * @property {Station[]} items
 */

/**
 * GET /api/conditions response.
 * @typedef {Object} Conditions
 * @property {string} place
 * @property {number} lat
 * @property {number} lon
 * @property {string} timezone
 * @property {number} offsetSec
 * @property {string|null} sunrise
 * @property {string|null} sunset
 * @property {Hour[]} hours
 * @property {Stations} stations
 * @property {string} fetchedAt
 * @property {string} source
 * @property {string} countryCode
 * @property {number} nowIdx      Index of the current hour in `hours`, or -1.
 */

/**
 * Household profile sent with /api/plan and /api/ask (whitelisted by validate.profile).
 * Only coarse yes/no health flags are accepted; free-text health details are never stored or sent.
 * @typedef {Object} Profile
 * @property {boolean} kids
 * @property {boolean} elderly
 * @property {boolean} respiratory
 * @property {string} commute        Key of engine MODES (metro, bus, car, ...).
 * @property {number} commuteKm      0-100
 * @property {'none'|'electric'|'gas'|'coal'|'wood'} heating
 * @property {number} activityHours  1-3
 * @property {number|null} usualHour 0-23
 * @property {number} volume         Room volume m³, 10-200
 * @property {number} cadr           Purifier CADR m³/h, 0-1500
 * @property {string[]} sources      Keys of engine SOURCES, max 5
 */

/**
 * @typedef {Object} ProviderStatus
 * @property {'gemini'|'groq'} provider
 * @property {string} backend
 * @property {string} preferredModel
 * @property {string} activeModel
 * @property {string} model
 * @property {string} lastCall    untested | ok | error <reason>
 * @property {string|null} lastCallAt
 * @property {string} [lastDetail]
 */

/**
 * One configured GenAI provider (see gemini.js createAI).
 * @typedef {Object} AiClient
 * @property {boolean} enabled
 * @property {'gemini'|'groq'} provider
 * @property {string} providerLabel
 * @property {string} requiredKey
 * @property {(facts: object, profile: Profile, opts?: { lang?: 'en'|'hi' }) => Promise<object>} plan
 * @property {(facts: object, profile: Profile, question: string, onProgress?: (msg: string) => void, opts?: { lang?: 'en'|'hi' }) => Promise<string>} ask
 * @property {() => Promise<ProviderStatus>} probe
 * @property {() => ProviderStatus} status
 */

/**
 * @typedef {'clear'|'haze'|'smoke'|'dust'} CheckinCondition
 */

/**
 * Public community check-in (GET /api/community/checkins). City-level only: no coordinates,
 * no names, no health details. Never mixed into sensor data.
 * @typedef {Object} CommunityCheckin
 * @property {string} id
 * @property {string} city
 * @property {CheckinCondition} condition
 * @property {string} createdAt
 * @property {string} expiresAt
 */

/**
 * @typedef {Object} ApiError
 * @property {string} error
 */

export {};
