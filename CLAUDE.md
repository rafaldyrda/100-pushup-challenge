# Working on 100 Pushup Challenge

People use this app with real scores. `main` is the live site: anything merged there is public within minutes.

## Making a change
1. Work on a new branch, never directly on `main`.
2. Test it on a copy of the database, in English and Polish, at phone widths of 390 and 320 pixels.
3. When the owner asks for a change, that is the go-ahead: once every test passes, merge into `main` and publish without asking again. If the owner asks to review a change first, push the branch, show screenshots, and wait for a yes.
4. Check the live site afterwards, and tell the owner what changed for players.

## Database changes
- Updates needed for a requested change can run without asking again. Say afterwards what they changed. Reverting a commit does not undo them.
- Still ask first before anything that deletes or alters players' data (names, passwords, push-ups, rest days, pot entries), or that can't be undone.
- Rehearse the upgrade on a copy that already has players and push-ups in it.
- Update the live database before publishing app code that depends on it, and keep the previous app version working in between.
- Keep `database/setup.sql` matching the live database.

## Always
- Never commit invite codes, passwords, player data, or a Supabase secret or service_role key.
- Every text needs a Polish version in `lang.js`.
- Players must never see how many extra push-ups someone else did.
- When a file changes, raise the `?v=` number in `index.html` and the cache name in `sw.js`.
