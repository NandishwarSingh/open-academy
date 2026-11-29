# The look: MorphScreenUI, with a job for each pastel

open-academy uses MorphScreenUI on hosanna-ui as it is: the black ground and its steps, words in white or one of three greys, small continuous corners, Archivo for text and IBM Plex Mono for numbers. Nothing here overrides it; this page only says what each colour means in open-academy (step B6).

## One job per pastel

The colour never goes on words. It goes on the mark beside them: a dot, a bar, an icon stroke, a ring, or a tint behind white words.

| Pastel | Job in open-academy | Where you see it |
|---|---|---|
| sky | the video | the video chip on a step, the player's frame, the focus ring |
| peach | practice | question counts, the practice section of a step |
| aqua | agents at work | the line saying what's running, a course being built |
| butter | priority, and anything waiting on me | "my professor stressed this", high-priority steps, checks I owe |
| rose | something went wrong | a wrong answer, "no good video", a failed job |
| lime | my own words | my notes and my professor's hints |
| lilac | where I am | the current step, the selection |
| mint | done | finished steps, right answers, the progress bar |

A status is a tint behind white words with a dot in the mark colour (`msui-tag msui-mint`). A count or a chip carries the colour on its dot or icon only.

## Type

- Archivo for everything you read, from MorphScreenUI's scale: title1 for a course's name, title3 for section heads, body for outcomes and notes, small for metadata.
- IBM Plex Mono for numbers that line up: minutes, step ids, scores (`msui-num`).
- Reading width is held to about 70 characters for outcomes, notes and questions.

## The screens

1. **Courses.** One row per course: its name, where it came from (syllabus or goal), a mint progress bar, steps done out of all, and the next step. One primary action: New course.
2. **New course.** A drop zone for the syllabus PDF, a box for what I want to learn, and an optional box for my setup. One button starts it; then a single aqua line says which stage is running.
3. **Course.** The name and progress, then "Next up": unfinished steps in priority order, each saying why (how hard it is, whether my professor stressed it). Below, the whole roadmap by module: step id, title, minutes, a status dot, and the video chip, or a rose "no good video".
4. **Step.** The video, the outcome in one sentence, my notes and my professor's hint (lime), the questions (peach), and Mark done (mint).

Every screen has its loading, empty and error states designed: skeletons while a course or a step loads, a plain sentence and one action when there's nothing yet, and the error said in words with what to do next.
