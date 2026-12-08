# Checks

WordLink is one 11,000-line HTML file with no build step, no test runner and no
CI beyond deploy-on-main. These checks are what stands between a change and the
learners.

They exist because of bug reports. Almost every report turned out to be one
visible case of a rule that was wrong in more places than the reporter happened
to hit, so each check below is the sweep for one class of fault, and the last
column names the report that earned it.

## Running them

Nothing to install if Playwright is already on the machine. There is no
`package.json` here, and adding a dependency would be the first one. The suite
resolves Playwright from wherever it lives, serves the repo from Node's own
http module on a free port, and launches Chromium with no path of its own.

```sh
node tools/checks/check.js              # everything, about three minutes
node tools/checks/check.js audio        # one check
node tools/checks/check.js audio leaks  # a few
node tools/checks/check.js list         # what there is
node tools/checks/check.js probe oddone 20
```

Exit code 0 means every check passed. If Playwright is installed somewhere node
cannot see, the error says so and how to fix it:

```sh
npm install -g playwright
# or
NODE_PATH=/opt/node22/lib/node_modules node tools/checks/check.js
```

## What each one proves

| check | what it proves | the report that earned it |
|---|---|---|
| `boot` | game.html, index.html and all-games.html load with no page or console errors | nothing else catches a syntax error in one 675 KB file before it reaches production |
| `integrity` | every pool step and ladder rung deals, claims a feature and names a skill; every walked indicator has an askable first stage | Test Yourself for the digital section threw; Shop under $10 had no skill; Grammar Unscramble claimed nothing |
| `run` | the level check finishes through the real UI answered right, wrong, sloppily and not at all, each reaching every indicator and producing a report | the core regression |
| `evidence` | the teacher panel writes down every question the run asked and the answer the learner gave, names only features the profile really counted, stays shut until it is asked for, and prints black on white | "The final report should have an option to show evidence from the test: the questions that were used and the learner's answers to those questions" |
| `printable` | the teacher panel prints as a document: one plain block column the whole way down, nothing positioned, clipped or held at the phone's height, no flex box tall enough to meet a page edge, black on white, an indicator and a question each whole on one page, and both halves of the report on the sheet whether or not the questions were opened on screen | a print preview from an iPhone with four indicators drawn on top of each other and the right-hand side of the sheet cut off |
| `ordering` | over all 64 combinations of per-level verdicts, no indicator is awarded a level without the one below it | "You cannot not get PLA. But get PLB." |
| `blanks` | Submit over an untouched question is not an attempt (typed, tiles, clock, shop, form and map), and a run of them credits nothing | "I submitted many answers without writing anything but got PLB in learning" |
| `gating` | a learner who fails one indicator is never asked, and never credited, above its stage, while other indicators still climb | the per-indicator staircase |
| `reachable` | over four perfect runs, every indicator reaches the top its evidence supports, every time, and no awarded level carries a feature the panel calls not asked | "Why didn't the candidate get PLB?": .12 could not be awarded to anybody |
| `leaks` | no prompt says the answer out loud unless the answer is meant to be heard; no two options collide under `normalize()`; every option of an ordering round is the same tiles in a different order; and a round whose written question already carries the item does not draw its picture from the answer | "which one is behind?" spoken aloud; `$3.20` marked right for `$320`; "smallest to biggest" offering two orderings and two sentences; 🙂 for safe and 🔒 for private over two options |
| `audio` | "Hear it again" appears exactly where a round speaks, and nowhere else | Sight Words had no replay button, and neither did eleven other banks |
| `speech` | every page speaks through one function that wakes the engine first, and a word is still heard after the app has been in the background | "In the words part the pronunciation did not play, even though the phone volume was up, so I could not pick the right option" |
| `voices` | the learner hears the best English the phone actually has: Australian, then British, New Zealand, Irish, American, then any English at all, whether the voice list is loaded, late or never, and whether or not the voice it picked turns out to have no data behind it | "If the phone has en-US or en-GB installed but not en-AU, and your code passes lang = 'en-AU' without falling back to any available English voice, the utterance can silently do nothing" |
| `repeats` | no generated bank repeats a question inside a run of 10 or 20, the launch screen's count is a measured count that is never less than one game deals, and Forms never deals one person twice in a game | "Screen messages repeats questions in a ten question game. Does it really have 12?"; Forms said "4 available, 10 will be used" and dealt the same person's ID card twice in a row |
| `rounds` | every pool step deals the same rounds whether it is asked for one question or for twenty, so a step cannot claim a feature the round it really deals never shows | "how much is it?" every time in Read the List, and then Devices crediting "understands the purpose of some digital devices" off a question that asked what one is called |
| `prices` | every shop round names something its price would buy, in both ranges and in paying and change rounds alike, and no price the bank can deal is left without an item that fits it | "Pay 3 dollars for shoes. Shoes should be changed with tea. Shoes being $3 doesn't make any sense" |
| `routes` | every Directions question leads to one place by the shortest way there is: its words walk to the street the answer takes, its place words fit one plain building and it is the right one, nothing the words name is missing from the map, the place words name only buildings on the street the learner is walking on, "next to" names the one they walked past when there is one, and two-turn questions do not all end at the same few buildings; the right line is marked right, the right way to the wrong building and the right building another way half right, an empty map is not an answer; a steady, shaky, fast, wide and swiping hand drawing the right way, and one that lifts on the pavement outside the door, each write the right answer every time; lifting in the street and tapping the building finishes the line; and on the real map the building the line goes into lights up, Submit over a line left in the street asks once for a building, the result draws the right way over the learner's line, and Next is on the screen | "Debug this game", with two result screens: a question that sent the learner round three sides of the map to a building one turn away, the line drawn through the name of the place it reached, the green line the key promises hidden under the red one, and Next under the browser's bar. Behind them, a line that stayed at the blue dot when the first corner was cut. Then: "the prompt said next to the chemist, but it should have said next to the bakery, as the bakery was on my route not the chemist"; then "drawing a line to the destination is very hard, especially for the final turn. It's almost impossible to do it without taking the finger from the screen" |
| `money` | every way of writing one amount is marked as that amount, in both the level check's money rounds and the shop, the shape each round's own placeholder shows is a shape it accepts, a bare number reads as dollars, and a round that takes a typed amount cannot be left to the letters test | "I just saw one question in level check, that had a 2 dollar coin, and only accepted 2.00 as the answer, not $2 or 2" |
| `picker` | a game chosen off the launch screen deals every round its bank has, not only the one the level check calls round 0 | "I checked Safe or Private game. It was all just type this code" |
| `oddone` | the odd word is not in the group, the other three are, no two options share a picture, and no category joins the game without a pairing review | "I get coffee, bag, pen and bus. The answer is bus, but it could be coffee too" |
| `signs` | every sign drawing is the form Australia uses: the prohibition band runs upper left to lower right, nothing is drawn with a font, no sign carries its own answer or any of its options in words, every drawing is used by a sign and precached for offline, and no sign's options have changed since somebody last read them against its picture | "Some of the signs in level check and the game are different from Australian signs and may be interpreted in different ways. They can be especially challenging for pre learners" |
| `coverage` | the totals in docs/acsf-coverage.md match the rows they count, so the app's account of what it claims cannot go stale | found drifted by three after features moved between marks |
| `models` | every Example a round shows would score full marks under that round's own marking, is labelled as an example, and a round demanding the capital a proper noun takes has asked for one | "Write Example above the model sentences"; "two capital letters in each sentence are needed" |
| `propernouns` | a spelling word shown with a capital is marked with that capital, and the hint reveals it with the capital too | "Months need a capital first letter. Both hint and correct answer should be fixed." |
| `register` | the level-check pool never draws on the elementary banks, a gap in a sentence may be tapped but never typed, no question asks the learner to subtract, a step serving a Stage A feature deals only what that feature names, a Stage A greeting is answered in a word or two, a Stage A sign offers other signs as its wrong options, and a Stage A "Copies" feature has its model on the screen | "The cook ___ a good look at the food on the stove"; "are two digit deduction questions needed for PLB?"; "spelling words like humid and necklace, PLB position words and cents dealt at PLA, quarter hours against whole hours, auxiliary verbs in Question Words"; a review against the PTA kit: "How old are you?" answered with "I am forty years old." credited as a one word greeting; "Write this number: three" credited as copying |
| `options` | a round outside Reading says what to do out loud, an option a learner cannot read can be heard or is a picture or a numeral, and an option that speaks never speaks the answer | "A PLA learner cannot read Goodbye / Please / Good morning, so reading failures are recorded against .08 to .13" |
| `retry` | a wrong answer at Stage A earns one second ask and only one, the better attempt stands, and the panel records that it took two | "Ask each PLA feature twice. Do it only when the learner cannot answer correctly the first time." |
| `spread` | no single game is dealt more than four times in one run, and a perfect run stays inside its question budget | "Why did I get 5 or maybe 6 copy a word questions?"; "too many questions or repeated questions of the same type in perfect runs" |
| `variants` | all twelve ordinary Test Yourself ladders still finish with full rounds | regression guard for the path that is not the level check |
| `classroom` | a level check a teacher starts in a class room is the one a learner sits alone: every phone deals it, on the same clock, the same questions, the same length, ending at a card that still reaches the report, while the teacher's screens name it and promise it no rounds | "I have only worked on the solo mode recently, so I want to make sure the teacher mode is also working": a teacher could pick Level Check in the lobby and press Start, and every phone in the room stayed on the waiting screen |
| `links` | re-running `build-links.py` changes nothing, then puts the tree back | the generated stubs, sitemap and sw.js are checked in and drift silently |
| `gamepages` | every game on the picker has a start page (wordlink.au/clock) that can be indexed, links the Teacher Game, offers exactly the settings the game uses with the game's own defaults, and Play on it reaches question 1 with those settings; the dice page hands over to the app's own start screen | the start pages were redirect stubs a search engine could not see, so every game looked like one page |
| `soundout` | every Words 1 and 2 word has a Sound it out plan with a button, every recording it names is on disk, a run lights the sounding tiles in order (never a silent e), says an -tion/-sion/-cian/-ture ending by voice, ends with the word said once, and leaves nothing lit or closed up; Next starts a run and a second Next takes it over; on a phone that drops speech not asked for from a tap, the word is asked for at most twice, Hear the word is left pulsing until tapped, a page that has missed twice stops asking, and a tap is heard; on an iPhone and an iPad there is no button and Next only shows the word | "I tried sound out on fine, but only f lights up and no sound"; "the word ending group like musician does not have sound it out at all"; "When the words connect, the word is not played any more"; then an iPhone's own debug log showing Safari ignoring the word and the letter recordings stopping once the voice had spoken |
| `wordlines` | "D-A-V-I-D" and "D, A, V, I, D" are said as dee, ay, vee, eye, dee with a pause between letters while ordinary text, "T-shirt" and "A-B" are not taken for spelling; a word is marked in Sentences only on a phone that reports where words start, in order, and never on one that does not; nothing stays marked | "I spell my name D A V I D. It should be letter by letter, not all the name together. The pronunciation should have a little pause between letters too"; "on those phones just not add anything" |
| `homefx` | all 26 Alphabet cards show the right small letter without outgrowing the card, and every Letter Sounds example word has the letter that makes the sound marked, a letter that is in the word and is the block's own (or "ar") | added with the animations, to keep a longer word or a wide letter from breaking them |
| `gamefx` | after a right answer the points shown are the points gained and the total is the score; a wrong answer straight after a right one never reads "+N points"; the jingle is started before the confetti is drawn; the last screen reads "N of 10 right", ends on the real score, and bursts only at 7 in 10 or better; reduced motion gets the final figures at once and no burst | "+2470 points" written over a wrong answer by a count still running from the last one; the answer jingle held back by the confetti drawing |

## probe

Not a check. It prints real questions from a bank as text, which is the fastest
way to confirm or refute a report before touching anything:

Each bank is printed the way the picker deals it, which is the draw a learner
meets when they choose the game off the launch screen, and then at each round
the level check names. `[picker]` is the first of those and it is not round 0:
a bank that reads "no round asked for" as round 0 shows half a game there and
a whole one below it.

```
$ node tools/checks/check.js probe sightwords 3
  [0] 🔊 Tap the word you hear
        says: "that"
        options: then | and | that | they
        answer: that   type mc   40s   speaks
```

`node tools/checks/check.js probe` with no bank lists the names.

## Adding one

A check earns its place by failing on a bug that really happened. Before
committing a new one, reintroduce the fault it is meant to catch and watch it
go red. A check that has never failed is a check that proves nothing. Every
check here was tested that way.

Keep the failure message specific enough to act on. `FAIL blanks: 19 blank
submissions were counted as attempts` says what to go and look at; `assertion
failed` does not.
