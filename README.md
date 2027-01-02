# 100 Pushups a Day Challenge

100 push-ups a day for a full month, with friends. Anyone can start a challenge for a calendar month and invite others with a code. It's a web app that installs to the home screen on iPhone and Android.

## Setup (once, by the organizer)

### 1. Create the database
1. Sign up at https://supabase.com and create a new project on the Free plan. Save the database password somewhere safe; the app doesn't need it.
2. Open **SQL Editor**, paste in everything from `database/setup.sql`, and press **Run**. If Supabase warns about the query, that's expected: confirm it.
3. The result shows **your invite code**. Write it down.
4. In the project settings, find the **Project URL** (looks like `https://abcd.supabase.co`) and the **publishable** key (starts with `sb_publishable_`).

### 2. Connect the app
Put those two values in `config.js`. Both are meant to be public. **Never** put the *secret* or *service_role* key there.

### 3. Put it online
1. Create a **public** GitHub repository and upload everything in this folder, keeping the folders as they are.
2. Go to **Settings > Pages**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save.
3. After a minute or two, the page shows your app's link.

### 4. Join first
**The first person to join becomes the organizer.** Join before you share the code. Then tap your name, and **Share invite**.

## Rules the app enforces
- The day runs midnight to midnight in the time zone each player's phone had when they joined.
- Most days at 100 wins. 100 a day is all anyone needs.
- Extra push-ups are logged privately: other players, the organizer included, see 100 at most in the app. Extras never carry to the next day.
- Results become final 24 hours after everyone's last day has ended. Until then the organizer can still fix a day. After that, days, players and the pot are locked.
- If players are tied on days when the results become final, the most extra push-ups wins.
- Money pot (optional): whoever starts a challenge can switch it on and set the amount and currency, for good. It isn't mentioned on the landing page. Each player who signs up before the challenge starts is asked once, right after signing up, and the answer is final either way. Only the organizer can take someone else out. The best-placed player in the pot takes it; a full tie splits it. The app only tracks who is in and never handles money.
- Each player has 3 rest days a month, taken on the day itself. A rest day counts as a completed day, for the standings and the streak, and has its own color. Reaching 100 that day gives it back.
- A missed day shows as missed and restarts the streak. The player keeps going.
- After midnight a day is locked. Only the organizer can change it.
- Anything logged before the first day is practice and doesn't count.
- Days before someone joins count as missed, unless the organizer fixes them.

## Languages
English and Polish. The app follows the phone's language, and players can switch on the sign-in screen or by using the flag menu. To change a translation, edit `lang.js`.

## Challenges
Each challenge covers one calendar month (January 2027 starts on the 2nd) and has its own invite code, players, standings and pot. Whoever starts it is the organizer. A phone is signed in to one challenge at a time. At most 300 new challenges can be started per day, 10 from one connection.

## Inviting
Every player has an **Invite friends** section on the tracking page. It shares a link that fills in the invite code. Only the organizer can replace the code.

Shared links show a preview picture: `icons/share-en-3.jpg`, or `icons/share-pl-3.jpg` for invites sent in Polish, which go through `pl/index.html`. If the site moves to another address, update the full links in the `og:` lines of both pages. Chat apps keep old previews for a while, so give a changed picture a new file name.

## Installing on a phone
After signing up or signing in from a phone's browser, players are asked to put the app on their Home Screen. Android gets an Install button. iPhones get the steps, because Apple doesn't let websites install themselves. The same option is in the menu behind the player's name until the app is installed.

## Reminders
Players can turn on phone notifications on the tracking page: at 6 a.m. every day of the challenge, and at 8 p.m. if they haven't finished. Times follow the time zone each player's phone had when they joined. Nobody is reminded on a rest day or once their 100 is done.

- The app asks after every sign-in, and once on phones that were already signed in.
- Every phone has to turn them on itself. On iPhone the app must be on the Home Screen (iOS 16.4 or later).
- The same phones hear when someone answers their comment on the Wall, or comments on their post or result. The first one goes out straight away and more within 4 minutes go out together. Nothing is sent between 10 p.m. and 6 a.m. Tapping it opens the post. Players can switch these off under More, Notifications.
- The organizer can pin one written post to the top of the Wall (three dots, Pin to top). Everyone else sees it in a blue strip on the Today page until they open it, and gets a notification if the organizer ticked Notify everyone.
- The database checks every 5 minutes who is due and wakes the sender, a Supabase Edge Function in `database/send-reminders`. Its texts, in English and Polish, are in `index.ts`.
- To set it up on a new project: deploy that folder as an Edge Function named `send-reminders` with "Verify JWT" off (it checks its own secret), then run `update private.push_config set sender_url = 'https://YOUR-PROJECT.supabase.co/functions/v1/send-reminders';`
- The keys are made automatically and stay in the database. Never copy them into this repository.

## Profile photos
A player can add a photo when signing up, or later by tapping their name. The app cuts it to a small square and removes hidden details such as the location. Photos are stored in the database (`private.faces`) and shown only to players in the same challenge. The organizer can remove someone's photo. Don't confuse them with the before and after photos, which never leave the phone.

## Changing a name or password
Players tap their name at the top of the tracking page. A new name must be free in that challenge, and is used to sign in from then on. A new password needs the current one and signs the player out on other phones. Wrong tries count towards the same 15-minute lock as signing in.

## Before and after photos
Players can keep a front, a side and a back photo from the start and from the end (from the last day on), and put them side by side. The photos live only in that phone's browser storage. They are never uploaded, so nobody else, the organizer and the database owner included, can see them. The price is that they're lost if the player deletes the app, clears its data or changes phones, so the app offers to save a copy.

## Organizer tools
The organizer sees a **Manage challenge** bar at the top of the home screen. From there they can share the invite, get a new code, and open any player to mark the pot as paid, fix a day, rename them, reset their password, hand over the organizer role or remove them.

## Owner page
`owner/` shows the app's creator every team, its organizer's name and how many players it has. It shows no other player names, push-ups or extras. The owner can freeze a team (players can look, but nothing can change, and reminders stop) or delete it with all its players' data, which can't be undone. It has its own password, which is not tied to a player account. Nothing in the app links to it.

To set or reset the password, run this in the Supabase SQL editor. It prints a code that works once, for 7 days. Open `owner/#setup=CODE` and choose a password. Never commit the code.

```sql
with c as (select encode(extensions.gen_random_bytes(24), 'hex') as code),
     s as (insert into private.owner (id, setup_hash, setup_until) select 1, private.hash_token(code), now() + interval '7 days' from c
           on conflict (id) do update set setup_hash = excluded.setup_hash, setup_until = excluded.setup_until)
select code from c;
```

## Security notes
- Passwords (at least 6 characters) are stored hashed. Players who joined early may still use a 6-digit PIN as their password. Five wrong tries block that name for 15 minutes on the connection they came from. Fifty from anywhere block it everywhere.
- When the organizer resets someone's password, that player's earlier extras are hidden, even from the account itself, so nobody can sign in as them to look. They still count in a tie.
- To stop floods: 10 new challenges and 60 new players a day from one connection, and 200 sets a day per player. Connections are stored scrambled and cleared after two days.
- The public key can only call the app's own functions. It can't read the tables.
- Everyone in the group can see everyone's username and push-ups (up to 100 a day).

## The athlete
The man doing push-ups is a 3D figure, rendered in Blender and saved as pictures: `athlete/still.webp` (the top of the push-up) and `athlete/moves.webp` (18 steps of the way down). `scene.js` plays them. The body is based on the MakeHuman base mesh, whose assets are CC0, so no credit is required. If the pictures change, give them new file names.
