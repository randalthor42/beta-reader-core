# Log component

Structured logging for the whole app, configured by the `log` key of `components` in `config/app.config.json`.

- **Channels.** Each part of the app logs to a named channel: `app`, `http` and `memory-map`. Each channel has its
  own on/off switch, levels, console echo, format and file limits.
- **Rotating files.** Each channel writes to rotating files in its own directory:
  `runtime/logs/<channel>/<channel>-1.log … <channel>-N.log`.
- **Five levels:** `debug`, `info`, `success`, `warn`, `danger`. A channel records only the levels it lists.
- **No dependencies.** It uses Node's `fs` only, and never throws into the code that logs.

## How it works

```text
code ──▶ logger.success('run.completed', { runId, … })
          │  channel "app", level "success"
          ▼
   log system ── channel on? level in "levels"?  ──▶ runtime/logs/app/app-N.log   (rotating)
              └─ level in "console"?            ──▶ stderr (the terminal)
```

1. **A logger belongs to a channel.** `log.channel('memory-map')` returns a logger, and `logger.child({ runId })`
   adds fields to every entry it writes.
2. **An entry is one line:** time, level, channel, event, then the data fields.
3. **The file gets the entry** if the channel is on and the level is in its `levels`.
4. **The terminal gets the entry** if the level is in its `console` list. The CLI holds these back unless run with
   `--verbose`, and prints one line at the end with their count and the `npm run logs` command that shows them
   (`createLogSystem(config, { echo })` receives the echoes).
5. **Nothing is created until something is logged.** The first entry creates `runtime/logs/<channel>/`.

### Rotation

Files are numbered from oldest to newest. New entries are appended to the highest number.

```text
maxFileSizeMB: 2, maxFiles: 3

  memory-map-1.log   2 MB   oldest
  memory-map-2.log   2 MB
  memory-map-3.log   1.4 MB newest ◀── new entries go here

memory-map-3.log is full → delete memory-map-1.log, rename 2 → 1 and 3 → 2, start a new memory-map-3.log:

  memory-map-1.log   2 MB   (was -2)
  memory-map-2.log   2 MB   (was -3)
  memory-map-3.log   new    ◀── new entries go here
```

- **Before all N files exist,** a full file simply starts the next number (`-1` → `-2` → `-3`).
- **Once `-N` is full:** the oldest file is deleted, the others move down one number, and a fresh `-N` starts. So
  `-1` is always the oldest and `-N` the newest. A channel never uses more than `maxFiles × maxFileSizeMB`.
- **Oversized entries:** an entry larger than `maxFileSizeMB` goes into a file of its own, and that file ends up
  over the limit.
- **Restarts:** the channel keeps appending to the newest file. If `maxFiles` was lowered, only the newest files
  are kept, renumbered from 1. Gaps in the numbering are closed. Other files in the directory are never touched.
- **Size units:** sizes are in bytes. 1 MB = 1,048,576 bytes, and multi-byte characters count as their UTF-8 size.

## Configuration

```json
"log": {
  "enabled": true,
  "directory": "runtime/logs",
  "fallbackChannel": "app",
  "defaults": {
    "enabled": true,
    "levels": ["info", "success", "warn", "danger"],
    "console": ["warn", "danger"],
    "format": "text",
    "maxFileSizeMB": 1,
    "maxFiles": 3
  },
  "channels": {
    "app": {},
    "http": {},
    "memory-map": { "levels": ["debug", "info", "success", "warn", "danger"], "maxFileSizeMB": 2 }
  }
}
```

| Key | Meaning |
|---|---|
| `enabled` | master switch: `false` turns every channel off (files and console) |
| `directory` | where channel directories are created; relative paths start at the project root |
| `fallbackChannel` | where a logger for an unconfigured channel writes (`null`: nowhere) |
| `defaults` | settings every channel starts from |
| `channels.<name>` | a channel; its keys override the defaults (`{}` = defaults only). Names: lower-case letters, digits, hyphens |

Channel settings:

| Setting | Meaning |
|---|---|
| `enabled` | this channel on or off |
| `levels` | levels written to the files, any of `debug info success warn danger` (`[]` = no file) |
| `console` | levels also echoed to stderr (`[]` = silent terminal) |
| `format` | `text` (readable) or `json` (one JSON object per line, for tools) |
| `maxFileSizeMB` | largest size of one file, above 0 and at most 1024; fractions are fine (`0.5` = 512 KB) |
| `maxFiles` | number of files kept, 1 to 1000 |

Every problem in the configuration is reported at once, with its path, when the app starts. Run
`npm run logs -- check` to see them without starting anything.

### Levels

| Level | Use it for |
|---|---|
| `debug` | detail for diagnosing: every call, every merge, status polls |
| `info` | normal milestones: a run started, a budget reserved, a request handled |
| `success` | something completed: a manuscript ingested, a job done, a run completed |
| `warn` | unusual but handled: a retried failure, a refused request, no chapters detected |
| `danger` | a failure: a job or run failed, a server error |

`logger.error()` is an alias of `danger`, for code written against the older logger interface.

### Formats

```text
text  2026-12-01T00:25:02.198Z WARN    [http] http.request method=POST path=/manuscripts status=400 ms=1.5 code=VALIDATION_ERROR message="Unsupported file type: x.exe"
json  {"time":"2026-12-01T00:25:02.198Z","level":"warn","channel":"http","event":"http.request","method":"POST","path":"/manuscripts","status":400,…}
```

