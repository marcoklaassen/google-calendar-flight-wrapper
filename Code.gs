/**
 * Google Apps Script: Flight Wrapper Events
 * Detects flight events in your calendar and automatically creates
 * before/after events (travel to airport, security, boarding, etc.)
 */

var CONFIG = {
  // Calendar ID – use 'primary' for default calendar, or the calendar's ID
  CALENDAR_ID: 'primary',
  // Property key for storing processed flight event IDs (avoids duplicates)
  STORAGE_KEY: 'flightWrapperProcessedIds',
  // Max number of event IDs to keep (old ones are pruned)
  MAX_STORED_IDS: 500,
  // Look back days when scanning for flights (for time-based trigger)
  LOOKBACK_DAYS: 7,
  // Look ahead days when scanning for flights
  LOOKAHEAD_DAYS: 60,
  // If true: only log what would be created, do not create events or mark as processed
  DRY_RUN: true
};

// IATA 2-letter airline codes (whitelist) – only these + number count as flight number
var IATA_AIRLINE_CODES = [
  'AA', 'AC', 'AF', 'AM', 'AS', 'AY', 'AZ', 'B6', 'BA', 'BR', 'BY', 'CA', 'CI', 'CM', 'CX', 'DL', 'DY', 'EI', 'EK', 'EY',
  'FB', 'FR', 'F9', 'G4', 'HA', 'IB', 'JL', 'JU', 'KL', 'LA', 'LH', 'LX', 'LY', 'MS', 'MX', 'NH', 'NK', 'NZ', 'OS', 'OU',
  'PK', 'QR', 'RJ', 'SK', 'SN', 'SQ', 'SU', 'TK', 'TP', 'UA', 'U2', 'UK', 'UX', 'VA', 'VY', 'W6', 'WN', 'WS', 'XY', 'Y4', 'Z5'
];

// Full airline names (e.g. "Lufthansa 7", "British Airways 123") – checked in title and description
var AIRLINE_NAMES = [
  'lufthansa', 'british airways', 'emirates', 'easyjet', 'ryanair', 'american airlines', 'united airlines', 'delta',
  'air france', 'klm', 'swiss', 'swiss international', 'austrian airlines', 'eurowings', 'tui fly', 'condor',
  'turkish airlines', 'qatar airways', 'etihad', 'singapore airlines', 'cathay pacific', 'qantas', 'air canada',
  'iberia', 'vueling', 'norwegian', 'sas', 'finnair', 'tap portugal', 'ita airways', 'alitalia', 'southwest',
  'jetblue', 'alaska airlines', 'virgin atlantic', 'brussels airlines', 'lot polish', 'aeroflot', 'el al',
  'edelweiss', 'sunexpress', 'corendon', 'transavia', 'wizz air', 'volotea', 'air dolomiti', 'lauda',
  'germanwings', 'lufthansa cityline', 'air berlin', 'thomas cook'
];

// Titles of events we create – never treat these as flights (they contain ✈️ etc.)
var WRAPPER_EVENT_TITLES = [
  '🚗 from 🏡 to ✈️',
  '🛃 security',
  '✈️ Boarding',
  '🚶 from gate to ground transportation',
  '🚗 / 🚂 to 🏨'
];

// Keywords that indicate flight confirmation / booking text (description). Need several signals to avoid false positives.
var FLIGHT_DESC_KEYWORDS = [
  'abflug', 'ankunft', 'departure', 'arrival', 'planmäßig', 'planned', 'terminal', 'gate',
  'bestätigung', 'confirmation', 'reiseplan', 'booking', 'buchung', 'ticketnummer', 'ticket number',
  'reisender', 'passenger', 'fluglinie', 'economy', 'business', 'first class', 'boarding',
  'flug', 'flight', 'reiseplannummer', 'booking reference', 'pnr'
];

/**
 * Returns true if the title (or title+description for airline/IATA) already suggests a flight.
 * Used so we only trust description heuristics when the title is flight-related.
 */
