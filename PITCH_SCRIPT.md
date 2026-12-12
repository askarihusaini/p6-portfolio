# Pitch script: Lantern

About 165 seconds. Each line below is one caption in the video. The time is when that
caption appears, so say the line while it is on screen. The pace is about 150 words a minute.

## Recording, so the audio lines up by itself

1. Open `tools/pitch/pitch.html?record` in Chrome or Edge. Opening the file directly works:
   in Windows, it is at `\\wsl$\<distro>\home\<you>\eecs367\p6-portfolio\tools\pitch\pitch.html`.
   Add `?record` to the end of the address.
2. Click the button, allow the microphone, and read each caption as it appears. The grey line
   under the video shows the next line. Recording starts at the end of the 3-2-1 countdown, which is t = 0.
3. When it finishes, the browser saves `pitch-voice.webm`. Then run:

   ```bash
   node tools/pitch/render_pitch.js --mux ~/Downloads/pitch-voice.webm
   ```

   This writes `docs/assets/video/pitch.mp4`. If your voice is consistently early or late, add
   `--offset 0.3` (delays the voice 0.3 s) or `--offset -0.3`.

To rehearse without recording, use `pitch.html?play`. To change any words, edit `LINES` in
`tools/pitch/pitch.js` and re-render; the timings, this script and the captions all update.

## Script


**title**

- `00:01` Hi, I'm Askari, and this is Lantern:
- `00:04` an AI teaching assistant that has read your entire course.

**queue**

- `00:09` It's the night before a deadline, and the office-hours queue is forty people long.
- `00:15` And a lot of students can't come at all. They have jobs, families, or another class.

**forum**

- `00:23` So they post on Piazza, often asking a question that's already been answered.
- `00:29` Staff answer it again, sometimes four times in one week.

**chatbot**

- `00:34` General chatbots don't solve this. They don't know your course,
- `00:38` they can't tell you where an answer came from,
- `00:42` and they'll happily write your graded homework.

**blind**

- `00:46` Meanwhile, the instructor only finds out where students got stuck when grading the exam.

**arch**

- `00:53` Lantern lives inside Canvas. When an instructor turns it on,
- `00:57` it reads that course's slides, homework, practice exams, Piazza history, and lecture transcripts,
- `01:03` and nothing else.

**ask**

- `01:06` Students can ask it anything, at any hour.
- `01:09` Every answer cites its source: a slide, a Piazza thread, or the exact minute of a lecture.
- `01:16` And on an open assignment, it gives hints, not code, because that's what the instructor set.

**triage**

- `01:24` On Piazza, it spots duplicate questions and drafts a reply,
- `01:28` but nothing is posted until a staff member approves it.

**digest**

- `01:34` Every week, staff get a digest of where students are stuck,
- `01:38` early enough to fix it in the next lecture. It shows counts, never names.

**metrics**

- `01:45` We'd measure the return from the very first term:
- `01:49` how fast students get answers, how often those answers are right, and how many staff hours it saves.

**calc**

- `01:58` In a 400-student course, modest assumptions add up to about 140 staff hours a term,
- `02:04` spent on new questions instead of repeated ones.

**ab**

- `02:08` And by comparing sections with and without Lantern,
- `02:12` we learn whether it actually helps students learn. We'd publish that result either way.

**business**

- `02:19` The university pays per enrolled student, so everyone in the class gets the same help.
- `02:25` We start with a three-course pilot, then a whole department, then any school that runs Canvas.

**close**

- `02:33` Help shouldn't depend on who can make it to office hours.
- `02:38` Lantern: a TA that has read the whole course.
