# Wochenfokus

Persönliche Wochenfokus-App als PWA. HTML, CSS und JavaScript ohne Build und ohne Abhängigkeiten.
Dieses Repo enthält nur Code und Beispieldaten. Der echte Plan liegt als `plan.json` in einem privaten Repo.

## Lokal starten

    python3 -m http.server 8000

Danach `http://localhost:8000` öffnen. `?jetzt=2026-12-03T17:45` simuliert einen Zeitpunkt.

## Datenmodell (`plan.json`)

- `weeks`: je Woche `kw`, `von`, `bis`, `fokus`, `ziele` (max. 3)
- `tagesrahmen`: Zeitachse der Wochenansicht
- `categories`: `id`, `label`, `farbe`
- `bloecke`: einzelne Blöcke mit `id`, `datum`, `kategorie`, `von`, `bis`, `titel` (pflegt die App)
- `recurring`: wiederkehrende Blöcke mit `tage` (`Mo` bis `So`)
- `exceptions`: `entfaellt`, `verschoben` (mit `neu`) oder `zusaetzlich`

Neue Kategorien werden in `plan.json` ergänzt. Zeiten gehen nicht über Mitternacht.

## Aufbau

`loadPlan()` und `savePlan()` in `app.js` sind der einzige Zugang zu den Daten. Eine Quelle besteht nur aus
`lese()` und `schreibe()`, ein Notion-Adapter wäre eine weitere. Jeder Block hat einen stabilen `key` fürs spätere Abhaken.

## Verbinden

Fine-grained Token nur für das private Daten-Repo, Berechtigung „Contents: Read and write“.
Eintragen in der App unter „Mit GitHub verbinden“. Er liegt nur im Browser des Geräts. Alle Seiten unter derselben
`github.io`-Adresse teilen sich diesen Speicher, dort also keine fremden Skripte veröffentlichen.
Am iPhone in der Homescreen-App eintragen, sie hat einen eigenen Speicher.