function titleSuggestsFlight(title, desc) {
  for (var i = 0; i < IATA_AIRLINE_CODES.length; i++) {
    var re = new RegExp('\\b' + IATA_AIRLINE_CODES[i] + '\\s*\\d{1,4}\\b', 'i');
    if (re.test(title) || re.test(desc)) return true;
  }
  if (titleHasAirlineName(title)) return true;
  if (/\b(flight|flug|vol|vuelo)\b/i.test(title) || /✈️|✈/.test(title)) return true;
  if (/\b[A-Z]{3}\s*[-–—to]\s*[A-Z]{3}\b/.test(title)) return true;
  return false;
}

/**
 * True if title contains a real airline name (not description).
 * Avoids false positives from pasted text in descriptions and from acronyms like "SAs" (KAMs /SAs).
 */
function titleHasAirlineName(title) {
  var titleLower = title.toLowerCase();
  for (var j = 0; j < AIRLINE_NAMES.length; j++) {
    var name = AIRLINE_NAMES[j];
    var pos = titleLower.indexOf(name);
    if (pos === -1) continue;
    // Require whole word: not part of a longer word
    var before = pos > 0 ? title.charAt(pos - 1) : ' ';
    var after = pos + name.length < title.length ? title.charAt(pos + name.length) : ' ';
    if (/\w/.test(before) || /\w/.test(after)) continue; // part of another word
    if (before === '/') continue; // e.g. "KAMs /SAs" – acronym, not SAS airline
    var substr = title.substring(pos, pos + name.length);
    if (substr.length <= 4 && substr === substr.toUpperCase()) continue; // all-caps acronym
    return true;
  }
  return false;
}

/**
 * Returns true if the event looks like a flight. General detection using:
 * - IATA code + flight number (e.g. LH 456) in title or description
 * - Full airline name (e.g. Lufthansa) in title or description
 * - Flight keyword or ✈ in title
 * - Airport pair in title (FRA - JFK)
 * - Description looks like flight confirmation ONLY when title already suggests a flight (avoids false positives from meeting descriptions with "confirmation", "arrival", (CET), etc.)
 */
function isFlightEvent(event) {
  var title = (event.getTitle() || '').trim();
  var desc = (event.getDescription() || '').trim();

  // 0) Never treat our own wrapper events as flights (they contain ✈️ / "boarding" etc.)
  for (var w = 0; w < WRAPPER_EVENT_TITLES.length; w++) {
    if (title === WRAPPER_EVENT_TITLES[w]) return false;
  }

  // 1) Flight number: known IATA code + space + 1–4 digits
  for (var i = 0; i < IATA_AIRLINE_CODES.length; i++) {
    var code = IATA_AIRLINE_CODES[i];
    var re = new RegExp('\\b' + code + '\\s*\\d{1,4}\\b', 'i');
    if (re.test(title) || re.test(desc)) return true;
  }

  // 2) Full airline name in TITLE only (avoids false positives from description text and acronyms like "SAs")
  if (titleHasAirlineName(title)) return true;

  // 3) Flight keyword or plane emoji in title
  if (/\b(flight|flug|vol|vuelo)\b/i.test(title) || /✈️|✈/.test(title)) return true;

  // 4) Airport pair in title (e.g. "FRA - JFK", "LHR to CDG")
  if (/\b[A-Z]{3}\s*[-–—to]\s*[A-Z]{3}\b/.test(title)) return true;

  // 5) Description looks like flight confirmation ONLY when title already suggests a flight
  //    (avoids false positives: meeting descriptions often have (CET), "confirmation", "arrival", etc.)
  if (titleSuggestsFlight(title, desc) && looksLikeFlightConfirmation(desc)) return true;

  return false;
}

/**
 * True if description has typical flight-confirmation content: airport code pattern (XXX) and
 * at least two keywords (Abflug, Ankunft, Terminal, Bestätigung, Economy, etc.).
 */
