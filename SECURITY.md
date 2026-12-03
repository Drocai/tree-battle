# Security

Tree Battle and RNGERS are played by kids and families, so reports are taken seriously.

## Reporting a problem

Open an issue titled **Security** and leave the details out. We'll reply with a private way to send them. Please don't post steps that could let someone see a hidden tree, take over a save, or reach other players' data.

## What's public on purpose

The Supabase keys in the game files are *publishable* keys. They're meant to ship in the browser; row-level security and server functions decide what they can do. Server secrets never belong in this repo, and the `checks` workflow fails if one is committed.
