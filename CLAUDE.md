# Working on 100 Pushup Challenge

People use this app with real scores. `main` is the live site: anything merged there is public within minutes.

## Making a change
1. Work on a new branch, never directly on `main`.
2. Test it on a copy of the database, in English and Polish, at phone widths of 390 and 320 pixels.
3. Push the branch and show the owner screenshots and a short summary of what changes for players.
4. Merge into `main` only after the owner says yes to that change.
5. Check the live site afterwards.

## Database changes
- Ask before running anything on the live database, and say what it changes. Reverting a commit does not undo it.
- Rehearse the upgrade on a copy that already has players and push-ups in it.
- Update the live database before publishing app code that depends on it, and keep the previous app version working in between.
- Keep `database/setup.sql` matching the live database.

## Always
- Never commit invite codes, passwords, player data, or a Supabase secret or service_role key.
- Every text needs a Polish version in `lang.js`.
- Players must never see how many extra push-ups someone else did.
- When a file changes, raise the `?v=` number in `index.html` and the cache name in `sw.js`.
