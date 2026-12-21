"use strict";
// English is written directly in app.js and in the database messages.
// Each line below is: English text -> Polish text. {x} marks a value filled in by the app.
const POLISH = {
  "Loading…": "Ładowanie…",
  "Something went wrong. Try again.": "Coś poszło nie tak. Spróbuj ponownie.",
  "Can't reach the scoreboard. Check your connection and try again.": "Brak połączenia z tablicą wyników. Sprawdź internet i spróbuj ponownie.",
  "The scoreboard isn't responding properly. Tell your organizer.": "Tablica wyników nie działa prawidłowo. Daj znać organizatorowi.",
  "Can't load the scoreboard": "Nie można wczytać tablicy wyników",
  "Try again": "Spróbuj ponownie",
  "Almost ready": "Prawie gotowe",
  "The organizer still needs to connect the database. The steps are in README.md.": "Organizator musi jeszcze podłączyć bazę danych. Instrukcja jest w pliku README.md.",

  "100 push-ups a day, all January. Do them in one go or spread them out before midnight.": "100 pompek dziennie przez cały styczeń. Naraz albo w kilku seriach, byle przed północą.",
  "On iPhone, tap Share, then Add to Home Screen. Open the app from there before you sign in.": "Na iPhonie dotknij Udostępnij, a potem Do ekranu początkowego. Otwórz aplikację stamtąd, zanim się zalogujesz.",
  "Invite code": "Kod zaproszenia",
  "Name": "Imię",
  "6-digit PIN": "PIN (6 cyfr)",
  "You need this to sign in on another phone. Don't reuse your bank PIN.": "Przyda się do logowania na innym telefonie. Nie używaj PIN-u do banku.",
  "Join the challenge": "Dołącz do wyzwania",
  "Sign in": "Zaloguj się",
  "I already joined. Sign in": "Mam już konto. Zaloguj się",
  "New here? Join with an invite code": "Pierwszy raz? Dołącz z kodem zaproszenia",
  "Forgot your PIN? Your organizer can reset it.": "Nie pamiętasz PIN-u? Organizator może ustawić nowy.",

  "Starts {day}": "Start {day}",
  "Challenge finished": "Koniec wyzwania",
  "Day {n} of {length}": "Dzień {n} z {length}",
  "Done for today": "Na dziś gotowe",
  "{n} to go": "Zostało: {n}",
  "{h} hr {m} min until midnight": "{h} godz. {m} min do północy",
  "{m} min until midnight": "{m} min do północy",
  "Add {n} push-ups": "Dodaj pompki: {n}",
  "Other": "Inne",
  "Last set: {n}": "Ostatnia seria: {n}",
  "Undo": "Cofnij",
  "Removed {n}": "Usunięto: {n}",
  "Tap a plate after each set.": "Po każdej serii dotknij talerza.",
  "You can practice now. Scoring starts on {day}, when everyone goes back to zero.": "Możesz już ćwiczyć na próbę. Wyniki liczą się od {day}, kiedy wszyscy zaczynają od zera.",
  "Today's race": "Dzisiejszy wyścig",
  "(you)": "(Ty)",
  "100 done": "100 zrobione",
  "January standings": "Klasyfikacja stycznia",
  "Rank": "Miejsce",
  "Player": "Gracz",
  "Days": "Dni",
  "Streak": "Z rzędu",
  "Missed": "Braki",
  "Total": "Razem",
  "Most days at {goal} wins. Total push-ups break ties.": "Wygrywa najwięcej dni z wynikiem {goal}. Przy remisie decyduje suma pompek.",
  "The month": "Cały miesiąc",
  "{goal} done": "{goal} zrobione",
  "In progress": "W trakcie",
  "Missed day": "Brak",
  "Days done: {done}, missed: {missed}": "Zaliczone dni: {done}, braki: {missed}",
  "{name} wins January": "Styczeń wygrywa {name}",
  "{name} win January": "Styczeń wygrywają {name}",
  " and ": " i ",
  "Your days done: {days}. Your push-ups: {total}.": "Twoje zaliczone dni: {days}. Twoje pompki: {total}.",
  "That's 100. Done for today.": "Jest 100. Na dziś gotowe.",

  "Close": "Zamknij",
  "Add a set": "Dodaj serię",
  "Push-ups": "Pompki",
  "Add push-ups": "Dodaj pompki",
  "Language": "Język",
  "Your day ends at midnight, {tz} time.": "Twój dzień kończy się o północy. Strefa czasowa: {tz}.",
  "Invite friends": "Zaproś znajomych",
  "Share the app link and this code:": "Wyślij link do aplikacji i ten kod:",
  "Share invite": "Wyślij zaproszenie",
  "Join the Hundo Challenge, 100 push-ups a day all January: {link}\nInvite code: {code}": "Dołącz do Hundo Challenge, 100 pompek dziennie przez cały styczeń: {link}\nKod zaproszenia: {code}",
  "Invite copied": "Zaproszenie skopiowane",
  "Couldn't share. Copy the code instead.": "Nie udało się udostępnić. Skopiuj kod.",
  "Fix a day": "Popraw dzień",
  "Day": "Dzień",
  "Total for that day": "Suma z tego dnia",
  "Save total": "Zapisz sumę",
  "Total saved": "Suma zapisana",
  "Available once the challenge starts.": "Dostępne po rozpoczęciu wyzwania.",
  "Pick a day.": "Wybierz dzień.",
  "Reset a PIN": "Ustaw nowy PIN",
  "New 6-digit PIN": "Nowy PIN (6 cyfr)",
  "Reset PIN": "Ustaw PIN",
  "PIN reset for {name}": "Nowy PIN ustawiony: {name}",
  "Remove a player": "Usuń gracza",
  "Remove player": "Usuń gracza",
  "Player removed": "Gracz usunięty",
  "Remove {name} and all their push-ups? This can't be undone.": "Usunąć gracza {name} i wszystkie jego pompki? Tego nie da się cofnąć.",
  "Sign out": "Wyloguj się",

  // Messages sent by the database
  "That invite code isn't right. Check it with your organizer.": "Ten kod zaproszenia jest nieprawidłowy. Sprawdź go u organizatora.",
  "Pick a name with 1 to 20 characters.": "Wpisz imię, od 1 do 20 znaków.",
  "Your PIN needs exactly 6 digits.": "PIN musi mieć dokładnie 6 cyfr.",
  "The PIN needs exactly 6 digits.": "PIN musi mieć dokładnie 6 cyfr.",
  "Your phone's time zone wasn't recognized.": "Nie rozpoznano strefy czasowej telefonu.",
  "Someone already uses that name. If it's you, sign in instead.": "To imię jest już zajęte. Jeśli to Ty, zaloguj się.",
  "This challenge is full.": "W tym wyzwaniu nie ma już miejsc.",
  "That name and PIN don't match.": "Imię i PIN się nie zgadzają.",
  "Too many wrong tries. Wait 15 minutes, or ask your organizer to reset your PIN.": "Za dużo błędnych prób. Odczekaj 15 minut albo poproś organizatora o nowy PIN.",
  "Please sign in again.": "Zaloguj się ponownie.",
  "Enter a number from 1 to 500.": "Wpisz liczbę od 1 do 500.",
  "The challenge has finished.": "Wyzwanie już się skończyło.",
  "Only the organizer can do that.": "To może zrobić tylko organizator.",
  "That player is no longer in the challenge.": "Tego gracza nie ma już w wyzwaniu.",
  "Enter a total from 0 to 5000.": "Wpisz sumę od 0 do 5000.",
  "Pick a challenge day that has already started.": "Wybierz dzień wyzwania, który już się zaczął.",
  "You can't remove yourself.": "Nie możesz usunąć siebie."
};

let lang = (() => {
  try { const saved = localStorage.getItem("hundo.lang"); if (saved === "pl" || saved === "en") return saved; } catch {}
  return /^pl\b/i.test(navigator.language || "") ? "pl" : "en";
})();
document.documentElement.lang = lang;

function setLang(next) {
  lang = next; document.documentElement.lang = next;
  try { localStorage.setItem("hundo.lang", next); } catch {}
}
function t(text, values = {}) {
  return ((lang === "pl" && POLISH[text]) || text).replace(/\{(\w+)\}/g, (all, k) => k in values ? values[k] : all);
}
