# Builder bot (Minecraft Bedrock)

Joins your server and builds `.litematic` schematics. It fetches blocks from nearby chests, finds its own way
(walking, jumping, pillaring, bridging), digs out areas, and fills in water and lava.

> Many public servers ban bots. Use it on your own server, or where the owner allows it.

## Set up

Needs Node.js 18+.

```bash
npm install --ignore-scripts
cp builder.example.json builder.json      # then edit it: server address, your gamertag in "owners"
mkdir -p schematics                        # put your .litematic files here
npm run builder
```

The first start shows a `microsoft.com/link` code. Sign in with the **bot's** Microsoft account (a second account,
not the one you play on). Then in game, or in the console without the `!`:

```
!materials house                      what the schematic needs
!build house 100 64 200               x y z = its lowest corner (smallest x, y and z)
!build house here                     one block south-east of you
!build house 100 64 200 clear         also empty everything else inside its box
!dig 100 60 200 110 66 210            dig an area out (plugs water and lava first)
!drain 100 60 200 110 66 210          get rid of water and lava only
!goto 100 64 200     !come     !chests     !status     !inv     !stop     !help
```

## What to give it

* **Materials** in chests, barrels or shulker boxes within `chestRadius` (32) blocks. `!materials` lists them.
* **Temporary blocks** (dirt by default) in a chest or its inventory. It needs them to reach high places,
  to hold blocks that would float, and to fill liquids. It removes them after a build or dig.
* **Tools** for digging (pickaxe, shovel, axe) in its inventory. It picks the right one, but does not fetch them.
* Operator rights are not needed. It works in survival.

## What it does not do

* No rotating or mirroring of schematics.
* It skips water, lava and entities (item frames, armour stands, mobs) in a schematic, and leaves chests empty.
* Signs are placed blank. Fine settings (repeater delay, note pitch, open/closed doors) are not set.
* It does not eat, fight or sleep. Use peaceful mode or a protected area for long jobs.
* Buckets are not used: liquids are replaced with temporary blocks, so a wall of them may remain at the edge.
* It only breaks blocks inside the area of the current job (and its own temporary blocks), never containers.
  Blocks you dig out are only collected if it walks close enough.

## Servers

Cannot connect? `npm run check` asks the server which connection type it speaks.

The bot joins both **NetherNet** (the current official server's default) and **RakNet** servers. With
`"transport": "auto"` (the default) it works out which; `"nethernet"` or `"raknet"` forces one.
NetherNet needs the server's port reachable over TCP (the join request) and its UDP ports (the game).

* `"version"` must match the server. The default is the newest the library supports.
* `"offline": true` skips the Microsoft sign-in, for servers with `online-mode=false`.

`npm test` runs the offline tests. `"debug": true` in `builder.json` logs why a block could not be placed.

## Food and chat

The bot eats when its hunger is at `eatAt` (default 15 of 20) or lower, using food it carries or takes from
chests within `chestRadius`. Set `"food": ["bread", ...]` to choose what it may eat. Progress messages are
printed in its console only; set `"chatReplies": false` to keep it out of game chat completely.