function looksLikeFlightConfirmation(desc) {
  if (!desc || desc.length < 50) return false;
  var d = desc.toLowerCase();
  // Airport code in parentheses, e.g. (HAM), (FRA), (LHR) – common in confirmations
  if (!/\([A-Z]{3}\)/.test(desc)) return false;
  var keywordCount = 0;
  for (var i = 0; i < FLIGHT_DESC_KEYWORDS.length; i++) {
    if (d.indexOf(FLIGHT_DESC_KEYWORDS[i]) !== -1) keywordCount++;
    if (keywordCount >= 2) return true;
  }
  return false;
}

/**
 * Returns true if we already created wrapper events for this flight event.
 */
function isAlreadyProcessed(eventId) {
  var props = PropertiesService.getScriptProperties();
  var stored = props.getProperty(CONFIG.STORAGE_KEY);
  if (!stored) return false;
  var ids = JSON.parse(stored);
  return ids.indexOf(eventId) !== -1;
}

/**
 * Marks the flight event as processed so we don't create duplicate wrappers.
 */
function markAsProcessed(eventId) {
  var props = PropertiesService.getScriptProperties();
  var stored = props.getProperty(CONFIG.STORAGE_KEY);
  var ids = stored ? JSON.parse(stored) : [];
  if (ids.indexOf(eventId) === -1) {
    ids.push(eventId);
    if (ids.length > CONFIG.MAX_STORED_IDS) {
      ids = ids.slice(-CONFIG.MAX_STORED_IDS);
    }
    props.setProperty(CONFIG.STORAGE_KEY, JSON.stringify(ids));
  }
}

/**
 * Creates all before/after wrapper events for a single flight event.
 * If CONFIG.DRY_RUN is true, only logs what would be created and does not create events or mark as processed.
 * Pre-flight: each event ends exactly when the next one starts (no gaps).
 * Boarding: 30 min, ends at flight start. Security: 60 min, ends at boarding start. From home: 60 min, ends at security start.
 * After flight: gate→transport 30 min, then to hotel 60 min.
 */
function createWrapperEventsForFlight(flightEvent) {
  var flightStart = flightEvent.getStartTime();
  var flightEnd = flightEvent.getEndTime();
  var flightId = flightEvent.getId();

  var min = 60 * 1000;

  // --- Pre-flight: chain backwards from flight start; each event ends when the next starts ---
  // Boarding: 30 min, ends directly before flight
  var boardingEnd = flightStart;
  var boardingStart = new Date(boardingEnd.getTime() - 30 * min);
  // Security: 60 min, ends when boarding starts
  var securityEnd = boardingStart;
  var securityStart = new Date(securityEnd.getTime() - 60 * min);
  // From home: 60 min, ends when security starts
  var fromHomeEnd = securityStart;
  var fromHomeStart = new Date(fromHomeEnd.getTime() - 60 * min);

  // --- After flight: gate→transport then to hotel, back-to-back ---
  var gateToTransportStart = flightEnd;
  var gateToTransportEnd = new Date(gateToTransportStart.getTime() + 30 * min);
  var toHotelStart = gateToTransportEnd;
  var toHotelEnd = new Date(toHotelStart.getTime() + 60 * min);

  var toLog = [
    'Flight: "' + flightEvent.getTitle() + '" ' + flightStart.toISOString() + ' – ' + flightEnd.toISOString(),
    '  Would create:',
    '    🚗 from 🏡 to ✈️   ' + fromHomeStart.toISOString() + ' – ' + fromHomeEnd.toISOString(),
    '    🛃 security        ' + securityStart.toISOString() + ' – ' + securityEnd.toISOString(),
    '    ✈️ Boarding        ' + boardingStart.toISOString() + ' – ' + boardingEnd.toISOString(),
    '    🚶 from gate to ground transportation  ' + gateToTransportStart.toISOString() + ' – ' + gateToTransportEnd.toISOString(),
    '    🚗 / 🚂 to 🏨     ' + toHotelStart.toISOString() + ' – ' + toHotelEnd.toISOString()
  ].join('\n');

  if (CONFIG.DRY_RUN) {
    Logger.log(toLog);
    return;
  }

  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  if (!cal) {
    throw new Error('Calendar not found: ' + CONFIG.CALENDAR_ID);
  }

  var options = { sendInvites: false };
  cal.createEvent('🚗 from 🏡 to ✈️', fromHomeStart, fromHomeEnd, options);
  cal.createEvent('🛃 security', securityStart, securityEnd, options);
  cal.createEvent('✈️ Boarding', boardingStart, boardingEnd, options);
  cal.createEvent('🚶 from gate to ground transportation', gateToTransportStart, gateToTransportEnd, options);
  cal.createEvent('🚗 / 🚂 to 🏨', toHotelStart, toHotelEnd, options);

  markAsProcessed(flightId);
}

