# Google Calendar Flight Wrapper

A Google Apps Script that detects **flight events** in your calendar and automatically creates extra events **before** and **after** each flight.

## Events created

**Before the flight** (ending when the flight starts):

| Duration | Title |
|----------|--------|
| 60 min | 🚗 from 🏡 to ✈️ |
| 60 min | 🛃 security |
| 30 min | ✈️ Boarding |

**After the flight** (starting when the flight ends):

| Duration | Title |
|----------|--------|
| 30 min | 🚶 from gate to ground transportation |
| 60 min | 🚗 / 🚂 to 🏨 |

So for a flight from 10:00–13:00 you get:

- 07:30–08:30 🚗 from 🏡 to ✈️  
- 08:30–09:30 🛃 security  
- 09:30–10:00 ✈️ Boarding  
- 10:00–13:00 *(your flight)*  
- 13:00–13:30 🚶 from gate to ground transportation  
- 13:30–14:30 🚗 / 🚂 to 🏨  

---

## Setup

1. Open [Google Apps Script](https://script.google.com).
2. **New project** → delete the default code and paste in the contents of `Code.gs`.
3. At the top of `Code.gs`, adjust `CONFIG` if needed:
   - `CALENDAR_ID`: `'primary'` for your main calendar, or the calendar ID (Settings → Integrate calendar).
   - `DRY_RUN`: set to `true` to only log which events would get wrappers (no events created). Set to `false` when you want the script to actually create events.
4. Save the project (e.g. name it “Flight Wrapper”).
5. Run **once**:
   - Select `processNewFlights` in the dropdown and click **Run**.
   - Authorize the script (Calendar access) when asked.
6. Optional – run automatically every 15 minutes:
   - Select `installTrigger` and click **Run** (authorize if needed).
   - This adds a time-based trigger so new flights get wrapper events without running the script by hand.

---

## How flights are detected

An event is treated as a flight if **any** of these match:

1. **Flight number** (title or description): known **IATA code** (2 letters) + space + 1–4 digits, e.g. `LH 456`, `BA 123`, `EK 1`. List: `IATA_AIRLINE_CODES` in `Code.gs`.
2. **Airline name** (title or description): full name such as **Lufthansa**, British Airways, Emirates, etc. List: `AIRLINE_NAMES` in `Code.gs`. Catches entries like "Marco - Lufthansa 7 - startet 07:30".
3. **Title only:** one of the words "flight", "flug", "vol", "vuelo", or the ✈️ emoji.
4. **Title:** airport pair like `FRA - JFK` or `LHR to CDG`.
5. **Description** looks like a flight confirmation: airport code in parentheses (e.g. `(HAM)`, `(FRA)`) **and** at least two confirmation terms (Abflug, Ankunft, Terminal, Bestätigung, Reiseplan, Economy, departure, arrival, etc.).

All-day events are ignored. Each flight is only processed once; processed event IDs are stored so wrapper events are not created again. To support more airlines, add names to `AIRLINE_NAMES` or codes to `IATA_AIRLINE_CODES`.

---

## Functions in the script

| Function | Purpose |
|----------|--------|
| `processNewFlights()` | Scans the calendar and creates wrapper events for any new flight not yet processed. Run this manually or via trigger. With `DRY_RUN: true`, only logs what would be created (View → Logs). |
| `installTrigger()` | Adds a time-based trigger so `processNewFlights` runs every 15 minutes. |
| `uninstallTrigger()` | Removes the time-based trigger. |
| `clearProcessedFlights()` | Clears the stored list of “already processed” flight IDs. Use if you see “no events created” (flights are being skipped) or after deleting wrapper events and wanting to re-create them. |

---

## Tips

- To use a **different calendar**, set `CONFIG.CALENDAR_ID` to that calendar’s ID.
- **Dry run:** keep `CONFIG.DRY_RUN: true`, run `processNewFlights`, then open **View → Logs** (or **Execution log**) to see which events would get wrappers and at what times. When satisfied, set `DRY_RUN: false` and run again (or use the trigger).
- To **add an airline**, add its 2-letter IATA code to `IATA_AIRLINE_CODES` or its full name to `AIRLINE_NAMES` in `Code.gs`.
- To change **durations or titles**, edit the strings and times in `createWrapperEventsForFlight` in `Code.gs`.
- To **re-run** wrapper creation for an event, you’d need to remove its ID from script properties (e.g. in Apps Script: Project Settings → Script Properties, key `flightWrapperProcessedIds`).
