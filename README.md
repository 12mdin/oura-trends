# Personal Oura Sync

Pull Oura Ring data into SQLite on your Mac. The sync preserves the fields returned by Oura and includes a daily view of your Sleep, Activity, and Readiness scores.

## Connect your account

1. Sign in to the [Oura Developer Portal](https://developer.ouraring.com/applications) and create an application. Register `http://localhost:8989/callback` as the redirect URI. Use your own email for Contact Email. The app serves its website, privacy information, and terms at `http://localhost:8989/`, `http://localhost:8989/privacy`, and `http://localhost:8989/terms` during authorization.
2. In Terminal, from this project folder, run the following command. Enter the client ID and client secret from the portal when prompted. Terminal hides the secret as you type. Review and authorize the requested data in Oura in the browser.

   ```sh
   python3 oura_sync.py connect
   ```

   The default permissions cover wellness and ring data. Add `--include-profile` when connecting if you also want to save the profile fields and email address Oura makes available.

3. Download your history and enable the schedule.

   ```sh
   python3 oura_sync.py sync
   python3 oura_sync.py install
   ```

The first sync requests the last 120 calendar days. For earlier history, run `python3 oura_sync.py sync --since YYYY-MM-DD` with your chosen start date. The macOS job runs at noon local time and when it loads at login. Later runs catch up from the last successful pull for each collection and revisit seven days to pick up late or revised records. Open the Oura phone app to sync your ring so sleep and readiness are available to the API.

## Open the dashboard

From the project folder, start the dashboard in Terminal.

```sh
python3 oura_dashboard.py
```

Open [Oura Trends](http://127.0.0.1:8765/) in your browser. Choose 7, 30, or 90 days, or view all recorded history. Overview compares the three daily scores. Sleep, Activity, and Recovery show the underlying trends. Data shows collection coverage and lets you inspect individual API records.

The dashboard reads the local SQLite database and reloads it every minute while the tab is visible. You can also click **Refresh**. Keep the Terminal command running while you use the dashboard. If the default port is busy, use `python3 oura_dashboard.py --port 8766` and open `http://127.0.0.1:8766/`.

Charts highlight breaks of four or more days without measurements. **Compact gaps** shortens those intervals visually. Turn it off for proportional calendar spacing. Hover over a shaded gap to see its original dates and duration. Gaps stay out of score averages.

## Share the demo on GitHub Pages

`docs/` is a static version of the dashboard with clearly labeled synthetic data. It uses the same charts and controls as the live dashboard. Regenerate it after frontend changes with `python3 build_demo.py`. To preview it locally, run `python3 -m http.server 8766 --bind 127.0.0.1 --directory docs` and open [the demo preview](http://127.0.0.1:8766/).

1. Commit the project files, including `docs/`, and push them to your GitHub repository. Keep your personal SQLite database, Oura credentials, and sync logs local.
2. In GitHub, open **Settings → Pages**. Choose **Deploy from a branch**, select `main` and `/docs`, then click **Save**.
3. Share the GitHub Pages URL once the deployment finishes.

[GitHub Pages publishing guide](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Read the data

The database is at `~/Library/Application Support/Personal Oura Sync/oura.sqlite3`. Read your daily scores from Terminal with this command.

```sh
sqlite3 -header -column "$HOME/Library/Application Support/Personal Oura Sync/oura.sqlite3" \
  'SELECT * FROM daily_scores ORDER BY day DESC LIMIT 14;'
```

The `records` table contains the API collection name, record ID, available date, and complete record as JSON. Collections cover the three scores, sleep periods, heart rate, workouts, tags, sessions, SpO₂, suggested sleep times, rest mode, stress, resilience, cardiovascular age, VO₂ max, ring configuration, and battery samples when Oura provides them. The available history and metrics depend on your ring, account, and granted permissions. Gen3 and newer require active membership for API access.

The application data folder also holds the private OAuth credentials and the scheduled job's `sync.log` and `sync-errors.log` files. Run `python3 oura_sync.py uninstall` to remove the schedule. The database is stored locally.

[Oura API reference](https://api.ouraring.com/v2/docs) · [Oura authentication documentation](https://cloud.ouraring.com/docs/authentication)