/**
 * Scans the calendar for flight events and creates wrapper events for any not yet processed.
 * When CONFIG.DRY_RUN is true, only logs which events would get wrappers (no creation, no marking).
 */
function processNewFlights() {
  if (CONFIG.DRY_RUN) {
    Logger.log('=== DRY RUN: no events will be created ===');
  }

  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  if (!cal) {
    Logger.log('Calendar not found: ' + CONFIG.CALENDAR_ID);
    return;
  }

  var now = new Date();
  var start = new Date(now.getTime() - CONFIG.LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  var end = new Date(now.getTime() + CONFIG.LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000);
  var events = cal.getEvents(start, end);

  var processed = 0;
  var skipped = 0;
  for (var i = 0; i < events.length; i++) {
    var event = events[i];
    if (event.isAllDayEvent()) continue;
    if (!isFlightEvent(event)) continue;
    if (!CONFIG.DRY_RUN && isAlreadyProcessed(event.getId())) {
      skipped++;
      Logger.log('Skipping (already processed): ' + event.getTitle());
      continue;
    }
    try {
      createWrapperEventsForFlight(event);
      processed++;
      if (!CONFIG.DRY_RUN) {
        Logger.log('Created wrapper events for: ' + event.getTitle());
      }
    } catch (e) {
      Logger.log('Error processing "' + event.getTitle() + '": ' + e.message);
    }
  }
  if (processed > 0) {
    Logger.log(CONFIG.DRY_RUN ? 'DRY RUN: would process ' + processed + ' flight(s).' : 'Processed ' + processed + ' new flight(s).');
  }
  if (!CONFIG.DRY_RUN && skipped > 0) {
    Logger.log('Skipped ' + skipped + ' flight(s) that already have wrapper events. Run clearProcessedFlights() to allow re-creation.');
  }
}

/**
 * Run this once to install a time-based trigger (e.g. every 15 minutes).
 * Requires authorization when you run it the first time.
 */
function installTrigger() {
  // Remove existing triggers from this script to avoid duplicates
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'processNewFlights') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('processNewFlights')
    .timeBased()
    .everyMinutes(15)
    .create();
  Logger.log('Trigger installed: processNewFlights runs every 15 minutes.');
}

/**
 * Remove the time-based trigger (optional).
 */
function uninstallTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'processNewFlights') {
      ScriptApp.deleteTrigger(triggers[i]);
      Logger.log('Trigger removed.');
    }
  }
}

/**
 * Clears the list of flight event IDs that were already processed.
 * Run this if you want the script to create wrapper events again for flights that
 * were previously processed (e.g. after you deleted wrapper events, or to fix
 * "no events created" because everything was already marked processed).
 */
function clearProcessedFlights() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty(CONFIG.STORAGE_KEY)) {
    props.deleteProperty(CONFIG.STORAGE_KEY);
    Logger.log('Cleared processed flight list. Next run of processNewFlights() will create wrappers for all detected flights.');
  } else {
    Logger.log('No processed flight list stored.');
  }
}