- **Text quoting:** a value is quoted when it contains anything but letters, digits and `_.:@/+-`.
- **One entry, one line.** Newlines and quotes inside values are escaped in both formats. Text from a manuscript or
  an error message cannot forge extra log lines.
- **Errors** are written as `{name, message, code, stack}`.
- **Reserved keys:** `time`, `level`, `channel` and `event` cannot be overridden by data.

## Using it in code

```js
import { createLogSystem } from './log/index.js';

const log = createLogSystem(appConfig.components.log, { root: PROJECT_ROOT });   // createApp does this
const logger = log.channel('memory-map').child({ runId: 'run_0001' });
logger.info('memory.run_started', { splits: 12 });
logger.success('memory.map_saved', { span: [1, 12] });
logger.danger('memory.pipeline_failed', { error });                              // Error objects are serialised
```

- **In the app:** `app.log` is the log system and `app.logger` is the `app` channel. App modules receive `log` in
  their `strategies` dependencies and take their own channel: the memory map module uses `log.channel('memory-map')`.
- **In tests:** `createApp({ logger })` sends every channel to one logger (tests pass an in-memory one), so no file
  is written. `npm test` also points the log directory at a temporary one (through `APP_CONFIG`), so no test can
  write into `runtime/logs`.
- **Adding a channel** for a new module: add `"<name>": {}` under `channels`, then call `log.channel('<name>')`.
  Until it is configured, its entries go to the fallback channel, marked with their own channel name.

## Guarantees and limits

- **Never throws.** If a channel's file cannot be written (permissions, a file where its directory should be, a
  full disk), that is reported once on stderr and the channel's file output stops until restart. The app and the
  other channels carry on.
- **Writes are synchronous.** An entry is on disk when the call returns, in order, even if the process stops right
  after. The cost is small at the default levels; `debug` on a busy channel writes a lot.
- **One process per directory.** Two processes writing the same channel directory would rotate over each other. Give
  each process its own directory (`APP_CONFIG` with another `directory`).
- **Following a log misses what rotates out first.** `npm run logs -- show <channel> --follow` polls (every 300 ms).
  Entries that rotate out before the next poll cannot be shown, so use larger files when following a busy debug
  channel.

## Events

| Channel | Event | Level | When |
|---|---|---|---|
| app | `app.started` | info | an app is built: modules, strategies, providers, model count |
| app | `cli.command` | info | a CLI command starts |
| app | `manuscript.read` / `manuscript.detection` | debug | a file was read; chapter-detector candidates |
| app | `manuscript.rejected` | warn | an upload was refused (name, type, size, empty), with the reason |
| app | `manuscript.ingested` | success | a manuscript was stored: words, chapters, detector, confidence |
| app | `manuscript.no_chapters_detected` | warn | no heading style was recognised: the text is one chapter |
| app | `manuscript.front_matter` | info | text before the first heading became a "Front Matter" chapter |
| app | `manuscript.split` / `manuscript.splits_reused` | info / debug | a split set was cut for a model and budget, or reused |
| app | `run.estimated` / `models.unsupported` | debug | an estimate; a model too small for a strategy |
| app | `run.refused` | warn | a run was not started (budget, options, model), with the reason |
| app | `run.queued` / `run.started` | info | a run was created and reserved; its execution began |
| app | `run.completed` | success | cost against estimate, calls, failed calls, duration |
| app | `run.failed` / `run.settled` | danger / info | the failure; the final accounting of a failed run |
| app | `run.background_error` | danger | an unexpected error outside a run's own handling |
| app | `report.built` | debug | a report was assembled |
| app | `jobs.created` / `job.started` / `job.skipped` | debug | job bookkeeping |
| app | `job.succeeded` | success | a passage's call succeeded (attempt, duration) |
| app | `job.attempt_failed` | warn | an attempt failed; whether and when it is retried |
| app | `job.failed` | danger | a job failed for good |
| app | `ai.call` / `ai.call_failed` | debug / warn | every provider call: tokens and cost; failures, and whether they were billed |
| app | `budget.reserved` / `budget.released` | info | money held for a run, and released |
| app | `budget.charged` | debug | a call's cost charged |
| app | `budget.insufficient` / `budget.overrun` | warn | a reservation refused; spending above a reservation |
| http | `http.listening` / `http.stopping` | success / info | the server started (port, store, log directory) or is stopping (signal) |
| http | `http.request` | debug (GET) / info (POST) / warn (4xx) / danger (5xx) | method, path, query, status, duration, error code |
| http | `http.unhandled` | danger | an unexpected error in a route, with its stack |
| memory-map | `memory.module_ready` | info | the module is plugged in: schema, budget, concurrency |
| memory-map | `memory.run_started` | info | passages, chapters, concurrency, memory budget |
| memory-map | `memory.extract_started` | debug | a passage's extraction: view size, how much was left out |
| memory-map | `memory.delta_saved` | success | a delta stored: entity counts by kind, parse warnings |
| memory-map | `memory.delta_warnings` | warn | the model's output needed repairs (first warning shown) |
| memory-map | `memory.merged` | debug | the map after folding a delta |
| memory-map | `memory.identity_linked` | info | a reveal unified two entities (`same`) |
| memory-map | `memory.review_queued` / `_started` / `_done` | debug | the concurrent review pass |
| memory-map | `memory.pipeline_failed` / `memory.pipeline_stopping` | danger / info | a permanent failure, and the pipeline winding down |
| memory-map | `memory.map_saved` | success | final map: entity counts, open threads, identities, warnings |
| memory-map | `memory.map_folded` | debug | a prefix map computed for the API |
