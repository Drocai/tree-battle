# 🎄 Tree Battle

**A free Christmas battle game you play in your browser.** Decorate your tree, hide your ornaments, then take turns throwing snowballs at each other's tree until one is bare.

Play it: **https://tree-battle.netlify.app**

![Tree Battle](public/og/default.png)

No app, no sign-up, no ads. It runs on iPhone, Android and desktop.

## How to play

1. **Decorate.** Place your ornaments, lights and presents on your tree. Rotate a piece before you drop it. Your opponent never sees where they go.
2. **Throw.** Tap a spot on the other tree. A hit knocks a decoration loose; a miss leaves a little snow.
3. **Use your weapons.** Snowballs are free. Tinsel, wreaths, fireworks and one big surprise each have limited charges.
4. **Knock everything off** your opponent's tree before they clear yours.

### Ways to play

- **Solo:** take on Frosty, the computer player.
- **Invite a Friend:** send a Christmas card, a gift, a tree or a snowball. It plays at your own pace, like a text thread, and the game tells you when it's your move.
- **Timed Battle:** 10 seconds per throw. Run out of time and the turn passes.
- **World Tree:** one giant tree shared by every player. You get one throw a day, so make it count. When it falls, a bigger one grows back.

Everything you unlock is earned by playing. Coins buy cosmetic ornament sets only, never power-ups, and nothing in the game costs money.

## Run it on your own computer

The whole game is one HTML file with no build step, so it's a good one to read if you're learning how browser games work.

```bash
git clone https://github.com/Drocai/tree-battle.git
cd tree-battle
python3 -m http.server 8080 --directory public
```

Then open http://localhost:8080. Solo play works fully offline.

To try the link previews (the picture and title a chat app shows for a shared link), use the Netlify CLI instead, because they come from an edge function:

```bash
npx netlify-cli dev
```

## How it's built

| Piece | What it does |
| --- | --- |
| `public/index.html` | The game: layout, SVG art, sound (Web Audio), the computer player and the online client |
| `netlify/edge-functions/preview.js` | Adds preview tags to invite and share links, since chat apps don't run JavaScript |
| `netlify.toml` | Routes `/i/CODE`, `/v` and `/t` to the game and sets caching |
| `public/og/` | The preview pictures |

A few ideas worth borrowing:

- **All art is code.** Trees, ornaments, Santa and the snow are SVG drawn at runtime, and the home screen and World Tree are painted on a canvas brush by brush, so the game stays small and sharp on any screen.
- **Hidden boards stay hidden.** In online games your tree layout lives on the server and only your opponent's hits are revealed. The browser can't peek, because the database denies direct reads and only answers through a few checked functions.
- **Async by default.** Matches survive closed tabs and sleeping phones. Live updates arrive when they can, and polling fills in the gaps.

The key in `index.html` is a Supabase *publishable* key. It's meant to be public; row-level security on the server decides what it can do.

## Help out

Found a bug, have an idea, or want to make your own ornament set? See [CONTRIBUTING.md](CONTRIBUTING.md). Kind words and good bug reports are both very welcome.

## What's next

More is on the way this season. Watch the repo to see it land. ⭐

## Fonts

The fonts are embedded in `public/index.html` so the game stays one file. All three are licensed under the [SIL Open Font License 1.1](https://openfontlicense.org):

- **Luckiest Guy** by Astigmatic
- **Lilita One** by Juan Montoreano
- **Nunito** by Vernon Adams, Cyreal and Jacques Le Bailly
