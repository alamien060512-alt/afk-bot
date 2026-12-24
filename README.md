# Multi-account Bedrock bot

There is also a **[builder bot](builder/README.md)** that builds `.litematic` schematics (`npm run builder`).

Runs up to **5 Microsoft/Xbox accounts** on a Minecraft **Bedrock** server (default `bagelsmp.com:19132`), with a
**web dashboard on port 8000** and a **console**. Built on the same approach as
[DonutSMP-Scanner-Bot](https://github.com/imhungry1480-dev/DonutSMP-Scanner-Bot) (bedrock-protocol, device-code login,
pure-JS RakNet fallback).

> Bots can break a server's rules and get accounts banned. Use only where bots are allowed, at your own risk.

## Run

Needs Node.js 18+.

```bash
npm install --ignore-scripts
cp accounts.example.json accounts.json     # optional; you can also add accounts from the website
npm start
```

Open <http://127.0.0.1:8000>. Each new account shows a `microsoft.com/link` **code on its card**: open the link, enter
the code, sign in. Logins are saved in `data/auth/<name>/` (never share or commit `data/`).

## Dashboard

Each bot card shows status, server, **money**, **shards**, time online, a live log, and has its own command box,
Connect/Disconnect, and a **Set server** box (so every bot can use a different IP). The "Run a command" panel sends one
command to all bots or any ticked subset. Commands starting with `/` run as server commands; anything else is chat.

## Console (same commands)

```
list                          every bot with server, money, shards
1 /bal                        run on bot 1 (number or name)
1,3 /shards                   run on bots 1 and 3
all /home                     run on every bot
2 connect | disconnect | reconnect
add bot4 [host] [port]        add account (max 5)
set bot2 host other.server.com   then: reconnect bot2
remove bot4
```

## Money and shards

Every `statsEvery` seconds (default 60) each bot runs `/bal` and `/shards` and reads the reply. The patterns are in
`accounts.json` under `defaults` (or per account): `balanceCommand`, `shardsCommand`, `balanceRegex`, `shardsRegex`
(first capture group = the amount; `1,200`, `2.5k`, `1.2M` all work). If a server words things differently, change the
command or regex; the dashboard card shows "never" until a reply matches. Other players' chat is ignored for stats.

## Settings

| `accounts.json` key | Default | |
|---|---|---|
| `host` / `port` | `bagelsmp.com` / `19132` | per bot or in `defaults` |
| `onJoin` | `[]` | commands run after spawn, e.g. `["/server survival"]` |
| `autoConnect` | `true` | start at launch |
| `statsEvery` | `60` | seconds |

Environment: `PORT` (8000), `HOST` (`127.0.0.1`; anything else requires `DASH_PASSWORD`, 8+ chars, HTTP basic auth),
`ACCOUNTS_FILE`, `BEDROCK_VERSION`, `QUIET=1` (don't echo logs to the console).

The dashboard only listens on this computer by default and rejects commands posted from other websites.

`npm test` runs the offline tests.
