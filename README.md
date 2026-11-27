# circal

A calendar that shows your day as a circle. Events are arcs on a 24-hour dial, and the hand points at the current minute.

**[Open circal.day](https://circal.day)** · [Tour](https://circal.day/tour/) · [Manifesto](https://circal.day/manifesto/)

![The day view: a 24-hour dial with events drawn as coloured arcs](docs/day.png)

## Why I made it

The calendar features I use were spread over several apps, and most of them cost money. I wanted one calendar that had them all and that I could trust with my data. I also think a day reads better as a circle than as a column, because it comes back around to where it started.

The idea of a round day comes from [Raycast's Radical](https://www.raycast.com).

## What it does

- **Four views:** day, week, year and life.
- **Events and tasks.** Tasks have a deadline, and you can drag them onto the dial to plan when to do them.
- **A note for every day**, written in Markdown.
- **Calendar subscriptions.** Paste a link to an `.ics` calendar and it shows up next to your own.
- **Works offline.** You can install it from the browser like an app.
- **Private by default.** Your calendar is stored in your browser. Sync between devices is optional and end-to-end encrypted, so the server only holds data it cannot read.
- **Backups.** Export everything to a file and import it again.
- **AI assistants.** An MCP server lets an assistant read and edit your calendar. See [`mcp/README.md`](mcp/README.md).

| Week                                   | Life                                   |
| -------------------------------------- | -------------------------------------- |
| ![The week view](public/tour/week.png) | ![The life view](public/tour/life.png) |

## Run it yourself

You need [pnpm](https://pnpm.io).

```sh
pnpm install
pnpm dev     # opens on localhost:4321
pnpm test
```

## More

- [`MANUAL.md`](MANUAL.md) describes every feature and keyboard shortcut.
- [`AGENTS.md`](AGENTS.md) explains how the code is organised.

I build circal with the help of AI coding tools. The ideas and the decisions about how it should work are mine.

## License

[AGPL-3.0](./LICENSE). You can run it, fork it and learn from it. If you serve a modified version to other people, you have to publish your source.
