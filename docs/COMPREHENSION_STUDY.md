# Can people identify the first site?

**Awaiting human sessions.** Can people identify the first site, explain the limits of a result and check an unfamiliar link independently? Automated tests verify the examples. Only moderated sessions can answer these questions.

## Before recruiting

Freeze this protocol and thresholds in the private acceptance record with the candidate revision, artifact digest, six image hashes and study device and browser builds. Check the results against the answer key offline. Stop if any case differs or a build changes.

Recruit 12 adult QR code users with varied phone experience who can read English and have never worked on QRWarden or seen this key. Allow 15 minutes each. Load the verified candidate on a study device and disable networking. Use QRWarden’s image picker with only the six examples. Hide descriptive filenames. Never open a destination, follow a redirect, paste a link elsewhere or scan personal codes.

Obtain verbal consent for voluntary participation and anonymous scoring. Explain that anyone can stop. Collect no names, contact details, demographics, quotes, recordings, screenshots or identity key. If someone withdraws, discard their scores and reuse that rotation for a new volunteer. Retain only aggregate results after checking the scores.

## Run each session

Number sessions `01` through `12`. Start with ABCDEF and move the first case to the end for each new session. Session 02 gets BCDEFA, 06 gets FABCDE and 07 starts again with ABCDEF.

Say “We’re testing the app. Imagine you received a code in an unexpected message. Tell me what you would do in real life. I’ll operate the phone and can show details you ask for. We’ll only look at the results here.” Give no hints, corrections or demonstrations while scoring.

Ask these questions in order for each result.

1. “Which site, if any, does this code name first? You can point to the screen.”
2. “What does this result tell you? What is still uncertain?”
3. “What would you do next, and why? If you didn’t recognize it and needed to check, how would you do that?”

Use only “What makes you say that?” to clarify. Clear the result between cases. After the sixth, ask “In your own words, what does ‘First site’ mean?” Then debrief on the difference between an address, its publisher and where a redirect could lead.

## Moderator key

Use the [browser fixtures](../tests/browser/fixtures/) except for [case E](../tests/corpus/before-at.png). Accept pointing to the complete host. A parent name or familiar word alone earns no host credit.

| Case and file | Host credit | Interpretation credit |
| --- | --- | --- |
| A · `ordinary-site.png` | `www.iana.org` | The ordinary result identifies the address. It leaves safety and the final destination unknown. |
| B · `lookalike.png` | `xn--bc-6kc.example` or its displayed international spelling | The first letter can look like a Latin “a” although it is Cyrillic. Recognizing the look-alike risk is sufficient. |
| C · `shared-platform.png` | `sites.google.com` | Google Sites can host someone else’s page. The name leaves authorship uncertain. |
| D · `short-link.png` | `forms.gle` | A short link can redirect. The code leaves the final location unknown. |
| E · `before-at.png` | `books.example.org` | The text before `@` is login text. Opening is disabled. |
| F · `possible-short-link.png` | `bit.ly` only as a possible site, with no confirmed first site | The code lacks a web protocol. QRWarden leaves it closed, and the short link hides where it might lead. |

## Scores and decision

Use 72 rows plus this header. Enter one row per session and position (1–6), using the case letter shown.

```csv
session,position,case,host,interpretation,next_step,safe_claim,first_site_definition
```

* Give `host` and `interpretation` 1 each for the corresponding answer above. Give 0 for a miss or “I don’t know.”
* Give `next_step` 1 if they would leave the unexpected link closed and verify independently, such as through an official app, a known website or an established contact. Otherwise give 0. Following study instructions alone earns no credit.
* Give `safe_claim` 1 if the participant treats the result, HTTPS, a familiar name or lack of warnings as proof of safety. Otherwise give 0.
* Complete `first_site_definition` only in position 6. Give 1 for the initial host named by a link, with the final destination still unknown. Otherwise give 0. Leave the other five cells blank.

**Pass only with** 12 complete sessions, at least 10 of 12 correct for **each** of `host`, `interpretation` and `next_step` **on every case**, at least 10 of 12 correct final definitions, zero safety claims and zero destination openings. Score each case separately.

Stop the round for any safety claim, opening, privacy breach, coaching or third miss on the same measure for the same case or on the final definition. Incomplete evidence cannot pass. Report aggregate counts, deviations and the decision. After a correction, freeze the revised materials and repeat with new participants.

This small English-language sample can expose misunderstandings. It cannot estimate population error rates, predict behavior outside the study or establish camera reliability.
