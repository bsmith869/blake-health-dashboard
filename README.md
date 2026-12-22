# Blake Nutrition

Mobile-first calorie, macro, and weight-loss diary for Blake, plus a Scriptable widget for the iPhone Home Screen.

The diary day is America/Denver. The plan runs from 178.0 lb on December 21, 2026 to 165.0 lb on March 1, 2027. Daily targets are 2,150 kcal, 185 g protein, 210 g carbs, 62 g fat, and 33 g fiber.

## Run

```bash
npm install
npm start
```

Open http://127.0.0.1:3000 . The first boot creates `data/nutrition.db` and seeds December 21. Delete that file to seed again. Later edits stay in the database across restarts.

```bash
npm test
```

With the server running and Chrome installed, `node scripts/browser-check.mjs` walks the diary and widget on a phone-sized screen and on desktop.

## Add to Home Screen

Use the browser share sheet and choose Add to Home Screen. The app is a standalone dark page.

## iPhone widget

Open the iPhone Widget tab. It previews the Medium and Large layouts and has the Scriptable script, already pointed at this server.

1. Install Scriptable.
2. Paste the script and name it Blake Nutrition.
3. Add a Medium or Large Scriptable widget that runs it.
4. Edit the widget and set When Interacting to Open URL, using the dashboard link. A tap also opens the diary because the script sets `widget.url`.

The phone must be able to reach the server. `GET /api/widget` is public JSON for that widget.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/widget` | Today, for the widget |
| GET | `/api/scriptable.js` | Scriptable source with this host filled in |
| GET | `/api/day/today` or `/api/day/YYYY-MM-DD` | One diary day |
| POST | `/api/meals` | Log a meal |
| PUT | `/api/meals/:id` | Edit a meal |
| DELETE | `/api/meals/:id` | Remove a meal |
| POST | `/api/weight` | Add or replace a weigh-in |
| POST | `/api/workouts` | Log a workout |
| PUT | `/api/workouts/:id` | Edit a workout |
| DELETE | `/api/workouts/:id` | Remove a workout |

Meal body: `date`, `mealType`, `name`, `calories`, `protein`, `carbs`, `fat`, `fiber`.

Weight body: `date`, `lbs`.

Workout body: `date`, `name`, `source` (`peloton`, `strava`, or `other`), optional `calories`, `durationMin`, `outputKj`, `notes`.

These routes are open so the widget and other tools can use them. The stored label is Blake. The app does not ask for an email, last name, address, or medical record.
